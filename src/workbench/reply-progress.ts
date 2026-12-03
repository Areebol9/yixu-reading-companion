import type {WorkbenchSnapshot} from './contract.ts';
import type {ReadingActivity} from '../core/types.ts';
import {modelResultErrorLabel,recoveryReasonLabel,workbenchErrorLabel} from './copy.ts';

export type ReplyProgressQuestion={bookId?:string;partnerId?:string;delivery?:'pending'|'failed'|'answered'|'stopped';responseFailure?:string;createdAt?:number};
export type ReplyProgressOptions={requested?:boolean;requestedAt?:number;paragraphCommentId?:string;question?:ReplyProgressQuestion;now?:number};
export type ReplyProgressStatus='idle'|'submitting'|'queued'|'preparing'|'thinking'|'retrieving'|'answering'|'checking'|'saving'|'paused'|'stopped'|'waiting'|'received'|'error'|'unknown'|'complete';
export type ReplyProgressView={status:ReplyProgressStatus;label:string;detail:string;running:boolean;startedAt?:number;phaseStartedAt?:number;stoppedAt?:number;elapsedMs?:number;phaseElapsedMs?:number;askedAt?:number};
const activeStages=new Set<ReadingActivity['stage']>(['preparing','waiting-model','tools','validating','saving']);
const time=(value:unknown):number|undefined=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:undefined;
function executing(activity:ReadingActivity){
  if(!activeStages.has(activity.stage)||activity.endedAt!==undefined||activity.recovery?.automaticState==='stopped')return false;
  return (activity.recovery?.responsibility??activity.responsibility??'running')==='running';
}

/** Display facts belonging to this exact question. Book-wide work and retained
 * text never supply execution authority, and no progress percentages are guessed. */
