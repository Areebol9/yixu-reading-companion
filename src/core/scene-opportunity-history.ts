import {bookVersionAllowsRange,bookVersionAllowsRanges} from './book-versions.ts';
import {bookTextSlice,covers,mergeRanges} from './books.ts';
import {chatBelongsToPartner} from './discussion-recall.ts';
import {originalParagraphRanges} from './original-paragraphs.ts';
import {ordinaryReadingTask} from './terminated-reading-continuation.ts';
import type {Book,State,Range,ReadingDraft,ReadingRecord,Usage} from './types.ts';
import type {ParagraphAnchor} from './paragraph-comments.ts';

/** Request, draft and domain record IDs have distinct owners. */
export function sceneResultRelation(state:State,record:ReadingRecord):ReadingRecord['sceneResult']{
  if(record.sceneResult)return record.sceneResult;
  for(const usage of state.usage){const receipt=usage.agentResponse?.material?.operations?.find(operation=>operation.readingId===record.id);if(receipt)return{requestId:usage.id,chatIds:receipt.chatIds??[]};}
  return undefined;
}

/** New spoken exchanges identify the context of a prepared response. Likes and
 * emoji remain in the next supplied conversation but do not restart a paid
 * preview of the same unread original. */
export function sceneExchangeIdentity(state:State,bookId:string):unknown[]{
  const explicit=new Set((state.queryCheckpoints??[]).map(question=>question.questionId));
  return state.chats.filter(chat=>chat.bookId===bookId&&chatBelongsToPartner(state,chat)&&!chat.excluded&&!chat.outdatedBy&&!chat.replacedBy&&!chat.futureGrant&&
    (chat.role==='user'||explicit.has(chat.replyTo??'')))
    .map(chat=>[chat.id]);
}

/** Completed judgements own their original paragraphs. A saved preview still
 * owns its paragraphs while waiting for delivery within the same exchange.
 * This only affects scheduling. The preview's publication fence is separate. */
export function completedSceneRanges(state:State,book:Book,contextKey:string,options:{includeUnreadPreviews?:boolean;conversationId?:string;releasedPreviewDraftIds?:ReadonlySet<string>}={}):Range[]{
  const calls=new Map(state.usage.map(usage=>[usage.id,usage]));
  const sessions=new Map(state.agentSessions?.map(session=>[session.id,session]));
  const drafts=new Map(state.readingDrafts?.map(draft=>[draft.id,draft]));
  const receipts=new Map(state.usage.flatMap(usage=>(usage.agentResponse?.material?.operations??[]).filter(operation=>operation.readingId).map(operation=>[operation.readingId!,{usage,chatIds:operation.chatIds??[]}] as const)));
  const expressions=new Map<string,State['chats']>();
  for(const chat of state.chats){const id=chat.publication?.scene?.usageId;if(id){const list=expressions.get(id)??[];list.push(chat);expressions.set(id,list);}}
  return mergeRanges((state.readings??[]).flatMap(record=>{
    if(record.bookId!==book.id||record.partnerId!==state.partnerId||!record.expressionOnly||!record.sceneJudgment||!bookVersionAllowsRanges(book,record.version,record.ranges))return[];
    if(record.sceneOpportunity?.preview&&!covers(book.known,record.sceneOpportunity.preview)&&!options.includeUnreadPreviews)return[];
    const receipt=receipts.get(record.id),usage=record.sceneResult?calls.get(record.sceneResult.requestId):receipt?.usage,task=usage?.requestKey?ordinaryReadingTask(usage.requestKey):undefined;
    const resultIds=new Set(record.sceneResult?.chatIds??receipt?.chatIds??[]),results=[...new Map([...(usage?expressions.get(usage.id)??[]:[]),...state.chats.filter(chat=>resultIds.has(chat.id))].map(chat=>[chat.id,chat])).values()];
    if(results.some(chat=>chat.publication?.status==='published'&&!chat.excluded&&!chat.outdatedBy&&!chat.replacedBy))return record.ranges;
    // A paid answer awaiting local delivery/save is still owned. An abandoned
    // expression alone is not a completed response to the reader's scene.
    if(record.sceneJudgment!=='quiet'&&!results.some(chat=>chat.publication?.status!=='obsolete'))return[];
    if(!record.sceneOpportunity?.preview)return record.ranges;
    const origin=usage?.agentSessionId?sessions.get(usage.agentSessionId):undefined;
    const draft=record.draftId?drafts.get(record.draftId):undefined;
    const conversationId=results.find(chat=>chat.publication?.scene)?.publication?.scene?.sessionId??origin?.conversationId;
    const waiting=results.some(chat=>!chat.outdatedBy&&!chat.replacedBy&&['deferred','save-failed'].includes(chat.publication?.status??''));
    if(task?.observationId!==contextKey||draft&&options.releasedPreviewDraftIds?.has(draft.id)||options.conversationId&&conversationId&&options.conversationId!==conversationId||
      origin?.status==='invalidated'||draft?.blockedReason||record.sceneJudgment==='expressions'&&(!draft||!waiting))return[];
    return record.ranges;
  }));
}

