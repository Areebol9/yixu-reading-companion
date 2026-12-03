import type { WorkbenchEvent, WorkbenchSnapshot } from './contract.ts';
import {t,systemText} from './i18n.ts';
import {workbenchErrorLabel} from './copy.ts';
export type ProcessEventGroup={event:WorkbenchEvent;count:number;firstAt:number};

/** Plain-language projection only; diagnostic originals stay in the archive. */
export function processEventLabel(event:Pick<WorkbenchEvent,'kind'|'title'|'detail'>):string{
  if(event.kind==='error')return workbenchErrorLabel(event.title);
  if(event.kind==='tool')return /^(?:read|search|recall|discover|lookup|history)/.test(event.detail??'')?t('查阅相关内容'):/react_to_message/.test(event.detail??'')?t('尝试留下表情回应'):/(?:submit|finish)/.test(event.detail??'')?t('提交整理后的内容'):t('处理相关资料');
  if(event.title==='模型请求派发')return t('开始发送这次内容');
  if(event.title==='收到首段响应')return t('开始收到内容');
  if(event.title==='收到首段可显示正文')return t('回答开始有可显示的文字');
  if(event.title==='模型响应返回')return t('这次返回的内容已收到');
  if(event.title==='阅读与交流队列变化')return t('阅读与交流进度已更新');
  if(event.title==='可见正文许可已保存')return t('这段正文已记入伴读记录');
  if(event.title==='答复已由核心放行')return t('回答已可查看');
  if(event.title==='答复实际进入可见区域')return t('回答已在页面显示');
  if(event.title==='核心放行主动反应')return t('伙伴的想法已可查看');
  if(/模型|派发|执行者|候选|回执|原答|宿主|补存|待核|预留|队列|维护|现场|requestId|schema/i.test(event.title))return t('处理进度已更新');
  return systemText(event.title,'操作记录');
}

/** Display grouping only; the original persisted events are never changed. */
export function groupProcessEvents(events:readonly WorkbenchEvent[]):ProcessEventGroup[]{
  const groups:ProcessEventGroup[]=[];
  const key=(event:WorkbenchEvent)=>JSON.stringify([event.kind,event.title,event.detail,event.mode,event.requestId,event.chatId,event.elapsedMs,event.readingFlow]);
  let lastKey='';
  for(let index=events.length-1;index>=0;index--){const event=events[index],nextKey=key(event),last=groups.at(-1);if(last&&nextKey===lastKey){last.count++;last.firstAt=event.at;}else groups.push({event,count:1,firstAt:event.at});lastKey=nextKey;}
  return groups;
}

export function currentProcessEvents(snapshot:WorkbenchSnapshot):WorkbenchEvent[]{
  const session=snapshot.app.session,bookId=snapshot.book?.id;
  const currentActivities=snapshot.app.activities.filter(item=>item.bookId===bookId&&!['complete','quiet','obsolete'].includes(item.stage));
  const requests=new Set(currentActivities.flatMap(item=>item.requestId?[item.requestId]:[]));
  const chats=new Set(snapshot.app.state.chats.filter(chat=>chat.bookId===bookId&&chat.sessionId===session?.id).map(chat=>chat.id));
  const conversation=snapshot.app.state.conversations.find(item=>item.id===session?.id&&item.bookId===bookId);
  const domain=snapshot.events.at(-1)?.clockDomain;
  return snapshot.events.filter(event=>!!event.requestId&&requests.has(event.requestId)||!!event.chatId&&chats.has(event.chatId)||!event.requestId&&!event.chatId&&!!conversation&&event.at>=conversation.createdAt&&event.clockDomain===domain);
}