export function projectReplyProgress(snapshot:WorkbenchSnapshot,questionId:string,options:ReplyProgressOptions={}):ReplyProgressView{
  const question=options.question??snapshot.app.state.chats.find(chat=>chat.id===questionId);
  const bookId=question?.bookId??snapshot.book?.id??snapshot.selectedBookId;
  const partnerId=question?.partnerId??snapshot.app.state.partnerId;
  const matchesId=(id:string|undefined)=>id===questionId;
  const progress=snapshot.app.questionProgress?.find(item=>matchesId(item.questionId));
  const activities=snapshot.app.activities.filter(activity=>{
    if(activity.bookId!==bookId||activity.partnerId&&activity.partnerId!==partnerId)return false;
    const target=activity.recovery?.target;
    if(activity.questionId&&!matchesId(activity.questionId)||target?.kind==='question'&&!matchesId(target.questionId))return false;
    return (activity.kind==='question'&&matchesId(activity.questionId)||target?.kind==='question'&&matchesId(target.questionId))&&
      (!progress?.pendingRequestId||!activity.requestId||activity.requestId===progress.pendingRequestId);
  }).sort((a,b)=>Number(executing(b))-Number(executing(a))||(b.updatedAt??b.since)-(a.updatedAt??a.since));
  const activity=activities[0];
  const stream=(snapshot.streamingReplies??[]).filter(reply=>reply.bookId===bookId&&(!reply.partnerId||reply.partnerId===partnerId)&&
    matchesId(reply.questionId)&&
    (!reply.paragraphCommentId||reply.paragraphCommentId===(options.paragraphCommentId??questionId))&&(!progress?.pendingRequestId||reply.requestId===progress.pendingRequestId)).at(-1);
  const timing=Object.values(snapshot.timings).filter(item=>matchesId(item.questionId)).sort((a,b)=>b.readyAt-a.readyAt)[0];
  const now=time(options.now)??Date.now(),askedAt=time(question?.createdAt);
  const view=(status:ReplyProgressStatus,label:string,detail:string,running=false):ReplyProgressView=>{
    const startedAt=status==='submitting'?time(options.requestedAt):time(activity?.startedAt)??(status==='complete'?time(timing?.actionStartedAt):undefined);
    const phaseStartedAt=status==='submitting'?startedAt:time(activity?.since)??startedAt;
    const stoppedAt=running?undefined:status==='complete'?time(timing?.readyAt)??time(activity?.endedAt)??time(activity?.updatedAt):time(activity?.endedAt)??time(activity?.updatedAt);
    const until=running?now:stoppedAt;
    return{status,label,detail,running,askedAt,startedAt,phaseStartedAt,stoppedAt,
      ...(startedAt!==undefined&&until!==undefined&&(running||until>startedAt)?{elapsedMs:Math.max(0,until-startedAt)}:{}),
      ...(phaseStartedAt!==undefined&&until!==undefined&&(running||until>phaseStartedAt)?{phaseElapsedMs:Math.max(0,until-phaseStartedAt)}:{})};
  };
  const savedReply=snapshot.app.state.chats.some(chat=>chat.role==='assistant'&&chat.replyTo===questionId&&chat.bookId===bookId&&(!chat.partnerId||chat.partnerId===partnerId)&&!chat.excluded&&(!chat.publication||chat.publication.status==='published')&&(!chat.readingReaction||chat.readingReaction.status==='delivered'));
  if(question?.delivery==='answered'||progress?.status==='consumed'||savedReply)return view('complete','回答已保存','这段回答已经保存，可以随时回来查看。');
  const condition=activity?.recovery;
  if(condition?.kind==='condition'&&condition.execution==='none'&&condition.availability==='blocked'&&condition.reason?.includes('前一条回应'))return view('waiting','等待前一条回应',recoveryReasonLabel(condition));
  if(activity&&executing(activity)){
    if(activity.stage==='saving')return view('saving','正在保存回答','回答已经收到，正在保存到对话里。',true);
    if(activity.stage==='tools')return view('retrieving','正在查阅资料','正在翻看相关内容，稍后接着回答。',true);
    if(activity.stage==='validating')return view('checking','正在整理内容','正在检查收到的内容，确认哪些可以保存。',true);
    if(activity.recovery?.execution==='local-result')return view('preparing','正在保存先前收到的内容','正在把之前收到的回答保存好。',true);
    if(activity.stage==='preparing')return view('preparing','正在准备回答','正在整理与你的问题有关的内容。',true);
    if(stream?.state==='generating'&&stream.text)return view('answering','正在回答','回答正在一段段写出来。',true);
    return view('thinking','正在想怎么回答','还在准备这次回答，你可以继续阅读。',true);
  }
  if(options.requested)return view('submitting','正在发送问题','你的问题正在送出。',true);
  if(activity?.recovery?.execution==='local-result'&&activity.recovery.availability==='available')return view('received','回答已收到，等待保存','可以直接保存已有回答，不用重新提问。');
  if(activity?.stage==='unknown'||activity?.recovery?.kind==='settlement')return view('unknown','回答是否完整还待确认','还需要确认已有回答的状态，先不用重新发送问题。');
  if(question?.delivery==='stopped')return view('stopped','本次回答已停止','你的问题和已有内容都还在，可以稍后继续。');
  if(activity?.stage==='paused')return view('paused','回答已暂停','你的问题和已有内容都还在，可以稍后继续。');
  if(question?.delivery==='failed'||activity?.stage==='failed'||progress?.blockedReason){
    const reason=progress?.blockedReason??question?.responseFailure??activity?.reason??'';
    const issue=modelResultErrorLabel(reason,snapshot.app.state.usage?.find(usage=>usage.id===activity?.requestId)?.dispatchFailure?.code);
    return view('error','这次回答没有完成',issue??(reason?workbenchErrorLabel(reason):'你的问题和已收到的内容都已保留。'));
  }
  if(progress?.receiptPending)return view('unknown','回答是否完整还待确认','还需要确认已有回答的状态，先不用重新发送问题。');
  if(progress?.status==='ready')return view('received','回答已收到，等待保存','收到的回答还在，暂时没能保存到对话里。');
  if(progress?.status==='received')return view('received','已收到内容，等待整理','收到的内容已保留，整理后才会显示在对话里。');
  if(activity?.stage==='complete'||activity?.stage==='quiet')return view('waiting','还没确认回答已保存','这次处理已经结束，暂未确认回答已保存到对话。');
  if(stream)return view('received',stream.state==='incomplete'?'已保留部分回答':'已保留收到的内容','这里只显示已收到的内容，回答是否完整还待确认。');
  if(activity?.stage==='queued')return view('queued','等待开始回答','你的问题已保存，正在等待处理。');
  if(activity||progress||question?.delivery==='pending')return view('waiting','等待继续回答','你的问题已保留。可在处理详情中查看下一步。');
  return view('idle','还没有请伙伴回答','你的这条消息已保存。');
}

export function formatReplyElapsed(milliseconds:number){
  const seconds=Math.max(0,Math.floor(milliseconds/1000)),hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60),rest=seconds%60;
  return hours?`${hours}:${String(minutes).padStart(2,'0')}:${String(rest).padStart(2,'0')}`:`${minutes}:${String(rest).padStart(2,'0')}`;
}
