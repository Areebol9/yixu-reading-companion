import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseProviderWireBody} from '../src/core/provider-stream.ts';
import {modelResultFailureLabel} from '../src/core/errors.ts';

const hash=value=>createHash('sha256').update(value).digest('hex');
export class ReceiptRecoveryError extends Error {
 constructor(code='PROVIDER_RECEIPT_INVALID'){
  super(modelResultFailureLabel(code)??modelResultFailureLabel('PROVIDER_RECEIPT_INVALID'));this.name='ReceiptRecoveryError';this.status=409;this.code=code;
  this.failure={category:['RESPONSES_STREAM_CONFLICT','PROVIDER_RECEIPT_INTEGRITY'].includes(code)?'integrity':'internal',code,status:409,stage:'receipt-validation',recovery:'receipt'};
 }
}
export const receiptRecoveryError=code=>new ReceiptRecoveryError(code);
export function safeReceiptRecoveryError(error){
 return receiptRecoveryError(['RESPONSES_STREAM_INCOMPLETE','RESPONSES_STREAM_CONFLICT','RESPONSES_STREAM_INVALID'].includes(error?.code)?error.code:'PROVIDER_RECEIPT_INVALID');
}
/** Pure projection from immutable bytes. This never mutates the carrier or
 * performs IO; a hash-valid partial carrier still cannot become a response. */
export function recoverProviderWire(saved){
 let rawBody=saved.rawBody;
 if(saved.rawBodyBase64!==undefined){
  const encoded=saved.rawBodyBase64,bytes=typeof encoded==='string'?Buffer.from(encoded,'base64'):undefined;
  if(!bytes||bytes.toString('base64')!==encoded||hash(bytes)!==saved.rawBodyHash||saved.rawBody!==undefined||saved.response!==undefined)throw receiptRecoveryError('PROVIDER_RECEIPT_INTEGRITY');
  try{rawBody=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw receiptRecoveryError('PROVIDER_RECEIPT_INVALID_UTF8');}
  if(!Buffer.from(rawBody,'utf8').equals(bytes))throw receiptRecoveryError('PROVIDER_RECEIPT_INVALID_UTF8');
 }
 if(rawBody===undefined)return{body:saved.response};
 if(typeof rawBody!=='string'||hash(Buffer.from(rawBody,'utf8'))!==saved.rawBodyHash)throw receiptRecoveryError('PROVIDER_RECEIPT_INTEGRITY');
 let body;try{body=parseProviderWireBody(rawBody);}catch(error){throw safeReceiptRecoveryError(error);}
 if(saved.response!==undefined&&!isDeepStrictEqual(body,saved.response))throw receiptRecoveryError('PROVIDER_RECEIPT_INTEGRITY');
 return{body,rawBody,rawBodyHash:saved.rawBodyHash,...(saved.response===undefined?{derivation:{version:'provider-wire-reparse-v1',rawBodyHash:saved.rawBodyHash,resultHash:hash(JSON.stringify(body))}}:{})};
}
