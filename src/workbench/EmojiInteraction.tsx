import { t } from './i18n.ts';
import {useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {MessageEmojiReaction} from '../core/types.ts';
import {isSingleEmoji,localReaderActorId} from '../core/message-reactions.ts';
import './emoji-interactions.css';

export {isEmojiOnlyText} from '../core/message-reactions.ts';

const commonEmoji=['👍','❤️','😊','😂','🥹','🤔','😮','😢','👏','🎉','🙌','✨','👀','💡','🫂','🔥','😅','😭','😌','🙏','💔','💯','🤝','🤩'];

export function EmojiPicker({onSelect,onClose,anchor}:{onSelect:(emoji:string)=>void;onClose?:()=>void;anchor?:HTMLElement|null}){
  const [custom,setCustom]=useState('');
  const popup=useRef<HTMLDivElement>(null),closeRef=useRef(onClose);closeRef.current=onClose;
  const close=(restoreFocus=false)=>{closeRef.current?.();if(restoreFocus)anchor?.focus({preventScroll:true});};
  useLayoutEffect(()=>{
    const element=popup.current;if(!anchor||!element)return;
    let frame=0;
    const place=()=>{
      const viewport=window.visualViewport,left=viewport?.offsetLeft??0,top=viewport?.offsetTop??0,width=viewport?.width??innerWidth,height=viewport?.height??innerHeight,margin=8,gap=6;
      const rect=anchor.getBoundingClientRect();
      element.style.width=Math.max(1,Math.min(288,width-margin*2))+'px';
      element.style.maxHeight=Math.max(1,height-margin*2)+'px';
      const bounds=element.getBoundingClientRect(),maxLeft=left+width-margin-bounds.width,maxTop=top+height-margin-bounds.height;
      const below=rect.bottom+gap,preferred=below+bounds.height<=top+height-margin?below:rect.top-gap-bounds.height;
      element.style.left=Math.max(left+margin,Math.min(rect.left,maxLeft))+'px';
      element.style.top=Math.max(top+margin,Math.min(preferred,maxTop))+'px';
      element.style.visibility='visible';
    };
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(place);};
    const dismiss=(event:PointerEvent)=>{if(!element.contains(event.target as Node)&&!anchor.contains(event.target as Node))closeRef.current?.();};
    place();element.querySelector<HTMLButtonElement>('.emoji-picker-grid button')?.focus({preventScroll:true});
    const resize=new ResizeObserver(schedule);resize.observe(element);resize.observe(anchor);
    window.addEventListener('resize',schedule);window.addEventListener('scroll',schedule,true);window.visualViewport?.addEventListener('resize',schedule);window.visualViewport?.addEventListener('scroll',schedule);document.addEventListener('pointerdown',dismiss,true);
    return()=>{cancelAnimationFrame(frame);resize.disconnect();window.removeEventListener('resize',schedule);window.removeEventListener('scroll',schedule,true);window.visualViewport?.removeEventListener('resize',schedule);window.visualViewport?.removeEventListener('scroll',schedule);document.removeEventListener('pointerdown',dismiss,true);};
  },[anchor]);
  const valid=isSingleEmoji(custom);
  const select=(emoji:string)=>{onSelect(emoji);close(true);};
  const content=<div className="emoji-picker" role="group" aria-label={t("选择表情")} onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();close(true);}}}>
    <div className="emoji-picker-header"><span>{t("选择表情")}</span>{onClose&&<button type="button" className="text-action" aria-label={t("关闭表情选择")} onClick={()=>close(true)}>{t("关闭")}</button>}</div>
    <div className="emoji-picker-grid">{commonEmoji.map(emoji=><button type="button" key={emoji} aria-label={t("选择 {0}",emoji)} onClick={()=>select(emoji)}>{emoji}</button>)}</div>
    <form className="emoji-picker-custom" onSubmit={event=>{event.preventDefault();if(valid)select(custom);}}><input aria-label={t("其他表情")} placeholder={t("输入或粘贴一个表情")} value={custom} onChange={event=>setCustom(event.target.value)} maxLength={64}/><button type="submit" className="text-action" disabled={!valid}>{t("使用")}</button></form>
  </div>;
  return anchor?createPortal(<div ref={popup} className="emoji-picker-popover" style={{visibility:'hidden'}}>{content}</div>,document.body):content;
}

export function EmojiReactionAction({onSelect,disabled=false}:{onSelect:(emoji:string)=>void;disabled?:boolean}){
 const [open,setOpen]=useState(false),trigger=useRef<HTMLButtonElement>(null);
 return <div className={`message-reaction-action${open?' is-open':''}`}><button ref={trigger} type="button" className="message-action" title={t('添加表情回应')} aria-label={t('添加表情回应')} aria-expanded={open} disabled={disabled} onClick={()=>setOpen(value=>!value)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 14s1.4 3 4 3 4-3 4-3"/><circle cx="8.5" cy="9" r=".7"/><circle cx="15.5" cy="9" r=".7"/></svg></button>{open&&!disabled&&<EmojiPicker anchor={trigger.current} onClose={()=>setOpen(false)} onSelect={emoji=>onSelect(emoji)}/>}</div>;
}

export function MessageEmojiReactions({reactions=[],onToggle,disabled=false,partnerName=t("伙伴"),actorNames={},allowAdd=true}:{
  reactions?:readonly Readonly<MessageEmojiReaction>[];onToggle:(emoji:string,active:boolean)=>void;disabled?:boolean;partnerName?:string;actorNames?:Readonly<Record<string,string>>;allowAdd?:boolean;
}){
  const [choosing,setChoosing]=useState(false),trigger=useRef<HTMLButtonElement>(null);
  const groups=new Map<string,Readonly<MessageEmojiReaction>[]>();
  for(const reaction of reactions){const group=groups.get(reaction.emoji)??[];group.push(reaction);groups.set(reaction.emoji,group);}
  const name=(reaction:Readonly<MessageEmojiReaction>)=>reaction.actor==='user'?t("我"):actorNames[reaction.actorId]??partnerName;
  const mine=(group:readonly Readonly<MessageEmojiReaction>[])=>group.some(reaction=>reaction.actor==='user'&&reaction.actorId===localReaderActorId);
  if(!groups.size&&!allowAdd)return null;
  return <div className="message-emoji-interaction">
    <div className="message-emoji-reactions" aria-label={t("表情回应")}>
      {[...groups].map(([emoji,group])=>{const selected=mine(group),authors=group.map(name).join('、');return <button type="button" key={emoji} className={`message-emoji-reaction${selected?' selected':''}`} aria-pressed={selected} title={`${authors} · ${selected?t("点击撤销我的回应"):t("点击添加我的回应")}`} aria-label={`${emoji}，${authors}，${selected?t("撤销我的回应"):t("添加我的回应")}`} disabled={disabled} onClick={()=>onToggle(emoji,!selected)}><span className="reaction-emoji">{emoji}</span><span>{group.length}</span></button>;})}
      {allowAdd&&<button ref={trigger} type="button" className="text-action emoji-add" aria-expanded={choosing} disabled={disabled} onClick={()=>setChoosing(value=>!value)}>{t("+ 表情")}</button>}
    </div>
    {choosing&&!disabled&&<EmojiPicker anchor={trigger.current} onClose={()=>setChoosing(false)} onSelect={emoji=>onToggle(emoji,true)}/>}
  </div>;
}
