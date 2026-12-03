import {bookLength,chapterContentStart,covers,id,mergeRanges,subtractRanges,bookTextSlice} from './books.ts';
import {bookVersionAllowsRange} from './book-versions.ts';
import {isCurrentMemory,isEvidenceAllowed} from './context.ts';
import {memoryReadableByPartner} from './book-document-ownership.ts';
import {requireMemoryText} from './memory-bodies.ts';
import {conservativeRequestTokens,parseReadingReply} from './model.ts';
import {usageTokens} from './accounting.ts';
import {ReadingDocumentError,documentLocationSchema,parseDocumentLocation,parseDocumentEdits} from './document-revision.ts';
import type {Book,BulkOriginalPiece,BulkPreparation,BulkPreparationStage,Memory,ModelMessage,Range,ReadingReply,Service,State,Usage,BulkPreparationObservation,BulkPreparationPhase} from './types.ts';

export type BulkPreparationInput={ranges:Range[];concurrency?:number};
export function bulkPreparationEstimate(state:Pick<State,'books'|'settings'|'bulkPreparations'|'usage'|'memories'|'readings'|'partnerId'>,bookId:string,input:BulkPreparationInput){
  const book=state.books.find(book=>book.id===bookId),service=state.settings.services.find(service=>service.id===state.settings.serviceId);if(!book||!service)return;
  const ranges=bulkRanges(book,input.ranges),chars=ranges.reduce((n,range)=>n+range.end-range.start,0),reused=reusableBulkRanges(state as State,book,ranges).reduce((n,range)=>n+range.end-range.start,0),pending=Math.max(0,chars-reused),capacity=bulkInputCapacity(service);
  // Metadata-only estimate: UTF-8 reservation upper bound is three bytes per
  // UTF-16 unit. Actual tokenization, output length and tool use vary by model.
  const originalInput=pending*3,batches=pending?Math.max(1,Math.ceil(originalInput/Math.max(1,capacity-4096))):0,originalOutput=batches*service.maxOutput;
  const synthesisInput=batches?originalOutput*2+state.memories.filter(memory=>memory.bookId===bookId&&memory.scope==='book'&&!memory.replacedBy).reduce((n,memory)=>n+(memory.bodyRef?.chars??memory.text?.length??0)*3,0):0,synthesisCalls=batches?Math.max(1,Math.ceil(synthesisInput/Math.max(1,capacity-4096))):0,synthesisOutput=synthesisCalls*service.maxOutput;
  const inputTokens=originalInput+batches*4096+synthesisInput,outputTokens=originalOutput+synthesisOutput;
  return{chars,pendingChars:pending,reusedChars:reused,batches,synthesisCalls,input:inputTokens,output:outputTokens,total:inputTokens+outputTokens,cost:service.inputPrice!==undefined&&service.outputPrice!==undefined?(inputTokens*service.inputPrice+outputTokens*service.outputPrice)/1_000_000:undefined,model:service.model,estimated:true as const,basis:'按所选正文、模型容量及最大输出保守估算，含多批衔接；实际分词、正文输出和回查用量可能变化。估算不修改用量限额。'};
}
export const bulkPreparationBlocked=(state:Pick<State,'bulkPreparations'>,bookId:string):boolean=>(state.bulkPreparations??[]).some(job=>job.bookId===bookId&&job.status!=='complete');
type ProgressState=Pick<State,'bulkPreparations'|'usage'>&{memories?:readonly Pick<Memory,'id'|'createdAt'|'correctionOf'|'revisionKind'>[]};
export function bulkUsage(usage:Usage[]){
  const actualItems=usage.filter(item=>!item.estimated&&item.status!=='reserved'&&item.status!=='unknown'),held=usage.filter(item=>!actualItems.includes(item));
  const sum=(items:Usage[])=>{const costUnknown=items.filter(item=>item.cost===undefined).length,costKnown=items.reduce((n,item)=>n+(item.cost??0),0),input=items.reduce((n,item)=>n+item.input,0),output=items.reduce((n,item)=>n+item.output,0);return{input,output,total:input+output,cost:costUnknown?undefined:costKnown,costKnown,costUnknown};};
  const actual=sum(actualItems),reserved={...sum(held),total:usageTokens(usage).reservedTokens};
  return{input:actual.input,output:actual.output,total:actual.total,cost:actual.cost,actual,reserved,unknownRequests:usage.filter(item=>item.status==='unknown'||item.modelOutcome?.kind==='settlement-pending').length};
}
export function bulkPublicReason(reason:string|undefined):string|undefined{
  if(!reason)return;
  if(/[0-9a-f]{8}-[0-9a-f-]{27,}|documents\[|read_[a-z_]+|candidate|[a-z]:[\\/]|\.tsx?(?::\d+)?/iu.test(reason))return'一处资料处理尚未完成，原答与已存内容已保留；请检查任务后沿原进度继续。';
  return reason;
}
export type BulkPreparationHealth={kind:'normal'|'slow'|'needs-check'|'failed'|'paused'|'unknown'|'disconnected'|'owner-missing'|'complete';message:string;checkedAt:number;lastActivityAt?:number;lastStreamAt?:number;inFlight:number;actions:('inspect'|'pause'|'resume'|'settings')[]};
export function bulkPreparationProgress(state:ProgressState,bookId:string,options:{now?:number;observation?:BulkPreparationObservation}={}){
  const jobs=state.bulkPreparations??[],job=[...jobs].reverse().find(job=>job.bookId===bookId&&job.status!=='complete')??[...jobs].reverse().find(job=>job.bookId===bookId);if(!job)return;
  const size=(ranges:Range[])=>mergeRanges(ranges).reduce((n,range)=>n+range.end-range.start,0),ids=new Set(job.usageIds),usage=state.usage.filter(item=>ids.has(item.id)||item.bulkPreparation?.jobId===job.id),totals=bulkUsage(usage),processedRanges=mergeRanges(job.batches.filter(batch=>batch.status==='saved').flatMap(batch=>batch.ranges));
  const formed=new Set<string>(),updated=new Set<string>(),reused=new Set<string>();let countsComplete=!job.reusedRanges.length;
  for(const stage of [...job.batches,...job.synthesis].filter(stage=>stage.status==='saved')){
    if(stage.createdMemoryIds&&stage.updatedMemoryIds){stage.createdMemoryIds.forEach(id=>formed.add(id));stage.updatedMemoryIds.forEach(id=>updated.add(id));(stage.reusedMemoryIds??[]).forEach(id=>reused.add(id));continue;}
    for(const id of stage.memoryIds){const memory=state.memories?.find(memory=>memory.id===id);if(!memory){countsComplete=false;continue;}if(memory.createdAt<job.createdAt)reused.add(id);else if(memory.correctionOf||memory.revisionKind==='development')updated.add(id);else formed.add(id);}
  }
  const phase:BulkPreparationPhase=job.status==='complete'?'complete':job.phase??(!job.planned?'planning':job.batches.some(stage=>stage.status!=='saved')?'reading':job.synthesis.some(stage=>stage.status!=='saved')||job.batches.length&&!job.synthesis.length?'synthesis':'indexing');
  const now=options.now??Date.now(),observation=options.observation,requests=observation?.requests??[],inFlight=observation?.inFlight??requests.filter(request=>request.active).length;
  const lastStreamAt=Math.max(0,observation?.lastStreamAt??0,...requests.map(request=>request.lastByteAt??0))||undefined;
  const lastActivityAt=Math.max(job.createdAt,job.updatedAt,observation?.lastDispatchAt??0,observation?.lastReceiptAt??0,lastStreamAt??0,...requests.map(request=>Math.max(request.headersAt??0,request.dispatchAt??0,request.endedAt??0)),...job.batches.concat(job.synthesis).map(stage=>Math.max(stage.savedAt??0,stage.receivedAt??0)));
  const measured=usage.filter(item=>item.status==='complete'&&item.elapsedMs!==undefined).map(item=>item.elapsedMs!).sort((a,b)=>a-b),silenceNoticeMs=Math.min(300_000,Math.max(90_000,(measured[Math.floor(measured.length*.9)]??0)*3)),quiet=now-lastActivityAt>=silenceNoticeMs;
  const health:BulkPreparationHealth={kind:'normal',message:'正在按原任务处理，已形成的内容会逐项保存。',checkedAt:observation?.checkedAt??now,lastActivityAt,lastStreamAt,inFlight,actions:['inspect','pause']};
  if(job.status==='complete')Object.assign(health,{kind:'complete',message:usage.length?'所选范围的正文、衔接与检索均已保存。':'所选范围已复用现有工程，本次未发起模型调用。',actions:[]});
  else if(observation?.connected===false)Object.assign(health,{kind:'disconnected',message:'暂时无法连接原执行服务；原任务与费用保留，请检查连接。',actions:['inspect']});
  else if(totals.unknownRequests)Object.assign(health,{kind:'unknown',message:'有原请求的结果或结算尚未确定；请检查原回执，再沿原任务继续，避免重发。',actions:observation?.owner?['inspect','pause']:['inspect','resume']});
  else if(job.status==='failed'||job.status==='blocked')Object.assign(health,{kind:'failed',message:bulkPublicReason(job.reason)??'当前步骤未完成；已存内容与原答保留，检查后可继续原任务。',actions:['inspect','resume','settings']});
  else if(observation&&!observation.owner&&['running','queued','pausing'].includes(job.status))Object.assign(health,{kind:'owner-missing',message:'原执行者已不在处理这项任务；已存进度保留，请检查后继续原任务。',actions:['inspect','resume']});
  else if(job.status==='paused')Object.assign(health,{kind:'paused',message:'已暂停新派发，已收结果和剩余范围保留，可继续原任务。',actions:['inspect','resume']});
  else if(quiet)Object.assign(health,{kind:'needs-check',message:phase==='indexing'?'本地保存或检索准备较长时间没有新进展；可检查当前任务，程序仍保留原工作。':'较长时间没有收到新的传输或保存进展；可检查当前请求，原任务仍在继续。',actions:['inspect','pause']});
  else if(lastStreamAt&&inFlight&&now-lastStreamAt<30_000)Object.assign(health,{kind:now-(observation?.lastDispatchAt??job.createdAt)>=silenceNoticeMs?'slow':'normal',message:'服务仍在返回数据，正在等待完整原答；当前请求继续处理。'});
  else if(!inFlight&&requests.some(request=>request.state==='received'))health.message='完整结果已到达，正在核对并保存原答。';
  else if(job.status==='pausing')health.message='已停止新派发，正在收好已发出的结果。';
  const bookJobIds=new Set(jobs.filter(item=>item.bookId===bookId).map(item=>item.id)),historyIds=new Set(jobs.filter(item=>item.bookId===bookId).flatMap(item=>item.usageIds)),bookUsage=state.usage.filter(item=>historyIds.has(item.id)||!!item.bulkPreparation&&bookJobIds.has(item.bulkPreparation.jobId));
  return{jobId:job.id,status:job.status,phase,ranges:job.ranges,totalChars:size(job.ranges),savedChars:size([...job.reusedRanges,...processedRanges]),totalBatches:job.batches.length,savedBatches:job.batches.filter(batch=>batch.status==='saved').length,synthesisDone:job.synthesis.filter(group=>group.status==='saved').length,synthesisTotal:job.synthesis.length,reason:bulkPublicReason(job.reason),usage:totals,bookUsage:bulkUsage(bookUsage),summary:{processedRanges,reusedRanges:job.reusedRanges,processedChars:size(processedRanges),reusedChars:size(job.reusedRanges),formedDocuments:formed.size,updatedDocuments:updated.size,reusedDocuments:reused.size,documentCountsComplete:countsComplete},health,blocked:bulkPreparationBlocked(state,bookId)};
}
export function assertBulkCompanionAllowed(state:Pick<State,'bulkPreparations'>,bookId:string):void{
  if(bulkPreparationBlocked(state,bookId))throw Error('这本书的前文仍在准备；完成理解、衔接与保存后才能开启伴读。暂停或重新打开会保留当前进度。');
}
export function bulkRanges(book:Book,input:Range[]):Range[]{
  if(!Array.isArray(input)||!input.length||input.some(range=>!range||Object.keys(range).some(key=>!['start','end'].includes(key))||!Number.isSafeInteger(range.start)||!Number.isSafeInteger(range.end)||range.start<0||range.end<=range.start||range.end>bookLength(book)))throw Error('请选择本书内实际已经读过的有效范围');
  return mergeRanges(input.map(({start,end})=>({start,end})));
}
export function reusableBulkRanges(state:State,book:Book,ranges:Range[]):Range[]{
  // Completed records with surviving documents establish reusable understanding;
  // a raw prepared counter, title or a failed old draft does not.
  const current=new Map(state.memories.filter(memory=>memory.bookId===book.id&&!memory.forgotten&&!memory.invalidatedBy&&memory.reviewDisposition!=='unsupported'&&memoryReadableByPartner(state,memory)&&isEvidenceAllowed(book,memory.evidence)).map(memory=>[memory.id,memory]));
  const live=(memoryId:string):boolean=>{const seen=new Set<string>();let memory=current.get(memoryId);while(memory?.replacedBy&&!seen.has(memory.id)){seen.add(memory.id);memory=current.get(memory.replacedBy);}return !!memory&&isCurrentMemory(memory);};
  const records=(state.readings??[]).filter(record=>record.bookId===book.id&&record.processing!=='layout'&&!record.expressionOnly&&record.ranges.every(range=>bookVersionAllowsRange(book,record.version,range))&&record.memoryIds.length&&record.memoryIds.every(live));
  const prepared=mergeRanges(records.flatMap(record=>record.ranges));
  return mergeRanges(ranges.flatMap(range=>prepared.map(done=>({start:Math.max(range.start,done.start),end:Math.min(range.end,done.end)})).filter(range=>range.start<range.end)));
}
export function bulkStage(ranges:Range[],sourceMemoryIds?:string[],sourceBatchIds?:string[]):BulkPreparationStage{return{id:id(),ranges,status:'pending',usageIds:[],memoryIds:[],...(sourceMemoryIds?{sourceMemoryIds}:{}),...(sourceBatchIds?{sourceBatchIds}:{})};}

/** Context capacity remains separate from ledger settlement. */
export function bulkInputCapacity(service:Service):number{
  const reserve=service.maxOutput+Math.max(4096,Math.ceil(service.contextLimit*.08));
  const available=service.contextLimit-reserve;
  if(!Number.isSafeInteger(available)||available<2048)throw Error('当前后台模型的上下文不足以容纳原文、工具和输出，请完善模型设置');
  return available;
}
const bulkChapters=(book:Book)=>book.chapters.length?book.chapters:[{start:0,end:bookLength(book),index:0,title:book.title}];

export function bulkOriginalPieces(book:Book,ranges:Range[]):BulkOriginalPiece[]{
  const chapters=bulkChapters(book);
  return ranges.flatMap(range=>chapters.filter(chapter=>chapter.start<range.end&&range.start<chapter.end).map(chapter=>({
    start:Math.max(range.start,chapter.start),end:Math.min(range.end,chapter.end),chapterIndex:chapter.index,
  })));
}

export function bulkMaterialOriginal(book:Book,piece:BulkOriginalPiece,text:string){
  const chapter=bulkChapters(book).find(chapter=>chapter.index===piece.chapterIndex);
  if(!chapter)throw Error('批量原文的所属章节已变化');
  const partial=piece.start!==chapter.start||piece.end!==chapter.end;
  return {chapter:'c'+(chapter.index+1),title:chapter.title,...(partial?{partial:true}:{}),...(piece.fragment?{fragment:piece.fragment}:{}),text};
}

export function bulkMaterialDocument(memory:Memory,key=memory.id){
  return{id:key,title:memory.documentTitle,text:requireMemoryText(memory)};
}

type BulkMaterialOptions={
  documents?:ReturnType<typeof bulkMaterialDocument>[];
  priorDocuments?:ReturnType<typeof bulkMaterialDocument>[];
  original?:ReturnType<typeof bulkMaterialOriginal>[];
};

export function bulkMaterialMessages(book:Book,kind:'reading'|'synthesis',ranges:Range[],{documents=[],priorDocuments,original}:BulkMaterialOptions={}):ModelMessage[]{
  const chapters=kind==='synthesis'?bulkOriginalPieces(book,ranges).map(piece=>{
    const {chapter,title,partial}=bulkMaterialOriginal(book,piece,'');
    return {chapter,title,...(partial?{partial:true}:{})};
  }):undefined;
  return [
    {role:'system',content:kind==='reading'?bulkReadingInstruction:bulkSynthesisInstruction},
    {role:'user',content:JSON.stringify({book:book.title,chapters,documents,priorDocuments,original})},
  ];
}

export function planBulkOriginal(book:Book,ranges:Range[],service:Service):BulkOriginalPiece[][]{
  const capacity=bulkInputCapacity(service),base=conservativeRequestTokens(bulkMaterialMessages(book,'reading',[],{original:[]}));
  const encoder=new TextEncoder(),batches:BulkOriginalPiece[][]=[];
  let selected:BulkOriginalPiece[]=[],bytes=base;
  const encoded=(piece:BulkOriginalPiece)=>encoder.encode(JSON.stringify(bulkMaterialOriginal(book,piece,bookTextSlice(book,piece.start,piece.end)))).length;
  const flush=()=>{if(selected.length)batches.push(selected);selected=[];bytes=base;};
  const push=(piece:BulkOriginalPiece,cost=encoded(piece))=>{
    const last=selected.at(-1);
    if(last&&last.chapterIndex===piece.chapterIndex&&last.end===piece.start&&!last.fragment&&!piece.fragment){
      const combined={...last,end:piece.end};
      const emptyCost=(piece:BulkOriginalPiece)=>encoder.encode(JSON.stringify(bulkMaterialOriginal(book,piece,''))).length;
      const combinedBytes=bytes+cost-emptyCost(last)-emptyCost(piece)+emptyCost(combined);
      if(combinedBytes<=capacity){selected[selected.length-1]=combined;bytes=combinedBytes;return;}
    }
    if(bytes+cost+(selected.length?1:0)>capacity)flush();
    selected.push(piece);bytes+=cost+(selected.length>1?1:0);
  };
  const safeEnd=(text:string,end:number)=>{
    const previous=text.charCodeAt(end-1),next=text.charCodeAt(end);
    return previous>=0xd800&&previous<=0xdbff&&next>=0xdc00&&next<=0xdfff||previous===13&&next===10?end-1:end;
  };
  const split=(piece:BulkOriginalPiece,paragraph:number|undefined,partial:boolean)=>{
    const text=bookTextSlice(book,piece.start,piece.end);
    const fragments:BulkOriginalPiece[]=[];
    for(let start=0;start<text.length;){
      const fragment=(end:number):BulkOriginalPiece=>({...piece,start:piece.start+start,end:piece.start+end,fragment:{paragraph,index:Number.MAX_SAFE_INTEGER,total:Number.MAX_SAFE_INTEGER,...(partial?{partial:true}:{})}});
      let low=start+1,high=text.length,fit=start;
      while(low<=high){
        const middle=Math.floor((low+high)/2),end=safeEnd(text,middle);
        if(end===start||base+encoded(fragment(end))<=capacity){fit=Math.max(fit,end);low=middle+1;}
        else high=middle-1;
      }
      if(fit===start)throw Error('当前模型容量无法容纳原文片段及必要说明，请增加上下文后沿原任务继续');
      const boundary=fit<text.length?[...text.slice(start,fit).matchAll(/[。！？；.!?;][”’」』）"']*/gu)].at(-1):undefined;
      const end=boundary?start+boundary.index!+boundary[0].length:fit;
      fragments.push(fragment(end));start=end;
    }
    fragments.forEach((fragment,index)=>push({...fragment,fragment:{...fragment.fragment!,index:index+1,total:fragments.length}}));
  };
  const chapters=new Map(bulkChapters(book).map(chapter=>[chapter.index,chapter]));
  for(const piece of bulkOriginalPieces(book,ranges)){
    const cost=encoded(piece);
    if(base+cost<=capacity){push(piece,cost);continue;}
    const chapter=chapters.get(piece.chapterIndex)!;
    const text=bookTextSlice(book,chapter.start,chapter.end);
    const contentStart=chapterContentStart(book,chapter);
    let paragraph=0;
    for(const match of text.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/gu)){
      const line=match[0];if(!line.length)continue;
      const start=chapter.start+match.index!,end=start+line.length;
      const isParagraph=end>contentStart&&!!line.slice(Math.max(0,contentStart-start)).trim();
      if(isParagraph)paragraph++;
      const part={...piece,start:Math.max(start,piece.start),end:Math.min(end,piece.end)};
      if(part.end<=part.start)continue;
      const paragraphCost=encoded(part);
      if(base+paragraphCost<=capacity)push(part,paragraphCost);
      else split(part,isParagraph?paragraph:undefined,part.start!==start||part.end!==end);
    }
  }
  flush();
  const original=batches.flat();
  if(subtractRanges(ranges,original).length||subtractRanges(original,ranges).length||original.some((piece,i)=>i>0&&original[i-1].end>piece.start))throw Error('原文分组未完整保存所选范围');
  return batches;
}

export const bulkReadingInstruction=`为用户已读过的获准前文形成可直接保存的书级认识。完整原文已一次供入，请通读全部正文，不用抽样、作品常识或概要替代。按实际人物、关系、因果线和主题组织完整认识；保留动机、条件、变化、重要未知，区别事实、推断、当时所知和后来揭示。不制造共同阅读、段评或私人经历，不改人格。相邻旧认识只作接续背景，不算本批新正文；未供入的间隔和后文保持未知。\n你的完整认识正文将由程序直接保存，不再交另一作者重写或批准。按章节顺序处理；partial表示仅供所选部分，fragment表示同一原段的分片，index和total给出片序，不把本片写成整段已读。本批只新建文档，不覆盖旧稿。通常一次交付，只返回JSON：{"documents":[{"title":"自然标题","content":"完整正式认识正文","subject":"可选主题"}]}。无需重复原文、坐标表、事件清单、摘要副本或打分。正文不可截断；无法完成须明确失败。`;
export const bulkSynthesisInstruction=`本组文档已经直接保存为正式书级认识，按原文顺序提供。你负责必要的跨批承接与现行文档维护，不重写已完整的正文，不重新理解全书，不为每批再创作一套认识。结合已有工程，核对真实身份、别名、关系、动机与因果条件，处理先前未知、后来的揭示和真实变化；同名不自动视为同一人，原文顺序与故事事件时间分别保留，未授权间隔不填补。原答不是逐句精确引文。必要时按提供的文档编号/原文坐标查询，不凭导航猜内容。\n只输出实际需要更新的文档；无需变化的文档直接保留。优先对现行文档局部修订，必要才合并或新增跨批关系文档，保留完整历史，不用总梗概替代详细认识。不写共同经历、聊天、段评或人格。返回JSON：{"documents":[{"operation":"revise|create|merge","targetId":"修订/合并的现行文档编号","title":"可选自然标题","content":"仅新增或确需合并时的完整正文","edits":[{"oldText":"旧稿逐字片段","newText":"替换内容"}],"appendText":"可选追加正文","mergePreviousIds":["合并的额外现行编号"],"sourceMemoryIds":["实际采用的已取得文档编号"],"reason":"实际变化原因"}]}。无须变化返回{"documents":[]}。禁止重吐不变正文或把所有原稿压成一篇总梗概；这次维护完成后应能直接接续伴读。`;
export type BulkDocument={title:string;content:string;subject?:string};
type FieldSchema={type:'string'|'integer'|'array'|'object';minLength?:number;maxLength?:number;minimum?:number;minItems?:number;pattern?:string;enum?:readonly string[];items?:FieldSchema;properties?:Record<string,FieldSchema>;required?:readonly string[];additionalProperties?:false;[key:string]:unknown};
const textField=(maxLength?:number):FieldSchema=>({type:'string',minLength:1,pattern:'\\S',...(maxLength?{maxLength}:{})});
const idField=textField(128),readingFields={title:textField(160),content:textField(),subject:textField(160)};
const editFields:Record<string,FieldSchema>={oldText:{type:'string',minLength:1},location:documentLocationSchema as FieldSchema,newText:{type:'string'},sourceIds:{type:'array',items:{type:'string',pattern:'^p[1-9]\\d{0,5}$'}}};
const synthesisFields:Record<string,FieldSchema>={operation:{type:'string',enum:['create','revise','merge']},targetId:idField,title:textField(160),content:textField(),edits:{type:'array',minItems:1,items:{type:'object',properties:editFields,required:['newText'],additionalProperties:false,anyOf:[{required:['oldText']},{required:['location']}]}},appendText:textField(),mergePreviousIds:{type:'array',minItems:1,items:idField},sourceMemoryIds:{type:'array',items:idField},reason:textField(240)};
const objectSchema=(properties:Record<string,FieldSchema>,required:readonly string[]):FieldSchema=>({type:'object',properties,required,additionalProperties:false});
const synthesisDefinitions={create:{allowed:['operation','title','content','sourceMemoryIds','reason'],required:['operation','title','content','sourceMemoryIds']},revise:{allowed:['operation','targetId','title','edits','appendText','sourceMemoryIds','reason'],required:['operation','targetId','sourceMemoryIds','reason']},merge:{allowed:['operation','targetId','title','content','mergePreviousIds','sourceMemoryIds','reason'],required:['operation','targetId','content','mergePreviousIds','sourceMemoryIds','reason']}} as const;
export const bulkReadingSubmissionSchema=objectSchema({documents:{type:'array',minItems:1,items:objectSchema(readingFields,['title','content'])}},['documents']);
export const bulkSynthesisSubmissionSchema=objectSchema({documents:{type:'array',items:{type:'object',oneOf:Object.entries(synthesisDefinitions).map(([operation,definition])=>({...objectSchema(Object.fromEntries(definition.allowed.map(key=>[key,synthesisFields[key]])),definition.required),properties:{...Object.fromEntries(definition.allowed.map(key=>[key,synthesisFields[key]])),operation:{type:'string',enum:[operation]}},...(operation==='revise'?{anyOf:[{required:['edits']},{required:['appendText']}]}:{})}))}}},['documents']);
export class BulkFieldError extends Error{
  constructor(readonly path:string,readonly expected:string,readonly actual:unknown){super(`${path||'/'}：${expected}；实际为${actual===null?'null':Array.isArray(actual)?'array':typeof actual}，原答已保留`);this.name='BulkFieldError';}
}
function fieldError(path:string,expected:string,actual:unknown):never{throw new BulkFieldError(path,expected,actual);}
function validateFields(value:unknown,schema:FieldSchema,path:string):void{
  if(schema.type==='object'){
    if(!value||typeof value!=='object'||Array.isArray(value))fieldError(path,'须为对象',value);
    const object=value as Record<string,unknown>,properties=schema.properties??{};
    for(const key of Object.keys(object))if(schema.additionalProperties===false&&!Object.hasOwn(properties,key))fieldError(path+'/'+key,'不支持该字段',object[key]);
    for(const key of schema.required??[])if(object[key]===undefined)fieldError(path+'/'+key,'缺少必需字段',undefined);
    for(const [key,field]of Object.entries(properties))if(object[key]!==undefined)validateFields(object[key],field,path+'/'+key);
  }else if(schema.type==='array'){
    if(!Array.isArray(value))fieldError(path,'须为数组',value);
    if(value.length<(schema.minItems??0))fieldError(path,`至少需要${schema.minItems}项`,value);
    if(schema.items)for(let i=0;i<value.length;i++)validateFields(value[i],schema.items,path+'/'+i);
  }else if(schema.type==='string'){
    if(typeof value!=='string')fieldError(path,'须为字符串',value);
    if(value.length<(schema.minLength??0)||schema.maxLength!==undefined&&value.length>schema.maxLength||schema.pattern&&!new RegExp(schema.pattern,'u').test(value)||schema.enum&&!schema.enum.includes(value))fieldError(path,schema.enum?'须为'+schema.enum.join(' / '):'文字为空、超长或格式不符',value);
  }else if(!Number.isSafeInteger(value)||Number(value)<(schema.minimum??-Infinity))fieldError(path,'须为范围内的安全整数',value);
}
export function parseBulkDocuments(value:unknown):BulkDocument[]{
  validateFields(value,bulkReadingSubmissionSchema,'');return (value as {documents:BulkDocument[]}).documents;
}
export function bulkReadingReply(documents:BulkDocument[]):ReadingReply{return{reply:'',wantsLong:false,thoughts:documents.map(document=>({kind:'opinion',scope:'book',documentOperation:'create',text:document.content,documentTitle:document.title,...(document.subject?{navigationCues:[document.subject]}:{})}))};}
export function parseBulkSynthesis(value:unknown,provided:Map<string,Memory>):ReadingReply{
  validateFields(value,objectSchema({documents:{type:'array'}},['documents']),'');
  const object=value as {documents:unknown[]};
  const thoughts=object.documents.map((entry:unknown,index:number)=>{
    const path='/documents/'+index;if(!entry||typeof entry!=='object'||Array.isArray(entry))fieldError(path,'须为文档对象',entry);
    const document=entry as Record<string,any>,operation=document.operation as keyof typeof synthesisDefinitions,definition=Object.hasOwn(synthesisDefinitions,operation)?synthesisDefinitions[operation]:undefined;if(!definition)fieldError(path+'/operation','须为 create / revise / merge',operation);
    validateFields(document,objectSchema(Object.fromEntries(definition.allowed.map(key=>[key,synthesisFields[key]])),definition.required),path);
    for(let i=0;i<document.sourceMemoryIds.length;i++)if(!provided.has(document.sourceMemoryIds[i]))fieldError(path+'/sourceMemoryIds/'+i,'须引用本轮实际取得的正式文档',document.sourceMemoryIds[i]);
    if(operation!=='create'&&(!provided.has(document.targetId)||!isCurrentMemory(provided.get(document.targetId)!)))fieldError(path+'/targetId','须明确本轮完整取得的当前版本',document.targetId);
    if(operation==='revise'){
      if(document.edits===undefined&&document.appendText===undefined)fieldError(path+'/edits','须有实际替换或追加内容',undefined);
      for(let i=0;i<(document.edits?.length??0);i++){const edit=document.edits[i],ep=path+'/edits/'+i;if(edit.oldText===undefined&&edit.location===undefined)fieldError(ep+'/oldText','须有oldText或准确location',undefined);if(edit.oldText===edit.newText)fieldError(ep+'/newText','须与oldText不同',edit.newText);if(edit.location)try{parseDocumentLocation(edit.location);}catch(error){fieldError(ep+'/location',error instanceof Error?error.message:String(error),edit.location);}}
      try{parseDocumentEdits(document);}catch(error){fieldError(path+'/edits',error instanceof Error?error.message:String(error),document.edits);}
    }
    if(operation==='merge'){
      for(let i=0;i<document.mergePreviousIds.length;i++)if(!provided.has(document.mergePreviousIds[i])||!isCurrentMemory(provided.get(document.mergePreviousIds[i])!))fieldError(path+'/mergePreviousIds/'+i,'须引用实际取得的现行文档',document.mergePreviousIds[i]);
      if(new Set([document.targetId,...document.mergePreviousIds]).size!==document.mergePreviousIds.length+1)fieldError(path+'/mergePreviousIds','须与主前驱互异且无重复',document.mergePreviousIds);
    }
    const canonicalId=(key:string)=>provided.get(key)!.id;
    const edits=document.edits?.map((edit:import('./types.ts').DocumentEdit,i:number)=>{
      if(!edit.location)return edit;
      if(edit.location.version!==document.targetId)fieldError(path+'/edits/'+i+'/location/version','须使用本轮提供的文档版本短编号',edit.location.version);
      return {...edit,location:{...edit.location,version:canonicalId(document.targetId)}};
    });
    return{kind:'opinion',scope:'book',documentOperation:operation,text:document.content??'',...(document.title!==undefined?{documentTitle:document.title}:{}),...(operation==='create'?{}:{updates:canonicalId(document.targetId),updateReason:document.reason}),...(edits!==undefined?{edits}:{}),...(document.appendText!==undefined?{appendText:document.appendText}:{}),...(document.mergePreviousIds!==undefined?{mergePreviousIds:document.mergePreviousIds.map(canonicalId)}:{}),basis:{memoryIds:document.sourceMemoryIds.map(canonicalId),chatIds:[]}};
  });return parseReadingReply(JSON.stringify({reply:'',thoughts,wantsLong:false}),1,'companion');
}
export function parseBulkJson(text:string):unknown{try{return JSON.parse(text.trim().replace(/^```(?:json)?\s*/iu,'').replace(/\s*```$/u,''));}catch{throw Error('模型原答不是完整JSON，已保留原答；不会猜补或重复付费阅读');}}

/** The unchanged model candidate stays in the real response receipt. Feedback
 * names only capabilities actually available in the bulk task. */
export class BulkSubmissionError extends Error{
  get publicReason(){return this.feedback.issues.length?'一处文档修改未能准确定位，原稿已保留；继续后校正。':'一处文档提交格式需要校正，原稿已保留；继续后修正具体字段。';}
  constructor(readonly feedback:{accepted:false;tool:string;requestId?:string;errors:string[];issues:Record<string,unknown>[];candidate:unknown;originalReplyRetained:true;instruction:string}){super(JSON.stringify(feedback));this.name='BulkSubmissionError';}
}
export function bulkSubmissionError(error:Error,candidate:unknown,tool:string,requestId?:string,aliases:ReadonlyMap<string,string>=new Map()):BulkSubmissionError{
  const alias=(id:string|undefined)=>id===undefined?undefined:aliases.get(id)??id;
  const errors=(error instanceof ReadingDocumentError?error.errors:[error.message]).map(message=>{
    for(const [id,label] of aliases)message=message.replaceAll(id,label);
    return message.replace(/read_memory_documents\(\{ids:\["([^"]+)"\],view:"outline"\}\)/gu,'read_bulk_document({ids:["$1"]})');
  });
  const issues=(error instanceof ReadingDocumentError?error.issues??[]:[]).map(({read,...issue})=>{
    const target=alias(issue.target);
    return {...issue,target,documentLabel:alias(issue.documentLabel),version:alias(issue.version),...(target?{read:{tool:'read_bulk_document',ids:[target]}}:{})};
  });
  return new BulkSubmissionError({accepted:false,tool,requestId,errors,issues,candidate:structuredClone(candidate),originalReplyRetained:true,instruction:'本候选尚未通过计划校验，工具未宣告成功。'+(issues.length?'用read_bulk_document读取真实版本或所需行，只修issues列出的定位项。':'只修errors明确指出的字段；保留已有标题、正文和未受影响提案。')+'复用已存文档及原生历史，用'+tool+'重新提交同一份小JSON，不重读原文或另写全部认识；原答始终保留。'});
}
/** A targeted correction may replace oldText with a version/hash-bound
 * location; every unrelated proposal remains exactly the model's candidate. */
export function assertBulkRepairPreserved(previous:BulkSubmissionError,next:unknown):void{
  if(!previous.feedback.issues.length)return;
  const before=structuredClone(previous.feedback.candidate) as any,after=structuredClone(next) as any;
  for(const issue of previous.feedback.issues){if(typeof issue.path!=='string')continue;const match=/^\/documents\/(\d+)\/edits\/(\d+)\/(oldText|location)$/u.exec(issue.path);if(!match)continue;for(const candidate of [before,after]){const edit=candidate?.documents?.[Number(match[1])]?.edits?.[Number(match[2])];if(edit&&typeof edit==='object'){delete edit.oldText;delete edit.location;}}}
  const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)])):value;
  if(JSON.stringify(canonical(before))!==JSON.stringify(canonical(after)))throw Error('本次局部修正改变了未报错的合法提案；请保留原candidate其他documents、edits和正文，只更正已指出的oldText或准确location');
}

function sameBulkRanges(first:Range[],second:Range[]):boolean{
  const a=mergeRanges(first),b=mergeRanges(second);
  return a.length===b.length&&a.every((range,index)=>range.start===b[index].start&&range.end===b[index].end);
}

/** Persisted synthesis groups must be a partition of the same chronological
 * reading prefix. The index is only admissible once that prefix has no tail. */
export function assertBulkLayout(job:BulkPreparation,complete=false):void{
  if(!job.planned){if(complete)throw Error('前文原文尚未分组');return;}
  const ordered=(ranges:Range[])=>ranges.every((range,index)=>range.start<range.end&&(!index||ranges[index-1].end<=range.start));
  const readRanges=job.batches.flatMap(batch=>batch.ranges);
  if(!ordered(readRanges)||!sameBulkRanges(readRanges,subtractRanges(job.ranges,job.reusedRanges)))throw Error('前文原文分组与实际授权范围不一致');
  for(const batch of job.batches)if(!batch.ranges.length||batch.originalPieces&&(!ordered(batch.originalPieces)||!sameBulkRanges(batch.ranges,batch.originalPieces)))throw Error('前文原文分片范围不完整');
  let cursor=0,previousUnfinished=false;
  for(const group of job.synthesis){
    const sourceIds=group.sourceBatchIds??[],sources=job.batches.slice(cursor,cursor+sourceIds.length);
    const expected=new Set(sources.flatMap(batch=>batch.memoryIds)),actual=new Set(group.sourceMemoryIds??[]);
    if(!sourceIds.length||sources.length!==sourceIds.length||sources.some((batch,index)=>batch.id!==sourceIds[index]||batch.status!=='saved')||!sameBulkRanges(group.ranges,sources.flatMap(batch=>batch.ranges))||expected.size!==actual.size||[...expected].some(id=>!actual.has(id))||previousUnfinished&&group.status==='saved')throw Error('跨批衔接来源与已按序保存的前文不一致');
    cursor+=sources.length;previousUnfinished||=group.status!=='saved';
  }
  if(complete&&(cursor!==job.batches.length||previousUnfinished))throw Error('仍有通读成果尚未完成跨批衔接');
}

export function assertBulkDocumentsSaved(state:Pick<State,'memories'>,job:BulkPreparation):void{
  const documents=new Set(state.memories.filter(memory=>memory.bookId===job.bookId&&memory.scope==='book').map(memory=>memory.id));
  if(job.batches.some(stage=>stage.status==='saved'&&(!stage.memoryIds.length||stage.memoryIds.some(id=>!documents.has(id))))||job.synthesis.some(stage=>stage.status==='saved'&&stage.memoryIds.some(id=>!documents.has(id))))throw Error('前文的正式认识尚未完整保存');
}

export function validateBulkPreparations(state:State):void{
  if(state.bulkPreparations!==undefined&&!Array.isArray(state.bulkPreparations))throw Error('前文准备记录无效');
  const ids=new Set<string>();
  for(const job of state.bulkPreparations??[]){
    if(!job)throw Error('前文准备记录无效');
    const book=state.books.find(book=>book.id===job.bookId);
    if(!job||typeof job.id!=='string'||!job.id||ids.has(job.id)||!book||typeof job.version!=='string'||!['queued','running','pausing','paused','blocked','failed','complete'].includes(job.status)||!Number.isSafeInteger(job.concurrency)||job.concurrency<1||!Array.isArray(job.ranges)||!job.ranges.length||job.ranges.some(range=>!Number.isSafeInteger(range.start)||!Number.isSafeInteger(range.end)||range.end<=range.start||range.start<0||!bookVersionAllowsRange(book,job.version,range))||!Array.isArray(job.reusedRanges)||job.reusedRanges.some(range=>!covers(job.ranges,range))||!Array.isArray(job.batches)||!Array.isArray(job.synthesis)||!Array.isArray(job.usageIds)||!Array.isArray(job.priorMemoryIds)||![job.createdAt,job.updatedAt].every(time=>Number.isFinite(time)&&time>=0))throw Error('前文准备身份、范围或进度无效');
    ids.add(job.id);const stages=new Set<string>();
    for(const stage of [...job.batches,...job.synthesis]){if(!stage||typeof stage.id!=='string'||!stage.id||stages.has(stage.id)||!['pending','running','saved'].includes(stage.status)||!Array.isArray(stage.ranges)||stage.ranges.some(range=>!covers(job.ranges,range))||!Array.isArray(stage.memoryIds)||!Array.isArray(stage.usageIds)||stage.usageIds.some(usageId=>!state.usage.some(usage=>usage.id===usageId&&usage.bulkPreparation?.jobId===job.id&&usage.bulkPreparation.stageId===stage.id)))throw Error('前文准备分组记录无效');stages.add(stage.id);}
    assertBulkLayout(job,job.status==='complete');
    assertBulkDocumentsSaved(state,job);
    if(job.status==='complete'&&(!job.indexedAt||!job.completedAt))throw Error('前文准备尚未完整完成，不能解除伴读限制');
  }
}

export function recoverBulkPreparations(state:State):boolean{
  validateBulkPreparations(state);let changed=false;
  for(const job of state.bulkPreparations??[])if(['queued','running','pausing'].includes(job.status)){job.status='paused';job.reason='程序已重开，已收原答、已存文档和费用保留；点击继续后处理剩余内容';job.updatedAt=Date.now();changed=true;}
  return changed;
}

/** A restore can never remove a local unfinished fence or make it complete by
 * importing an older snapshot. Completed local task progress also survives. */
export function mergeBulkPreparations(target:State,current:State):void{
  const jobs=new Map((target.bulkPreparations??[]).map(job=>[job.id,job]));
  for(const job of current.bulkPreparations??[]){
    const book=target.books.find(book=>book.id===job.bookId),localBook=current.books.find(book=>book.id===job.bookId);if(!book||!localBook)continue;
    if(book.version!==localBook.version)throw Error('恢复档的原文版本与本地前文工程不同，请先核对来源，原任务保持');
    const imported=jobs.get(job.id);if(imported&&(imported.bookId!==job.bookId||imported.version!==job.version||JSON.stringify(imported.ranges)!==JSON.stringify(job.ranges)))throw Error('同一前文任务的身份或授权范围冲突');jobs.set(job.id,structuredClone(job));
    const author=current.partners.find(partner=>partner.id===job.partnerId);if(!target.partners.some(partner=>partner.id===job.partnerId)){if(!author)throw Error('前文原任务作者身份缺失');target.partners.push(structuredClone(author));}
    const required=new Set([...job.priorMemoryIds,...job.batches.flatMap(stage=>stage.memoryIds),...job.synthesis.flatMap(stage=>[...stage.memoryIds,...(stage.sourceMemoryIds??[])])]);
    const seen=new Set<string>();for(const memoryId of required){if(seen.has(memoryId))continue;seen.add(memoryId);const memory=current.memories.find(memory=>memory.id===memoryId);if(!memory)throw Error('本地前文工程的正式文档或来源缺失');for(const dependency of [...memory.parents,...(memory.writeBaseIds??[]),...(memory.formationSources?.memoryIds??[]),...(memory.mergePreviousIds??[]),memory.correctionOf,memory.replacedBy].filter((id):id is string=>!!id))required.add(dependency);const at=target.memories.findIndex(old=>old.id===memoryId);if(at<0)target.memories.push(structuredClone(memory));else if(!target.memories[at].replacedBy&&memory.replacedBy)target.memories[at]=structuredClone(memory);}
    for(const record of current.readings??[])if(record.bookId===book.id&&record.draftId&&job.batches.some(stage=>stage.id===record.draftId)&&!target.readings?.some(old=>old.id===record.id))(target.readings??=[]).push(structuredClone(record));
    book.known=mergeRanges([...book.known,...job.ranges]);book.prepared=mergeRanges([...book.prepared,...job.batches.filter(stage=>stage.status==='saved').flatMap(stage=>stage.ranges)]);book.buffered=subtractRanges(book.buffered??[],book.prepared);
  }
  if(jobs.size||target.bulkPreparations)target.bulkPreparations=[...jobs.values()];
}