/** A changed exchange can release the prepared window while a durable note
 * still has its own original paragraph to publish. The caller checks the
 * currently usable frozen sources before reserving that paragraph. */
export function pendingPreviewParagraphAnchors(state:State,book:Book,contextKey:string,conversationId:string,includeSameExchange=false):{draft:ReadingDraft;anchor:ParagraphAnchor;usage:Usage;sameExchange:boolean}[]{
  const drafts=new Map((state.readingDrafts??[]).filter(draft=>draft.bookId===book.id&&draft.version===book.version&&
    draft.partnerId===state.partnerId&&draft.input==='现场参与'&&draft.sceneOpportunity?.preview&&!draft.blockedReason&&!draft.continuation).map(draft=>[draft.id,draft]));
  if(!drafts.size)return [];
  const notes=state.chats.filter(chat=>chat.bookId===book.id&&chat.partnerId===state.partnerId&&chat.sessionId===conversationId&&
    chat.role==='assistant'&&chat.presentation==='paragraph'&&chat.anchor&&!chat.readingReaction&&!chat.replyTo&&!chat.futureGrant&&
    !chat.outdatedBy&&!chat.replacedBy&&chat.publication?.scene?.sessionId===conversationId&&
    (chat.publication.status==='deferred'||chat.publication.status==='save-failed'));
  if(!notes.length)return [];
  const usages=new Map(state.usage.map(usage=>[usage.id,usage]));
  const origins=new Map((state.agentSessions??[]).map(record=>[record.id,record]));
  const settled=(usage:Usage|undefined):usage is Usage=>!!usage&&usage.status==='complete'&&usage.dispatchState==='response-received'&&
    !usage.modelOutcome&&usage.readingTaskFailure?.kind!=='source-invalid'&&usage.readingTaskFailure?.disposition!=='history';
  const pending:{draft:ReadingDraft;anchor:ParagraphAnchor;usage:Usage;sameExchange:boolean}[]=[];
  for(const reading of state.readings??[]){
    const preview=reading.sceneOpportunity?.preview,draft=reading.draftId&&drafts.get(reading.draftId);
    if(!draft||!preview||!reading.expressionOnly||reading.sceneJudgment!=='expressions'||reading.sceneCommentIds?.length||
      reading.bookId!==book.id||reading.version!==book.version||reading.partnerId!==state.partnerId)continue;
    const relation=sceneResultRelation(state,reading),terminal=relation&&usages.get(relation.requestId);
    if(!settled(terminal)||terminal.questionId||!terminal.requestKey)continue;
    const task=ordinaryReadingTask(terminal.requestKey),origin=terminal.agentSessionId&&origins.get(terminal.agentSessionId);
    if(task?.kind!=='scene'||(!includeSameExchange&&task.observationId===contextKey)||terminal.agentSessionId&&
      (!origin||origin.status!=='complete'||origin.taskKey!==terminal.requestKey||(origin.conversationId!==undefined&&origin.conversationId!==conversationId)||
      origin.bookId!==book.id||origin.version!==book.version||origin.partnerId!==state.partnerId))continue;
    for(const note of notes){
      const scene=note.publication!.scene!,anchor=note.anchor!,usage=usages.get(scene.usageId);
      if(!settled(usage)||usage.questionId||usage.serviceId!==terminal.serviceId||usage.agentSessionId!==terminal.agentSessionId||
        usage.requestKey!==terminal.requestKey||scene.requestKey!==terminal.requestKey||
        anchor.bookId!==book.id||!bookVersionAllowsRange(book,anchor.version,anchor)||!covers([preview],anchor)||!covers(reading.ranges,anchor))continue;
      pending.push({draft,anchor,usage,sameExchange:task.observationId===contextKey});
    }
  }
  return pending;
}

export function heldPreviewParagraphRanges(book:Book,chapter:Range,anchors:readonly ParagraphAnchor[]):Range[]{
  const matching=anchors.filter(anchor=>covers([chapter],anchor)&&bookTextSlice(book,anchor.start,anchor.end)===anchor.quote);
  if(!matching.length)return [];
  return originalParagraphRanges(book,{start:Math.min(...matching.map(anchor=>anchor.start)),end:Math.max(...matching.map(anchor=>anchor.end))})
    .filter(paragraph=>matching.some(anchor=>covers([paragraph],anchor)));
}
