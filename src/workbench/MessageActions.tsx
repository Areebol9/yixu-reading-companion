import {createContext,useContext,useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {t} from './i18n.ts';
import {Icon} from './icons.tsx';
import {EmojiReactionAction} from './EmojiInteraction.tsx';
import {copyMessageText} from './message-actions.ts';
import type {MessageActionPorts,MessageActionTarget} from './message-actions.ts';

const MessageActionContext=createContext<MessageActionPorts>({});
export function MessageActionsProvider({ports,children}:{ports:MessageActionPorts;children:ReactNode}){return <MessageActionContext.Provider value={ports}>{children}</MessageActionContext.Provider>;}
export function MessageActions({target,reactionDisabled,onReaction,onReply,onLike,liked=false,likeDisabled=false,children}:{target:MessageActionTarget;reactionDisabled?:boolean;onReaction:(emoji:string)=>void;onReply?:()=>void;onLike?:()=>void;liked?:boolean;likeDisabled?:boolean;children?:ReactNode}){
 const ports=useContext(MessageActionContext),[notice,setNotice]=useState(''),[pending,setPending]=useState<string>(),action=useRef(false),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),2500);return()=>clearTimeout(timer);},[notice]);
 async function invoke(kind:'copy'|'speak'|'share'){
  if(action.current)return;action.current=true;setPending(kind);setNotice('');
  try{if(kind==='copy'){if(ports.copy)await ports.copy(target);else await copyMessageText(target.text);}else await ports[kind]?.(target);if(mounted.current)setNotice(kind==='copy'?t('已复制'):kind==='speak'?t('已发送朗读请求'):t('已发送分享请求'));}
  catch{if(mounted.current)setNotice(kind==='copy'?t('复制未完成，请重试'):t('操作未完成，请重试'));}
  finally{action.current=false;if(mounted.current)setPending(undefined);}
 }
 return <div className="message-actions-region"><div className="message-actions" role="group" aria-label={t('消息操作')}>
  <button type="button" className="message-action" title={t('复制')} aria-label={t('复制消息')} disabled={!!pending} onClick={()=>void invoke('copy')}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg></button>
  <EmojiReactionAction disabled={reactionDisabled} onSelect={onReaction}/>
  {onReply&&<button type="button" className="message-action" title={t('回复')} aria-label={t('回复这条消息')} onClick={onReply}><Icon name="chat" size={15}/></button>}
  {onLike&&<button type="button" className={`message-action${liked?' selected':''}`} title={liked?t('取消赞'):t('点赞')} aria-label={liked?t('取消赞'):t('点赞')} aria-pressed={liked} disabled={likeDisabled} onClick={onLike}><Icon name="heart" size={15}/></button>}
  {ports.speak&&<button type="button" className="message-action" title={t('朗读')} aria-label={t('朗读消息')} disabled={!!pending} onClick={()=>void invoke('speak')}><Icon name="play" size={15}/></button>}
  {ports.share&&<button type="button" className="message-action" title={t('分享')} aria-label={t('分享消息')} disabled={!!pending} onClick={()=>void invoke('share')}><Icon name="export" size={15}/></button>}
  {children}
 </div><span className="message-action-notice" role="status" aria-live="polite">{notice}</span></div>;
}
