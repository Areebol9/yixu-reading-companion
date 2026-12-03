import type {ModelMessage,ModelToolCall} from './types.ts';
import type {ModelStreamObserver} from './provider-stream.ts';

/** Private provider state. Output items are the unmodified provider objects,
 * including encrypted reasoning; they are never interpreted as visible prose. */
export type OpenAIResponsesReplay={version:'openai-responses-v1';output:Record<string,unknown>[];content:string;toolCalls:ModelToolCall[]};
type Json=Record<string,any>;
const object=(value:unknown):value is Json=>!!value&&typeof value==='object'&&!Array.isArray(value);

function outputMessage(output:Json[]){
  let content='',reasoning='';const calls:ModelToolCall[]=[];
  for(const item of output){
    if(item.type==='message'){
      if(item.role!=='assistant'||!Array.isArray(item.content))throw Error('Responses助手正文无效');
      for(const part of item.content){if(part.type==='output_text'&&typeof part.text==='string')content+=part.text;else if(part.type!=='refusal')throw Error('Responses正文类型尚未支持');}
    }else if(item.type==='function_call'){
      if(typeof item.call_id!=='string'||!item.call_id||typeof item.name!=='string'||typeof item.arguments!=='string')throw Error('Responses原生工具调用无效');
      calls.push({id:item.call_id,type:'function',function:{name:item.name,arguments:item.arguments}});
    }else if(item.type==='reasoning'){
      for(const part of item.summary??[])if(part.type==='summary_text'&&typeof part.text==='string')reasoning+=part.text;
    }else throw Error('Responses输出包含未声明的工具类型');
  }
  return{content,reasoning,calls};
}

export function isResponsesReplay(value:unknown):value is OpenAIResponsesReplay{
  return object(value)&&value.version==='openai-responses-v1'&&Array.isArray(value.output)&&value.output.every(object)&&typeof value.content==='string'&&Array.isArray(value.toolCalls);
}
/** Only an unchanged assistant is eligible to replay its opaque provider state.
 * Compression, pruning or edits must not resurrect removed text/tool calls. */
export function matchingResponsesReplay(value:unknown,message:Pick<ModelMessage,'content'|'tool_calls'|'reasoning_content'>):OpenAIResponsesReplay|undefined{
  if(!isResponsesReplay(value))return;
  try{const parsed=outputMessage(value.output);if(value.content!==parsed.content||JSON.stringify(value.toolCalls)!==JSON.stringify(parsed.calls)||message.content!==parsed.content||JSON.stringify(message.tool_calls??[])!==JSON.stringify(parsed.calls)||message.reasoning_content!==undefined&&message.reasoning_content!==parsed.reasoning)return;return structuredClone(value);}catch{return;}
}

/** The domain retains its Chat-shaped contract. Only this provider boundary
 * translates it; business tools remain native functions with strict:false. */
export function responsesRequestBody(body:Json):Json{
  if(!Array.isArray(body.messages))throw Error('Responses请求缺少业务消息');
  const input:Json[]=[];
  for(const message of body.messages as ModelMessage[]){
    if(message.role==='tool'){
      if(!message.tool_call_id)throw Error('Responses工具结果缺少call_id');
      input.push({type:'function_call_output',call_id:message.tool_call_id,output:message.content});continue;
    }
    if(message.role==='assistant'){
      const replay=matchingResponsesReplay(message.providerReplay,message);
      if(replay){input.push(...replay.output);continue;}
      if(message.content)input.push({role:'assistant',content:[{type:'output_text',text:message.content}]});
      for(const call of message.tool_calls??[])input.push({type:'function_call',call_id:call.id,name:call.function.name,arguments:call.function.arguments});
    }else input.push({role:message.role,content:message.content});
  }
  const tools=(body.tools??[]).map((tool:Json)=>{const fn=tool.function??tool;if(tool.type!=='function'||typeof fn.name!=='string'||!object(fn.parameters))throw Error('Responses仅支持已声明的原生function工具');return{type:'function',name:fn.name,...(fn.description?{description:fn.description}:{}),parameters:structuredClone(fn.parameters),strict:false};});
  const choice=body.tool_choice;
  const toolChoice=choice?.type==='function'&&tools.some((tool:Json)=>tool.name===choice.function?.name)?{type:'function',name:choice.function.name}:undefined;
  return{model:body.model,input,store:false,include:['reasoning.encrypted_content'],max_output_tokens:body.max_tokens,stream:body.stream===true,...(body.reasoning?{reasoning:structuredClone(body.reasoning)}:{}),...(body.temperature!==undefined?{temperature:body.temperature}:{}),...(body.top_p!==undefined?{top_p:body.top_p}:{}),...(tools.length?{tools}:{}),...(toolChoice?{tool_choice:toolChoice}:{}),...(body.response_format?{text:{format:body.response_format}}:{})};
}

