import type {Chat,Range} from './types.ts';
import {mergeRanges} from './books.ts';

export function messageAllowsVisibleRanges(chat:Pick<Chat,'chatDisplay'|'presentation'>):boolean{
  return !!chat.chatDisplay||chat.presentation==='paragraph';
}

export function validReplyRange(text:string,range:Range):boolean{
  const {start,end}=range;
  return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start&&end<=text.length&&!!text.slice(start,end).trim()&&
    !/[\uDC00-\uDFFF]/u.test(text[start]??'')&&!/[\uDC00-\uDFFF]/u.test(text[end]??'');
}

/** As shared dialogue, preserve only original text observed in a reader window. */
export function chatTextForDiscussion(chat:Pick<Chat,'text'|'chatDisplay'|'presentationReceipt'>):string{
  if(!chat.chatDisplay)return chat.text;
  const ranges=mergeRanges((chat.presentationReceipt?.visibleRanges??[]).filter(range=>validReplyRange(chat.text,range)));
  if(!ranges.length)return '';
  let text='',cursor=0;
  for(const {start,end} of ranges){
    const gap=chat.text.slice(cursor,start);
    // Preserve spacing and paragraph breaks between painted glyphs. Source
    // syntax or missing prose must never pass as something the reader saw.
    text+=gap.trim()?'\n[…]\n':gap;
    text+=chat.text.slice(start,end);
    cursor=end;
  }
  return (text+(chat.text.slice(cursor).trim()?'\n[…]':'')).trim();
}
