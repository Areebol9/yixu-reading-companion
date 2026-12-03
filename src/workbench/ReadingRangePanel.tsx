import { modelEffortLabel, t, locale } from './i18n.ts';
import { workbenchErrorLabel,preparationStatusLabel } from './copy.ts';
import { useEffect, useState, useRef } from 'react';
import type {ReactNode} from 'react';
import type { WorkbenchClient, WorkbenchSnapshot } from './contract.ts';
import { Dialog } from './components.tsx';
import { Icon } from './icons.tsx';

const number = (value:number) => value.toLocaleString(locale());
type BulkUiIntent='start'|'resume'|'pause'|'reconnect';
type BulkCommandFeedback={intent:BulkUiIntent;state:'submitting'|'accepted'|'rejected';before:string;sequence:number};

export function bulkPreparationLabel(status:NonNullable<WorkbenchSnapshot['bulkPreparation']>['status']) {
  return ({queued:t('正在等待之前的结果'),running:t('正在整理前文'),pausing:t('正在暂停，已发出的请求仍会接收结果'),paused:t('前文整理已暂停'),blocked:t('前文整理暂时无法继续'),failed:t('前文整理未完成'),complete:t('前文整理完成')})[status];
}
export function bulkPreparationAttentionKey(progress:WorkbenchSnapshot['bulkPreparation'],disconnected=false){
  if(!progress||progress.status==='complete')return;
  const kind=disconnected?'disconnected':progress.health.kind;
  // Inspection timestamps never identify a new episode. Real transport or
  // saved-result activity gives a later silent episode its own acknowledgement.
  if(['failed','needs-check','disconnected','owner-missing','unknown'].includes(kind))return kind+':'+(progress.health.lastActivityAt??0);
}
export function bulkPreparationNoticePhase(progress:WorkbenchSnapshot['bulkPreparation'],disconnected=false){return progress?(progress.status==='complete'?'complete':bulkPreparationAttentionKey(progress,disconnected)?'attention':'running'):undefined;}

export function FloatingPreparationPanel({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}){
  return <aside className="bulk-progress-float" role="region" aria-label={title}><header className="bulk-float-heading"><h2>{title}</h2><button type="button" className="icon-btn" aria-label={t('关闭前文整理面板')} onClick={onClose}><Icon name="close" size={16}/></button></header><div className="bulk-float-content">{children}</div></aside>;
}

