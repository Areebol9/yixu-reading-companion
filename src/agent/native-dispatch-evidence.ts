import {Session,SessionId,SessionLogOffset} from '@deepseek-ai/dsh-session';
import type {SessionEvent,SessionHeader} from '@deepseek-ai/dsh-session';
import {currentSessionMessageProjections} from '@deepseek-ai/dsh-session-format-catalog/message-projections';
import {modelMessages} from './runtime.ts';
import {nativeSessionHeadersEqual,type NativeSessionReference,type AgentSessionSnapshot} from '../core/agent-port.ts';
import {readingRequestPayloadHash} from '../core/terminated-reading-continuation.ts';
import {hashText} from '../core/text-hash.ts';
import type {LegacyLocalRejectionProof,Usage,ModelTool} from '../core/types.ts';

export const legacyBridgeSourceHash='e910a6940e4917092a3f04488f0745e375c8f19aadb8960fa7ec41e3ffd818f0';
export type LegacyBridgeCutover={schema:'legacy-local-bridge-cutover-v1';sourceHash:string;retiredAt:number;usageIds:string[]};
export type NativeDispatchEvidence={notDispatchedCallIds:string[];legacyRejections:Record<string,LegacyLocalRejectionProof>;snapshotHash:string};

/** Read-only reconstruction of the exact persisted native prefix. A missing
 * ledger row alone never establishes non-dispatch. The retirement record binds
 * legacy evidence to the actual installed bridge and its closed archive. */
export async function nativeDispatchEvidence(snapshot:AgentSessionSnapshot,reference:NativeSessionReference,usages:Usage[],cutover?:LegacyBridgeCutover):Promise<NativeDispatchEvidence>{
 if(!nativeSessionHeadersEqual(snapshot.header,reference.header)||snapshot.events.length<reference.eventCount)throw Error('原生调用证据前缀不完整');
 const events=snapshot.events.slice(0,reference.eventCount) as SessionEvent[];
 if(events.some((event,index)=>event.seq!==index))throw Error('原生调用证据序号不连续');
 const snapshotHash=await hashText(JSON.stringify({header:snapshot.header,events})),result:NativeDispatchEvidence={notDispatchedCallIds:[],legacyRejections:{},snapshotHash};
 for(let index=0;index<reference.calls.length;index++){
  const call=reference.calls[index];if(call.notDispatched||call.resultSeq!==undefined)continue;
  const attempts=usages.filter(usage=>usage.agentCallId===call.agentCallId),end=reference.calls[index+1]?.boundarySeq??reference.eventCount;
  const failure=events.slice(call.boundarySeq,end).find(event=>event.type==='assistant/attempt') as any;
  const failures=(failure?.data.stream??[]).map((item:any)=>item.chunk?.reason?.failure).filter(Boolean);
  // These closed native errors originate in the core admission gate, before
  // reserveUsage. Any existing usage revokes this absence-based compatibility.
  if(!attempts.length&&!call.requestId&&reference.closedEventCount===reference.eventCount&&failures.some((item:any)=>item.code==='UNKNOWN'&&item.message==='前文准备已停止新派发，已发结果继续保存'))result.notDispatchedCallIds.push(call.agentCallId);
  if(attempts.length!==1)continue;
  const usage=attempts[0];
  if(!cutover||cutover.schema!=='legacy-local-bridge-cutover-v1'||cutover.sourceHash!==legacyBridgeSourceHash||!cutover.usageIds.includes(usage.id)||usage.time>cutover.retiredAt||usage.status!=='unknown'||usage.dispatchState!=='dispatch-started'||!usage.coreReadingPayload||usage.agentResponse||!usage.agentCallId)continue;
  const prefix=events.slice(0,call.boundarySeq),session=Session.fromRestore(SessionId(reference.sessionId),prefix,snapshot.header as SessionHeader,SessionLogOffset(0),'detached',currentSessionMessageProjections),header=session.requestHeader();
  const messages=modelMessages({messages:session.deriveMessages()} as Parameters<typeof modelMessages>[0]),tools=(header?.tools??[]) as ModelTool[],inputHash=await readingRequestPayloadHash(messages,tools);
  if(inputHash!==usage.coreReadingPayload.hash)continue;
  if(JSON.stringify({businessPayload:{messages},body:{messages}}).length<=1_500_000)continue;
  result.legacyRejections[usage.id]={kind:'legacy-local-request-too-large-v1',serviceId:usage.serviceId,inputHash,payload:{messages,tools},bridgeSourceHash:cutover.sourceHash,native:{sessionId:reference.sessionId,eventCount:reference.eventCount,agentCallId:usage.agentCallId,snapshotHash}};
 }
 return result;
}
