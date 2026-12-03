import {useEffect,useRef,useSyncExternalStore,type ReactNode} from 'react';
import type {WorkbenchClient,WorkbenchParagraphComment} from './contract.ts';
import {observeReplyVisibility,visibleReplyRange,visibleReplyRanges} from './reply-visibility.ts';
import type {Chat,Range} from '../core/types.ts';
import {bookVersionAllowsRange} from '../core/book-versions.ts';
import {covers,mergeRanges,subtractRanges} from '../core/books.ts';
import {validReplyRange} from '../core/chat-presentation.ts';
import {MarkdownMessage} from './MarkdownMessage.tsx';
import {manualReadingVisible} from './desktop-window.ts';

export function replyWindowInFront():boolean{
  return typeof document!=='undefined'&&document.visibilityState==='visible'&&document.hasFocus();
}
function observeReplyWindow(change:()=>void){
  window.addEventListener('focus',change);window.addEventListener('blur',change);
  document.addEventListener('visibilitychange',change);
  return()=>{window.removeEventListener('focus',change);window.removeEventListener('blur',change);document.removeEventListener('visibilitychange',change);};
}
const noReplyWindow=()=>false;
export function useReplyWindowInFront(){return useSyncExternalStore(observeReplyWindow,replyWindowInFront,noReplyWindow);}

type Message=Pick<Chat,'id'|'bookId'|'role'|'chatDisplay'|'presentationReceipt'>;
export function ReplyVisibility({chatId,streamId,client,text,visible,confirmed,recordTiming=true,paragraphComment,message,children,onObserved}:{chatId?:string;streamId?:string;client:WorkbenchClient;text:string;visible:boolean;confirmed?:boolean;recordTiming?:boolean;paragraphComment?:WorkbenchParagraphComment;message?:Message;children?:ReactNode;onObserved?:(source:string,ranges:Range[])=>void}){
  const content=useRef<HTMLDivElement>(null);
  const recorded=useRef<{scope?:string;timing:boolean;seen:boolean;ranges:Range[]}>({timing:false,seen:false,ranges:[]});
  const latest=useRef({message,paragraphComment,text,visible,confirmed,onObserved});latest.current={message,paragraphComment,text,visible,confirmed,onObserved};
  const paragraph=!!paragraphComment,exact=paragraph||!!streamId||!!message?.chatDisplay,identity=chatId??streamId;
  const archiveId=client.getSnapshot().sessionId;
  useEffect(()=>{
    const scope=JSON.stringify([archiveId,identity]);
    if(recorded.current.scope!==scope)recorded.current={scope,timing:false,seen:false,ranges:[]};
    const receipt=recorded.current;
    const element=content.current,scroller=element?.closest<HTMLElement>(paragraph?'.inline-note-content,.drawer-content':'.companion-conversation,.inline-note-content,.drawer-content');
    if(!visible||!element||!scroller||!identity)return;
    const currentTarget=()=>{
      const snapshot=client.getSnapshot(),comment=latest.current.paragraphComment;
      if(snapshot.sessionId!==archiveId)return;
      if(comment){
        const book=snapshot.book;
        if(comment.id!==chatId||comment.text!==latest.current.text||!book||comment.anchor.bookId!==book.id||
          !bookVersionAllowsRange(book,comment.anchor.version,comment.anchor)||!covers(book.known,comment.anchor))return;
        return {bookId:book.id,role:comment.role,presentationReceipt:comment.presentationReceipt};
      }
      const chat=snapshot.app.state.chats.find(item=>item.id===chatId)??latest.current.message;
      if(!chat||chat.id!==chatId||chat.bookId!==snapshot.book?.id)return;
      return{bookId:chat.bookId,role:chat.role,presentationReceipt:chat.presentationReceipt};
    };
    let frame=0,intersecting=!paragraph;
    const observation=observeReplyVisibility({continuous:exact,measure:()=>{
      if(!intersecting||!latest.current.visible||!replyWindowInFront()||!manualReadingVisible())return;
      const source=latest.current.text;if(!source.trim())return;
      const target=currentTarget();
      if(paragraph&&target?.role!=='assistant')return;
      receipt.timing||=!!latest.current.confirmed;
      receipt.seen||=target?.presentationReceipt?.seenAt!==undefined;
      if(!exact){if(receipt.seen&&(!recordTiming||receipt.timing))return;const range=visibleReplyRange(element,scroller,source);return range?{source,ranges:[range]}:undefined;}
      const known=mergeRanges([...receipt.ranges,...(target?.presentationReceipt?.visibleRanges??[])]);
      const visibleRanges=visibleReplyRanges(element,scroller,source);
      const measured=mergeRanges(visibleRanges);
      const ranges=(paragraph?subtractRanges(measured,known).filter(range=>validReplyRange(source,range)):measured.filter(range=>!covers(known,range))).slice(0,256);
      if(ranges.length)latest.current.onObserved?.(source,ranges);
      return ranges.length?{source,ranges}:undefined;
    },record:async({source,ranges})=>{
      if(!latest.current.visible||!replyWindowInFront()||!manualReadingVisible()||client.getSnapshot().sessionId!==archiveId)return false;
      if(streamId){
        if(!await client.recordStreamVisible(streamId,ranges.map(range=>({...range,text:source.slice(range.start,range.end)}))))return false;
      }else{
        const target=currentTarget();if(!chatId||!target||target.role!=='assistant')return false;
        // Measure the arrival before storage work so first-visible timing describes
        // the rendered reply. Both writes must succeed before the range is cached.
        const first=ranges[0];
        if(recordTiming&&!receipt.timing)receipt.timing=await client.recordVisible(chatId,first.start,first.end);
        if(exact||!receipt.seen){await client.recordMessagePresentation(target.bookId,chatId,'seen',exact?ranges:undefined);receipt.seen=true;}
        if(recordTiming&&!receipt.timing)return false;
      }
      if(exact)receipt.ranges=mergeRanges([...receipt.ranges,...ranges]);
      return true;
    },schedule:callback=>setTimeout(callback,1500),cancel:handle=>clearTimeout(handle as ReturnType<typeof setTimeout>)});
    // A second frame follows the commit's paint opportunity. A hidden or
    // covered element is measured again after either visibility state changes.
    const check=()=>{if(intersecting&&!frame)frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(()=>{frame=0;observation.check();});});};
    const intersection=new IntersectionObserver(entries=>{
      if(paragraph)intersecting=entries.some(entry=>entry.target===element&&entry.isIntersecting);
      check();
    },{root:scroller,threshold:0}),resize=new ResizeObserver(check),mutation=new MutationObserver(check);
    intersection.observe(element);resize.observe(element);resize.observe(scroller);mutation.observe(element,{childList:true,subtree:true,characterData:true});
    const stopWindow=observeReplyWindow(check);
    scroller.addEventListener('scroll',check);window.addEventListener('resize',check);window.addEventListener('scroll',check,true);check();
    return()=>{observation.stop();stopWindow();cancelAnimationFrame(frame);intersection.disconnect();resize.disconnect();mutation.disconnect();scroller.removeEventListener('scroll',check);window.removeEventListener('resize',check);window.removeEventListener('scroll',check,true);};
  },[chatId,streamId,identity,archiveId,client,visible,recordTiming,paragraph,exact]);
  return <div ref={content} data-reply-text={identity}>{children??<MarkdownMessage text={text}/>}</div>;
}