/** Deterministic projection of the actual wire response. Receipts retain both
 * the original bytes and this verifiable business representation. */
export function responsesCompletion(body:Json):Json{
  if(body.object!=='response')return body;
  const output=body.output??[];if(!Array.isArray(output)||!output.every(object))throw Error('Responses缺少实际output');
  const parsed=outputMessage(output),refused=output.some((item:Json)=>item.type==='message'&&item.content?.some((part:Json)=>part.type==='refusal'));
  const finish=body.status==='completed'&&!refused?(parsed.calls.length?'tool_calls':'stop'):body.status==='incomplete'&&body.incomplete_details?.reason==='max_output_tokens'?'length':refused?'content_filter':String(body.status??'invalid');
  const usage=body.usage;
  return{id:body.id,object:'chat.completion',model:body.model,choices:[{index:0,message:{role:'assistant',content:parsed.content,...(parsed.reasoning?{reasoning_content:parsed.reasoning}:{}),...(parsed.calls.length?{tool_calls:parsed.calls}:{}),providerReplay:{version:'openai-responses-v1',output:structuredClone(output),content:parsed.content,toolCalls:parsed.calls}},finish_reason:finish}],...(usage?{usage:{prompt_tokens:usage.input_tokens,completion_tokens:usage.output_tokens,total_tokens:usage.total_tokens,...(usage.input_tokens_details?{prompt_tokens_details:usage.input_tokens_details}:{}),...(usage.output_tokens_details?{completion_tokens_details:usage.output_tokens_details}:{})}}:{}),...(body.error?{error:body.error}:{})};
}

export type ResponsesStreamErrorCode='RESPONSES_STREAM_INCOMPLETE'|'RESPONSES_STREAM_CONFLICT'|'RESPONSES_STREAM_INVALID';
/** Safe transport classification. Never include provider prose or arguments. */
export class ResponsesStreamError extends Error{
  constructor(readonly code:ResponsesStreamErrorCode,readonly stage:'decode'|'event'|'terminal'){
    super(code==='RESPONSES_STREAM_INCOMPLETE'?'Responses尚未完整结束，部分原答保留为未知结果':code==='RESPONSES_STREAM_CONFLICT'?'Responses流事件与完成原答不一致':'Responses流载体格式无效');this.name='ResponsesStreamError';
  }
}
function invalid(stage:'decode'|'event'|'terminal'='event'):never{throw new ResponsesStreamError('RESPONSES_STREAM_INVALID',stage);}
function conflict(stage:'event'|'terminal'='event'):never{throw new ResponsesStreamError('RESPONSES_STREAM_CONFLICT',stage);}
const indexValue=(value:unknown)=>Number.isSafeInteger(value)&&(value as number)>=0;
function equalJson(a:any,b:any):boolean{
  if(a===b)return true;if(Array.isArray(a))return Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>equalJson(v,b[i]));
  if(!object(a)||!object(b))return false;const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(key=>Object.hasOwn(b,key)&&equalJson(a[key],b[key]));
}
/** Encrypted reasoning is an opaque replay token, not visible content or item
 * identity. Providers may re-encrypt it in the terminal response. Keep both wire
 * versions intact and replay only the authoritative terminal output. */
