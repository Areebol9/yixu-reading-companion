import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import {mergeRanges} from '../core/books.ts';
import {validReplyRange} from '../core/chat-presentation.ts';
import type {Range,Chat} from '../core/types.ts';

const parser=unified().use(remarkParse).use(remarkGfm).freeze();
export const nextReplyBubbleMs=950;

/** Group only self-contained Markdown paragraphs. Block syntax needs one parse and one view. */
export function chatReplyLayout(text:string,display:NonNullable<Chat['chatDisplay']>):{parts:Range[];preview:boolean}{
  const blocks=parser.parse(text).children;
  const paragraphs=display==='turn'&&blocks.length>1&&blocks.every(block=>block.type==='paragraph'&&block.position?.start.offset!==undefined&&block.position?.end.offset!==undefined);
  const whole={start:0,end:text.length};
  if(!paragraphs)return{parts:[whole],preview:text.length>540||text.split(/\r\n|\r|\n/u,15).length>14};
  const parts=blocks.map((block,index)=>({start:index===0?0:block.position!.start.offset!,end:index===blocks.length-1?text.length:block.position!.end.offset!}));
  // A complete long response should remain together once opened.
  if(parts.some(part=>part.end-part.start>540)||text.length>1400)return{parts:[whole],preview:true};
  return{parts,preview:false};
}

export function lastObservedReplyPart(parts:readonly Range[],ranges:readonly Range[]):number{
  const end=Math.max(0,...ranges.map(range=>range.end));
  return parts.filter(part=>part.start<end).length;
}

export function observedReplyParts(parts:readonly Range[],ranges:readonly Range[]):Range[]{
  return parts.filter(part=>ranges.some(range=>part.start<range.end&&range.start<part.end));
}

export function retainedReplyRanges(text:string,receipts:readonly Range[],observed?:{text:string;ranges:readonly Range[]}):Range[]{
  const unchanged=observed?.ranges.filter(range=>observed.text.slice(range.start,range.end)===text.slice(range.start,range.end))??[];
  return mergeRanges([...receipts,...unchanged].filter(range=>validReplyRange(text,range)));
}
