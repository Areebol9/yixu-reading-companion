import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {Chat,Range} from '../core/types.ts';
import {subtractRanges} from '../core/books.ts';
import type {WorkbenchClient} from './contract.ts';
import {chatReplyLayout,lastObservedReplyPart,nextReplyBubbleMs,observedReplyParts,retainedReplyRanges} from './chat-reply-layout.ts';
import {MarkdownMessage} from './MarkdownMessage.tsx';
import {ReplyVisibility,replyWindowInFront,useReplyWindowInFront} from './ReplyVisibility.tsx';
import {isEmojiOnlyText} from './EmojiInteraction.tsx';
import {t} from './i18n.ts';

type Reply=Pick<Chat,'id'|'bookId'|'role'|'chatDisplay'|'presentationReceipt'>;
export function ChatReplyBody({chat,streamId,text,display,client,visible,followingLatest=true,timing,animated,interrupted}:{chat?:Reply;streamId?:string;text:string;display:NonNullable<Chat['chatDisplay']>;client:WorkbenchClient;visible:boolean;followingLatest?:boolean;timing?:{visibleAt?:number};animated:boolean;interrupted:boolean}){
  const layout=useMemo(()=>chatReplyLayout(text,display),[text,display]);
  const [count,setCount]=useState(1),[expanded,setExpanded]=useState(false);
  const laidOut=useRef<{text:string;parts:Range[]}>({text:'',parts:[]});
  const observed=useRef<{id?:string;text:string;ranges:Range[]}>({text:'',ranges:[]});
  const identity=chat?.id??streamId;
  const canPresent=useReplyWindowInFront()&&visible&&followingLatest;
  const receipts=chat?.presentationReceipt?.visibleRanges??[];
  const lastSeen=lastObservedReplyPart(layout.parts,receipts);
  const stableParts=laidOut.current.parts.map(part=>({start:part.start,end:Math.min(part.end,text.length)})).filter(part=>part.end>part.start&&laidOut.current.text.slice(part.start,part.end)===text.slice(part.start,part.end));
  const pausedLayout=lastSeen>stableParts.length?layout.parts.slice(0,lastSeen):stableParts;
  const presentedCount=Math.max(count,lastSeen);
  const frozenRanges=interrupted&&!expanded?retainedReplyRanges(text,receipts,observed.current.id===identity?observed.current:undefined):undefined;
  const parts=frozenRanges?observedReplyParts(layout.parts,frozenRanges):expanded||!animated?layout.parts:
    canPresent?layout.parts.slice(0,presentedCount):pausedLayout;
  const clipped=layout.preview&&!expanded&&!interrupted;

  useLayoutEffect(()=>{
    if(canPresent&&!interrupted&&!expanded)laidOut.current={text,parts};
  });
  useLayoutEffect(()=>{
    if(!animated||!canPresent||interrupted||expanded||presentedCount>=layout.parts.length)return;
    const timer=setTimeout(()=>{if(replyWindowInFront())setCount(previous=>Math.max(previous,lastSeen)+1);},nextReplyBubbleMs);
    return()=>clearTimeout(timer);
  },[animated,canPresent,interrupted,expanded,presentedCount,lastSeen,layout.parts.length]);

  const remaining=frozenRanges?subtractRanges([{start:0,end:text.length}],frozenRanges).some(range=>text.slice(range.start,range.end).trim()):
    clipped||parts.at(-1)?.end!==layout.parts.at(-1)?.end;
  return <>
    <ReplyVisibility chatId={chat?.id} streamId={streamId} text={text} message={chat} client={client} visible={visible&&!frozenRanges}
      recordTiming={!!timing} confirmed={timing?.visibleAt!==undefined} onObserved={(source,ranges)=>{
        observed.current={id:identity,text:source,ranges:retainedReplyRanges(source,ranges,observed.current.id===identity?observed.current:undefined)};
      }}>
      <div className="chat-reply-bubbles">
        {parts.map(part=>{
          const original=text.slice(part.start,part.end);
          return <div key={part.start} className={'chat-body'+(isEmojiOnlyText(original)?' emoji-only-text':'')+(clipped?' chat-reply-preview':'')} data-chat-part-start={part.start} data-chat-part-end={part.end}>
            <MarkdownMessage text={original} sourceOffset={part.start} retainedRanges={frozenRanges}/>
          </div>;
        })}
      </div>
    </ReplyVisibility>
    {chat&&(expanded||remaining&&(interrupted||!animated||clipped))&&<button type="button" className="text-action chat-view-full" aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>{expanded?t('收起全文'):t('查看全文')}</button>}
  </>;
}