function sameCompletedItem(snapshot:Json,terminal:Json):boolean{
  if(snapshot.type==='reasoning'&&terminal.type==='reasoning'&&typeof snapshot.encrypted_content==='string'&&snapshot.encrypted_content&&typeof terminal.encrypted_content==='string'&&terminal.encrypted_content){
    const {encrypted_content:_snapshotOpaque,...snapshotFields}=snapshot,{encrypted_content:_terminalOpaque,...terminalFields}=terminal;
    return equalJson(snapshotFields,terminalFields);
  }
  return equalJson(snapshot,terminal);
}
type Channel={value:string;complete?:string};
type StreamItem={id?:string;type?:string;callId?:string;name?:string;role?:string;added?:boolean;done?:Json;callIndex?:number;observedId?:string;observedName?:string;arguments?:Channel;parts:Map<string,Channel>;partAdded:Set<string>;partDone:Map<string,Json>};

/** Every streamed item/part is checked against its own authoritative terminal
 * position. Full done snapshots can finish a consistent prefix, never replace it. */
export class ResponsesSseDecoder{
  private readonly decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  private raw:string[]=[];private pending='';private data:string[]=[];private ended=false;private terminal?:Json;
  private readonly items=new Map<number,StreamItem>();private readonly ids=new Map<string,number>();
  private readonly legacyText:Channel={value:''};private readonly legacyReasoning:Channel={value:''};
  private sequence=-1;private callCount=0;private responseId?:string;
  constructor(private readonly observe?:ModelStreamObserver){}
  get rawBody(){return this.raw.join('');}
  get terminalState(){return{doneMarker:!!this.terminal,finishReason:this.terminal?.status??null,usagePresent:!!this.terminal?.usage};}
  push(bytes:Uint8Array){if(this.ended)invalid('decode');let text:string;try{text=this.decoder.decode(bytes,{stream:true});}catch{invalid('decode');}this.raw.push(text!);this.lines(text!);}
  private lines(text:string){this.pending+=text;let match:RegExpExecArray|null;while((match=/\r\n|\r|\n/u.exec(this.pending))){if(match[0]==='\r'&&match.index===this.pending.length-1)return;const line=this.pending.slice(0,match.index).replace(/^\uFEFF/u,'');this.pending=this.pending.slice(match.index+match[0].length);if(!line){this.event();continue;}if(line==='data')this.data.push('');else if(line.startsWith('data:'))this.data.push(line.slice(5).replace(/^ /u,''));}}
  private item(event:Json,type?:string):StreamItem{
    if(!indexValue(event.output_index))invalid();const index=event.output_index as number;
    let item=this.items.get(index);if(!item){item={parts:new Map(),partAdded:new Set(),partDone:new Map()};this.items.set(index,item);}
    if(event.item_id!==undefined)this.identity(item,index,event.item_id);
    if(type){if(item.type&&item.type!==type)conflict();item.type=type;}
    return item;
  }
  private identity(item:StreamItem,index:number,id:unknown){
    if(typeof id!=='string'||!id)invalid();if(item.id&&item.id!==id||this.ids.has(id)&&this.ids.get(id)!==index)conflict();item.id=id;this.ids.set(id,index);
  }
  private emit(channel:Channel,value:unknown,complete:boolean,notify?:(suffix:string)=>void){
    if(typeof value!=='string')invalid();
    if(complete){if(!value.startsWith(channel.value)||channel.complete!==undefined&&channel.complete!==value)conflict();const suffix=value.slice(channel.value.length);channel.value=value;channel.complete=value;if(suffix)notify?.(suffix);}
    else{if(channel.complete!==undefined)conflict();channel.value+=value;if(value)notify?.(value);}
  }
  private functionItem(item:StreamItem){
    if(item.callIndex===undefined)item.callIndex=this.callCount++;
    if(!item.arguments)item.arguments={value:''};
    return(suffix:string)=>{this.observe?.({type:'tool-call',index:item.callIndex!,...(item.callId&&item.observedId!==item.callId?{id:item.callId}:{}),...(item.name&&item.observedName!==item.name?{name:item.name}:{}),argumentsDelta:suffix});item.observedId=item.callId;item.observedName=item.name;};
  }
  private snapshot(event:Json,done:boolean){
    if(!object(event.item)||typeof event.item.type!=='string')invalid();const snapshot=event.item,item=this.item(event,snapshot.type);
    if(done){if(item.done)conflict();}else{if(item.added||item.done)conflict();item.added=true;}
    if(snapshot.id!==undefined)this.identity(item,event.output_index,snapshot.id);
    for(const [source,target]of [['call_id','callId'],['name','name'],['role','role']] as const){const value=snapshot[source];if(value!==undefined){if(typeof value!=='string'||!value)invalid();if(item[target]!==undefined&&item[target]!==value)conflict();item[target]=value;}}
    if(snapshot.type==='function_call'){
      if(!item.callId||!item.name||typeof snapshot.arguments!=='string')invalid();const notify=this.functionItem(item);
      // Added may already carry arguments (some compatible providers omit deltas).
      if(done)this.emit(item.arguments!,snapshot.arguments,true,notify);else if(snapshot.arguments)this.emit(item.arguments!,snapshot.arguments,false,notify);else notify('');
    }else if(snapshot.type==='message'||snapshot.type==='reasoning'){
      const parts=snapshot.type==='message'?snapshot.content:snapshot.summary;if(parts!==undefined&&!Array.isArray(parts))invalid();
      for(const [index,part]of (parts??[]).entries())this.partSnapshot(item,snapshot.type==='message'?'content':'summary',index,part,done,false);
    }
    if(done)item.done=structuredClone(snapshot);
  }
  private partSnapshot(item:StreamItem,kind:'content'|'summary',index:number,part:unknown,done:boolean,explicit:boolean){
    if(!object(part)||typeof part.type!=='string')invalid();const key=`${kind}:${index}`,expected=kind==='summary'?'summary_text':part.type;
    if(kind==='summary'&&part.type!=='summary_text'||kind==='content'&&!['output_text','refusal'].includes(part.type))invalid();
    if(explicit){if(done){if(item.partDone.has(key))conflict();item.partDone.set(key,structuredClone(part));}else{if(item.partAdded.has(key)||item.partDone.has(key))conflict();item.partAdded.add(key);}}
    const channelKey=`${key}:${expected}`,channel=item.parts.get(channelKey)??{value:''};
    if([...item.parts.keys()].some(value=>value.startsWith(key+':')&&value!==channelKey))conflict();item.parts.set(channelKey,channel);
    const value=part.type==='refusal'?part.refusal:part.text;const notify=part.type==='refusal'?undefined:(suffix:string)=>this.observe?.({type:kind==='summary'?'reasoning':'text',text:suffix});
    if(done)this.emit(channel,value,true,notify);else if(typeof value!=='string')invalid();else if(value)this.emit(channel,value,false,notify);
  }
  private event(){
    if(!this.data.length)return;const raw=this.data.join('\n');this.data=[];let event:Json;try{event=JSON.parse(raw);}catch{invalid();}
    if(this.terminal)conflict();if(!object(event!)||typeof event!.type!=='string')invalid();
    if(event!.sequence_number!==undefined){if(!indexValue(event!.sequence_number))invalid();if(event!.sequence_number<=this.sequence)conflict();this.sequence=event!.sequence_number;}
    if(event!.type==='error')invalid();
    const terminal=/^response\.(completed|incomplete|failed)$/u.exec(event!.type);
    if(terminal){if(!object(event!.response)||event!.response.object!=='response')invalid('terminal');if(event!.response.status!==terminal[1])conflict('terminal');if(this.responseId&&event!.response.id!==this.responseId)conflict('terminal');this.terminal=event!.response;return;}
    if(['response.created','response.in_progress'].includes(event!.type)&&object(event!.response)&&event!.response.id!==undefined){if(typeof event!.response.id!=='string'||!event!.response.id)invalid();if(this.responseId&&this.responseId!==event!.response.id)conflict();this.responseId=event!.response.id;}
    if(event!.type==='response.output_item.added'||event!.type==='response.output_item.done'){this.snapshot(event!,event!.type.endsWith('.done'));return;}
    if(/^response\.function_call_arguments\.(delta|done)$/u.test(event!.type)){
      const item=this.item(event!,'function_call');if(item.done)conflict();const notify=this.functionItem(item);
      this.emit(item.arguments!,event!.type.endsWith('.done')?event!.arguments:event!.delta,event!.type.endsWith('.done'),notify);return;
    }
    const part=/^response\.(content_part|reasoning_summary_part)\.(added|done)$/u.exec(event!.type);
    if(part){const kind=part[1]==='content_part'?'content':'summary',index=event![kind==='content'?'content_index':'summary_index'];if(!indexValue(index))invalid();const item=this.item(event!,kind==='content'?'message':'reasoning');if(item.done)conflict();this.partSnapshot(item,kind,index,event!.part,part[2]==='done',true);return;}
    const text=/^response\.(output_text|refusal|reasoning_summary_text)\.(delta|done)$/u.exec(event!.type);
    if(text){const kind=text[1]==='reasoning_summary_text'?'summary':'content',done=text[2]==='done',field=done?(text[1]==='refusal'?'refusal':'text'):'delta';let channel:Channel;
      // Older compatible streams omit all item coordinates for visible deltas.
      if(event!.output_index===undefined&&event!.item_id===undefined){if(text[1]==='refusal')invalid();channel=kind==='summary'?this.legacyReasoning:this.legacyText;}
      else{const item=this.item(event!,kind==='summary'?'reasoning':'message');if(item.done)conflict();const index=event![kind==='summary'?'summary_index':'content_index'];if(!indexValue(index))invalid();const prefix=`${kind}:${index}:`,key=prefix+(text[1]==='reasoning_summary_text'?'summary_text':text[1]);if([...item.parts.keys()].some(value=>value.startsWith(prefix)&&value!==key))conflict();channel=item.parts.get(key)??{value:''};item.parts.set(key,channel);}
      this.emit(channel,event![field],done,text[1]==='refusal'?undefined:(suffix:string)=>this.observe?.({type:kind==='summary'?'reasoning':'text',text:suffix}));
    }
  }
  end():Json{
    if(this.ended)invalid('decode');let tail:string;try{tail=this.decoder.decode();}catch{invalid('decode');}this.raw.push(tail!);this.lines(tail!+'\n');this.ended=true;
    if(this.pending||this.data.length||!this.terminal)throw new ResponsesStreamError('RESPONSES_STREAM_INCOMPLETE','terminal');
    let final:Json;try{final=responsesCompletion(this.terminal);}catch{invalid('terminal');}const output=this.terminal.output??[],message=final!.choices[0].message;
    const verify=(channel:Channel,value:unknown)=>{if(typeof value!=='string'||!value.startsWith(channel.value)||channel.complete!==undefined&&channel.complete!==value)conflict('terminal');};
    verify(this.legacyText,message.content);verify(this.legacyReasoning,message.reasoning_content??'');
    const finalIds=new Set<string>(),callIds=new Set<string>();
    for(const item of output){if(item.id!==undefined){if(typeof item.id!=='string'||!item.id)invalid('terminal');if(finalIds.has(item.id))conflict('terminal');finalIds.add(item.id);}if(item.type==='function_call'){if(callIds.has(item.call_id))conflict('terminal');callIds.add(item.call_id);}}
    for(const [index,item]of this.items){const actual=output[index];if(!object(actual))conflict('terminal');
      for(const [key,value]of [['id',item.id],['type',item.type],['call_id',item.callId],['name',item.name],['role',item.role]])if(value!==undefined&&actual[key!]!==value)conflict('terminal');
      if(item.done&&!sameCompletedItem(item.done,actual))conflict('terminal');if(item.arguments)verify(item.arguments,actual.arguments);
      for(const [key,channel]of item.parts){const [kind,position,type]=key.split(':'),part=actual[kind==='content'?'content':'summary']?.[Number(position)];if(!object(part)||part.type!==type)conflict('terminal');verify(channel,type==='refusal'?part.refusal:part.text);}
      for(const [key,part]of item.partDone){const [kind,position]=key.split(':');if(!equalJson(part,actual[kind==='content'?'content':'summary']?.[Number(position)]))conflict('terminal');}
    }
    return final!;
  }
}
