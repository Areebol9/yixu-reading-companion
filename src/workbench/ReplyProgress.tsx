import {useEffect,useRef,useState} from 'react';
import type {WorkbenchSnapshot} from './contract.ts';
import {projectReplyProgress,formatReplyElapsed,type ReplyProgressQuestion} from './reply-progress.ts';
import {t,locale} from './i18n.ts';

/** A local display clock only. It never polls the application or starts work. */
export function ReplyProgress({snapshot,questionId,requested=false,paragraphCommentId,question}:{snapshot:WorkbenchSnapshot;questionId:string;requested?:boolean;paragraphCommentId?:string;question?:ReplyProgressQuestion}){
  const local=useRef<{questionId:string;requested:boolean;at?:number}>({questionId,requested,at:requested?Date.now():undefined});
  if(local.current.questionId!==questionId||local.current.requested!==requested)local.current={questionId,requested,at:requested?Date.now():undefined};
  const [now,setNow]=useState(Date.now());
  const progress=projectReplyProgress(snapshot,questionId,{requested,paragraphCommentId,question,requestedAt:local.current.at,now});
  useEffect(()=>{if(!progress.running)return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[progress.running,progress.startedAt,progress.phaseStartedAt,questionId]);
  const clock=progress.stoppedAt??progress.askedAt;
  return <div className={`reply-progress ${progress.running?'is-running':'is-stopped'}`} data-reply-progress={progress.status} aria-busy={progress.running}>
    <span className="reply-progress-label" role="status" aria-live="polite">{t(progress.label)}</span>
    <span className="reply-progress-detail">{t(progress.detail)}</span>
    <small className="reply-progress-time" aria-live="off">{progress.elapsedMs!==undefined?<>{t(progress.running?'本次已用 {0}':'本次用时 {0}',formatReplyElapsed(progress.elapsedMs))}{progress.running&&progress.phaseElapsedMs!==undefined&&progress.phaseStartedAt!==progress.startedAt?` · ${t('当前步骤 {0}',formatReplyElapsed(progress.phaseElapsedMs))}`:''}</>:clock!==undefined?<time dateTime={new Date(clock).toISOString()}>{t('记录时间 {0}',new Date(clock).toLocaleTimeString(locale(),{hour:'2-digit',minute:'2-digit',second:'2-digit'}))}</time>:null}</small>
  </div>;
}