export function ReadingRangePanel({ client, snapshot, onClose, onSettings, onStartReading, onModalChange, hidden=false }: { client:WorkbenchClient; snapshot:WorkbenchSnapshot; onClose:()=>void; onSettings:()=>void; onStartReading:()=>void;onModalChange?:(modal:boolean)=>void; hidden?:boolean }) {
  const {book, page, bulkPreparation:progress}=snapshot;
  const firstBody=book?.frontMatterIncluded?0:book?.frontMatterEnd??0;
  // Navigation has its own position. Only the saved reading point seeds consent.
  const [rangeMode,setRangeMode]=useState<'previous'|'section'>('previous');
  const [from,setFrom]=useState(String(firstBody));
  const [through,setThrough]=useState(String(Math.max(firstBody,book?.position??firstBody)));
  const [concurrency,setConcurrency]=useState('');
  const [chapterSearch,setChapterSearch]=useState('');
  const [error,setError]=useState(''),[checking,setChecking]=useState(false),[newRange,setNewRange]=useState(false);
  const pendingIntentRef=useRef(new Set<BulkUiIntent>()),inspectionRef=useRef(false),feedbackSequence=useRef(0);
  const [pendingIntents,setPendingIntents]=useState<ReadonlySet<BulkUiIntent>>(()=>new Set()),[feedback,setFeedback]=useState<BulkCommandFeedback>();
  const working=pendingIntents.has('start')||pendingIntents.has('resume')||pendingIntents.has('reconnect');
  const progressStamp=progress?JSON.stringify([progress.jobId,progress.status,progress.phase,progress.reason,progress.health.kind,progress.health.lastActivityAt,progress.savedChars,progress.usage.actual.total]):'';

  const [estimate,setEstimate]=useState<Awaited<ReturnType<WorkbenchClient['estimateBulkPreparation']>>>(),[estimateError,setEstimateError]=useState('');
  const canResume=!!progress?.health.actions.includes('resume');
  const busy=!!progress&&!canResume&&['queued','running','pausing'].includes(progress.status);
  const showProgress=!!progress&&(!newRange||progress.blocked);
  useEffect(()=>{onModalChange?.(!hidden&&!showProgress);return()=>onModalChange?.(false);},[hidden,showProgress,onModalChange]);
  const start=rangeMode==='previous'?firstBody:Number(from),end=Number(through);
  const selectedChapter=book?.chapters.find(chapter=>chapter.start<end&&chapter.end>=end)??book?.chapters.find(chapter=>chapter.start===end);
  const selectableChapters=book?.chapters.filter(chapter=>chapter.end>firstBody&&(!chapterSearch.trim()||chapter.title.includes(chapterSearch.trim())))??[];
  const budgetText=snapshot.budget?(snapshot.budget.tokenLimit===Number.MAX_SAFE_INTEGER?t('已用 {0} token，另有 {1} token 暂占额度。当前未设用量上限。',number(snapshot.budget.actualTokens),number(snapshot.budget.reservedTokens)):t('已用 {0} token，暂占 {1} token，还可用 {2} token。',number(snapshot.budget.actualTokens),number(snapshot.budget.reservedTokens),number(snapshot.budget.remainingTokens))):'';
  useEffect(()=>{
    setEstimate(undefined);setEstimateError('');
    if(showProgress||!book||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<firstBody||end<=start||end>book.textLength)return;
    let active=true;
    const timer=setTimeout(()=>{void client.estimateBulkPreparation(book.id,{ranges:[{start,end}]}).then(value=>{if(active)setEstimate(value);}).catch(error=>{if(active)setEstimateError(error instanceof Error?error.message:String(error));});},150);
    return()=>{active=false;clearTimeout(timer);};
  },[client,book?.id,book?.version,start,end,showProgress,snapshot.settings.serviceId,snapshot.settings.model,snapshot.settings.effort,snapshot.settings.maxOutput,snapshot.settings.contextLimit,snapshot.settings.api]);
  async function perform(intent:BulkUiIntent,action:()=>Promise<unknown>){
    if(pendingIntentRef.current.has(intent))return;
    pendingIntentRef.current.add(intent);setPendingIntents(new Set(pendingIntentRef.current));
    const sequence=++feedbackSequence.current;setFeedback({intent,state:'submitting',before:progressStamp,sequence});setError('');
    try{await action();setNewRange(false);setFeedback(previous=>previous?.sequence===sequence?{...previous,state:'accepted'}:previous);}
    catch(error){if(feedbackSequence.current===sequence)setError(error instanceof Error?error.message:t('这一步未完成，已保存的整理进度会保留。'));setFeedback(previous=>previous?.sequence===sequence?{...previous,state:'rejected'}:previous);}
    finally{pendingIntentRef.current.delete(intent);setPendingIntents(new Set(pendingIntentRef.current));}
  }
  async function inspect(){
    if(!progress||inspectionRef.current)return;inspectionRef.current=true;setChecking(true);setError('');
    try{await client.inspectBulkPreparation(progress.jobId);}catch(error){setError(workbenchErrorLabel(error instanceof Error?error.message:String(error)));}finally{inspectionRef.current=false;setChecking(false);}
  }
  async function prepare(){
    if(!book||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<firstBody||end<=start||end>book.textLength){setError(t('请选择已经读过的内容。结束位置要在开始位置之后。'));return;}
    const parallel=concurrency?Number(concurrency):undefined;
    if(parallel!==undefined&&(!Number.isSafeInteger(parallel)||parallel<1)){setError(t('同时处理的份数至少为 1，且必须是整数。'));return;}
    await perform('start',()=>client.startBulkPreparation(book.id,{ranges:[{start,end}],...(parallel!==undefined?{concurrency:parallel}:{})}));
  }
  if(hidden)return null;
  const Panel=showProgress?FloatingPreparationPanel:Dialog;
  const phaseLabel=progress?({settling:t('正在接收之前发出的结果'),planning:t('正在准备所选原文'),reading:t('正在整理并保存章节理解'),synthesis:t('正在把分段整理的内容接起来'),indexing:t('正在准备共读时查用的资料'),complete:t('整理结果已保存，共读时可查用。')})[progress.phase]:'';
  const rangeLabels=(ranges:{start:number;end:number}[])=>ranges.map(range=>{const chapters=book?.chapters.filter(chapter=>chapter.start<range.end&&chapter.end>range.start)??[];return chapters.length?chapters[0].title+(chapters.length>1?' — '+chapters.at(-1)!.title:''):t('原文位置 {0}–{1}',number(range.start),number(range.end));}).join('、');
  const completed=progress?.status==='complete',reusedOnly=!!progress&&completed&&progress.totalBatches===0&&progress.summary.processedChars===0;
  const disconnected=!!snapshot.connectionError;
  const lostWorker=progress?.health.kind==='owner-missing';
  const statusLabel=progress?(disconnected?t('连接已中断'):lostWorker?t('前文整理暂时无法继续'):progress.health.kind==='unknown'?t('有整理结果待确认'):bulkPreparationLabel(progress.status)):'';
  const showPhase=!!progress&&busy&&progress.status!=='pausing'&&!disconnected&&!lostWorker;
  const mayResume=canResume&&!disconnected;
  const receiptWaiting=feedback?.state==='accepted'&&['start','resume'].includes(feedback.intent)&&feedback.before===progressStamp;
  const mainSubmitting=pendingIntents.has('start')||pendingIntents.has('resume');
  const confirming=!!snapshot.clientOperations?.some(operation=>['startBulkPreparation','resumeBulkPreparation'].includes(operation.command));
  const mainMessage=mainSubmitting?(confirming?t('正在确认上一步是否生效…'):t('正在发送操作…')):receiptWaiting?t('已收到操作，正在读取进度…'):statusLabel||t('正在读取整理进度…');
  const failureReason=progress&&['failed','blocked'].includes(progress.status)?progress.reason||progress.health.message:undefined;
  const untilReady=t('整理全部完成后才能使用本书的伴读、问答和段评回应，暂停期间也是如此。你仍可自行阅读、查看聊天记录和写草稿。');


  return <Panel title={progress?.status==='complete'&&showProgress?t('前文整理完成'):t('前文整理')} onClose={onClose}>
    {showProgress&&progress?<>
      {!completed&&<div className="bulk-secondary-controls"><span>{pendingIntents.has('pause')?t('正在请求暂停…'):progress.status==='pausing'?t('正在保存已收到的整理结果'):t('暂停时会保存已收到的整理结果。')}</span><button type="button" className="btn btn-outline btn-small" disabled={!busy||!progress.health.actions.includes('pause')||progress.status==='pausing'||pendingIntents.has('pause')||disconnected} onClick={()=>void perform('pause',()=>client.pauseBulkPreparation(progress.jobId))}><Icon name="pause" size={12}/>{pendingIntents.has('pause')?t('正在发送操作…'):progress.status==='pausing'?t('正在暂停…'):t('暂停整理')}</button></div>}
      {!completed&&<div className={`callout${progress.blocked?' amber':''}`} role={failureReason?'alert':'status'}><strong>{statusLabel}</strong>{failureReason&&<p>{t('{0} 已保存的内容和费用记录会保留。',workbenchErrorLabel(failureReason))}</p>}<p>{untilReady}</p></div>}
      {(completed||showPhase)&&<p className="bulk-phase">{phaseLabel}</p>}
      {!completed&&<dl className="bulk-progress"><div><dt>{t('已保存的原文理解')}</dt><dd>{t('{0} / {1} 字',number(progress.savedChars),number(progress.totalChars))}</dd></div><div><dt>{t('前后内容整理')}</dt><dd>{progress.synthesisTotal?t('{0} / {1} 组',progress.synthesisDone,progress.synthesisTotal):t('等待分段整理结果')}</dd></div><div><dt>{t('实际输入 token')}</dt><dd>{number(progress.usage.actual.input)}</dd></div><div><dt>{t('实际输出 token')}</dt><dd>{number(progress.usage.actual.output)}</dd></div><div className="bulk-token-total"><dt>{t('本次实际合计 token')}</dt><dd>{number(progress.usage.actual.total)}</dd></div></dl>}
      {(progress.usage.reserved.total>0||progress.usage.unknownRequests>0)&&<p className="form-hint">{t('另有 {0} token 暂占额度，{1} 笔结果待确认。上方合计只含已确认的用量。',number(progress.usage.reserved.total),progress.usage.unknownRequests)}</p>}
      <details className="bulk-result-summary" open={progress.status==='complete'}><summary>{completed?t('本次整理结果'):t('已保存内容')}</summary>{!reusedOnly&&<p>{t('本次新整理 {0} 字',number(progress.summary.processedChars))}<small>{rangeLabels(progress.summary.processedRanges)}</small></p>}<p>{t('已有理解覆盖 {0} 字',number(progress.summary.reusedChars))}<small>{progress.summary.reusedRanges.length?rangeLabels(progress.summary.reusedRanges):t('本次所选内容均需新整理。')}</small></p>{!reusedOnly&&<p>{progress.summary.documentCountsComplete?t('新建 {0} 份理解资料，更新 {1} 份，沿用 {2} 份。',progress.summary.formedDocuments,progress.summary.updatedDocuments,progress.summary.reusedDocuments):t('已确认新建 {0} 份理解资料，更新 {1} 份。',progress.summary.formedDocuments,progress.summary.updatedDocuments)}</p>}{!reusedOnly&&!progress.summary.documentCountsComplete&&<small>{t('旧记录中只查得到以上数量。')}</small>}</details>
      {completed&&<div className="bulk-complete-tokens"><strong>{number(progress.usage.actual.total)}</strong><span>{t('本次实际合计 token')}</span><small>{t('输入 {0} · 输出 {1} token',number(progress.usage.actual.input),number(progress.usage.actual.output))}</small></div>}
      {!completed&&<div className="bulk-health" role="status"><p>{disconnected?t('连接已中断。这里显示上次收到的进度，重新连接可查看最新进度。'):preparationStatusLabel(progress.health.message)}</p>{progress.health.lastActivityAt&&<small>{t('最近活动 {0}',new Date(progress.health.lastActivityAt).toLocaleTimeString(locale()))}{progress.health.inFlight?t(' · {0} 项正在处理',progress.health.inFlight):''}</small>}{disconnected&&client.reconnect?<button className="text-action" disabled={working} onClick={()=>void perform('reconnect',()=>client.reconnect!())}>{t('重新连接')}</button>:progress.health.actions.includes('inspect')&&<button className="text-action" disabled={checking} onClick={()=>void inspect()}>{checking?t('正在检查…'):t('检查进度')}</button>}</div>}
      {progress.totalBatches===0&&progress.status==='complete'&&progress.usage.actual.total===0&&<p className="form-hint">{t('本次沿用已有整理结果，新增生成费用为零。')}</p>}
      <p className="bulk-book-usage">{t('本书前文整理共用 {0} token',number(progress.bookUsage.actual.total))}</p>
      <details><summary>{t('服务和用量')}</summary><p className="form-hint">{t('后台服务 {0}，思考强度为{1}。',snapshot.settings.model,modelEffortLabel(snapshot.settings.effort))}</p>{budgetText&&<p className="form-hint">{t('阅读存档累计用量（含伴读）')}: {budgetText}</p>}{completed&&<><button className="text-action" onClick={onSettings}>{t('查看服务与用量设置')}</button><br/><button className="text-action" onClick={()=>setNewRange(true)}>{t('整理另一段已读内容')}</button></>}</details>
      <details><summary>{t('本次整理范围')}</summary><p className="form-hint">{rangeLabels(progress.ranges)}</p><p className="form-hint">{progress.ranges.map(range=>`${number(range.start)}—${number(range.end)}`).join('、')}</p><p className="form-hint">{t('翻页或回看时，本次整理仍按这里列出的原文范围继续。已保存的资料和累计用量会保留。')}</p></details>
      <div className="dialog-actions bulk-main-actions"><button className="btn btn-outline" onClick={onClose}>{completed?t('关闭'):t('收起进度')}</button>{completed?<button className="btn btn-primary" onClick={onStartReading}><Icon name="play" size={14}/>{t('开始伴读')}</button>:mainSubmitting||receiptWaiting||busy?<div className="bulk-main-state" role="status" aria-live="polite">{mainMessage}</div>:mayResume?<button className="btn btn-primary" disabled={working||snapshot.backgroundModelReady===false} onClick={()=>void perform('resume',()=>client.resumeBulkPreparation(progress.jobId))}>{t('继续前文整理')}</button>:<div className="bulk-main-state" role="status">{mainMessage}</div>}</div>
      {mayResume&&!busy&&!receiptWaiting&&snapshot.mode==='live'&&<p className="form-hint">{t('继续时会从已保存的进度接着处理，可能产生新的费用。')}</p>}
    </>:<>
      <p className="callout">{t('已读过一部分？整理后，伙伴可以从你的进度接着读。你也可以跳过这一步。')}</p>
      <div className="choice-row range-choices"><button className={`choice${rangeMode==='previous'?' selected':''}`} onClick={()=>setRangeMode('previous')}><strong>{t('从开头整理到已读位置')}</strong></button><button className={`choice${rangeMode==='section'?' selected':''}`} onClick={()=>setRangeMode('section')}><strong>{t('只整理一段前文')}</strong><small>{t('适合跳过部分章节时使用')}</small></button></div>
      {page&&<p className="form-hint">{t('当前浏览 {0}。跳章只改变浏览位置。',page.chapterTitle)}</p>}
      <label className="form-field"><span>{t('查找已读章节')}</span><input type="search" value={chapterSearch} onChange={event=>setChapterSearch(event.target.value)} placeholder={t('输入章节名称')}/></label>
      {rangeMode==='section'&&<label className="form-field"><span>{t('从哪里开始整理')}</span><select value={from} onChange={event=>setFrom(event.target.value)}>{!selectableChapters.some(chapter=>chapter.start===Number(from))&&<option value={from}>{t('保存的位置 · {0}',number(Number(from)))}</option>}{selectableChapters.filter(chapter=>chapter.start>=firstBody).map(chapter=><option key={chapter.index} value={chapter.start}>{chapter.title} {t('· 开头')}</option>)}</select></label>}
      <label className="form-field"><span>{t('你已经读到哪里')}</span><select value={through} onChange={event=>setThrough(event.target.value)}><option value={through}>{selectedChapter?selectedChapter.title+' · '+t('已选位置'):t('保存的阅读位置')}</option>{selectableChapters.flatMap(chapter=>[<option key={`${chapter.index}:start`} value={Math.max(firstBody,chapter.start)}>{chapter.title} {t('· 到本章之前')}</option>,<option key={`${chapter.index}:end`} value={chapter.end}>{chapter.title} {t('· 已读完本章')}</option>])}</select></label>
      <p className="form-hint">{estimate?t('本次包含 {0} 字，其中 {1} 字已有整理结果。',number(estimate.chars),number(estimate.reusedChars)):t('请选择你已经读过的章节或位置。')}</p>
      {estimate&&<div className="callout"><strong>{t('预计新增用量约 {0} token',number(estimate.total))}</strong>{estimate.cost!==undefined&&<p>{t('预计费用 {0}（按所选服务的价格）',estimate.cost.toPrecision(3))}</p>}<p className="form-hint">{t('用量按所选正文和服务设置保守估算，也包含前后内容的整理。实际用量会随服务返回的结果变化。')}</p></div>}{estimateError&&<p className="form-hint">{workbenchErrorLabel(estimateError)}</p>}
      <details className="exact-range"><summary>{t('高级设置')}</summary><p className="form-hint">{t('可以按原文中的文字位置调整范围。伙伴只会获得这次选中内容的阅读许可，其他内容沿用已有许可。')}</p>{rangeMode==='section'&&<label className="form-field"><span>{t('起始文字位置')}</span><input type="number" min={firstBody} max={book?.textLength} value={from} onChange={event=>setFrom(event.target.value)}/></label>}<label className="form-field"><span>{t('结束文字位置')}</span><input type="number" min={firstBody} max={book?.textLength} value={through} onChange={event=>setThrough(event.target.value)}/></label><label className="form-field"><span>{t('同时处理几份（留空用 2）')}</span><input type="number" min={1} value={concurrency} onChange={event=>setConcurrency(event.target.value)}/></label></details>
      <p className="form-hint">{snapshot.mode==='live'?t('后台服务 {0}，思考强度为{1}。',snapshot.settings.model||t('待设置'),modelEffortLabel(snapshot.settings.effort)):t('当前为界面演示，可以试用整理流程。')}</p>{budgetText&&<p className="form-hint">{budgetText}</p>}<p className="form-hint">{t('本次整理使用阅读存档的现有额度。')}</p>
      <p className="callout amber">{untilReady}</p>
      <div className="dialog-actions"><button className="btn btn-outline" onClick={onClose}>{t('暂不整理')}</button><button className="btn btn-primary" disabled={working||receiptWaiting||snapshot.busyAction||snapshot.backgroundModelReady===false} onClick={()=>void prepare()}><Icon name="play" size={14}/>{mainSubmitting||receiptWaiting?mainMessage:t('开始整理')}</button></div>
    </>}
    {error&&<p className="callout amber" role="alert">{workbenchErrorLabel(error)}</p>}
    {!completed&&<button className="text-action" onClick={onSettings}>{snapshot.backgroundModelReady===false?t('设置后台服务'):t('查看服务与用量设置')}</button>}
  </Panel>;
}
