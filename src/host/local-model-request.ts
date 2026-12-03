import {LocalModelStreamDecoder} from '../core/provider-stream.ts';
import type {ModelStreamObserver,ModelTransportObserver} from '../core/provider-stream.ts';
import {request} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {readingRequestPayloadText} from '../core/terminated-reading-continuation.ts';
import type {Invoke} from '../core/model.ts';

/** The local model gateway owns its existing collection deadline. Keep this
 * transport on the caller's AbortSignal, without fetch's hidden headers timer. */
export function postLocalModelJson(url:URL,input:unknown,signal?:AbortSignal,onStream?:ModelStreamObserver,onActivity?:ModelTransportObserver):Promise<{ok:boolean;status:number;value:unknown}>{
  if(url.protocol!=='http:'||!['127.0.0.1','localhost'].includes(url.hostname)||url.username||url.password)throw Error('模型桥仅访问本机HTTP入口');
  signal?.throwIfAborted();
  const modelRequest=['/api/model','/api/workbenchModel'].includes(url.pathname),original=input as Parameters<Invoke>[0];
  // Generic Invoke adapters retain the Chat-shaped body. Only this local
  // boundary sends business materials once; the gateway compiles provider tools.
  let encoded=input;
  if(modelRequest&&original.businessPayload){
    const {messages:_messages,tools:_tools,...parameters}=original.body;
    encoded={...original,requestId:original.requestId??randomUUID(),payloadEncoding:'business-v1',body:parameters};
  }
  const body=JSON.stringify(encoded),identity=encoded as Parameters<Invoke>[0],hash=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex');
  const attempt=modelRequest&&typeof identity.requestId==='string'?{version:'local-model-attempt-v1',attemptId:randomUUID(),requestId:identity.requestId,inputHash:identity.businessPayload?hash(readingRequestPayloadText(identity.businessPayload.messages,identity.businessPayload.tools)):undefined,requestHash:hash(body)}:undefined;
  const checked=(value:unknown)=>{
    const envelope=value as {dispatch?:string;requestId?:string;attempt?:Record<string,unknown>};
    if(modelRequest&&envelope?.dispatch==='not-dispatched'&&attempt&&(envelope.requestId!==attempt.requestId||envelope.attempt?.dispatch!=='not-dispatched'||Object.entries(attempt).some(([key,value])=>envelope.attempt?.[key]!==value)))return{...envelope,dispatch:'unknown'};
    return value;
  };
  return new Promise((resolve,reject)=>{
    const operation=request(url,{method:'POST',agent:false,signal,headers:{'Content-Type':'application/json','X-Yixu-Client':'local-app','Content-Length':Buffer.byteLength(body),...(attempt?{'X-Yixu-Request-Id':attempt.requestId,'X-Yixu-Attempt-Id':attempt.attemptId,'X-Yixu-Request-Hash':attempt.requestHash,...(attempt.inputHash?{'X-Yixu-Input-Hash':attempt.inputHash}:{})}:{})}},response=>{
      const chunks:Buffer[]=[],stream=String(response.headers['content-type']).includes('application/x-ndjson')?new LocalModelStreamDecoder(onStream,onActivity):undefined;
      response.on('data',(chunk:Buffer)=>{try{if(stream)stream.push(chunk);else chunks.push(chunk);}catch(error){response.destroy(error as Error);reject(error);}});response.once('error',reject);
      response.once('aborted',()=>reject(Error('本机模型流式响应中断，原请求结果未知')));
      response.once('end',()=>{try{if(stream){const result=stream.end();resolve({...result,value:checked(result.value)});return;}const status=response.statusCode??0;resolve({ok:status>=200&&status<300,status,value:checked(JSON.parse(Buffer.concat(chunks).toString('utf8')))});}catch(error){reject(error);}});
    });
    operation.once('error',reject);
    // No independent inactivity/headers deadline: the existing native gateway
    // deadline and this exact caller signal remain the cancellation authority.
    operation.setTimeout(0);operation.end(body);
  });
}
