import type { Chapter } from '../core/types.ts';
import { covers } from '../core/books.ts';
import { readingCoverage } from '../core/reading-progress.ts';
import { originalParagraphs } from '../core/original-paragraphs.ts';

export const isVolumeHeading = (title: string) => /^第[零〇一二三四五六七八九十百千万两\d]+[卷部集](?:\s|[：:]|$)/u.test(title);

/** Layout keeps the book's original UTF-16 coordinates, including line breaks. */
export function readingParagraphs(text: string, start: number, title: string,partial?:{partialStart?:boolean;partialEnd?:boolean}) {
  const lines: { start: number; end: number; text: string; heading: boolean;fragment?:true }[] = [];
  let first = true;
  for (const paragraph of originalParagraphs(text,start)) {
    lines.push({ ...paragraph, heading: first && paragraph.text.trim() === title });
    first = false;
  }
  if(partial?.partialStart&&lines[0])lines[0].fragment=true;
  if(partial?.partialEnd&&lines.at(-1))lines.at(-1)!.fragment=true;
  return lines;
}

export const READING_WINDOW_CHARS=16000;
const READING_WINDOW_LINES=120;
export function readingWindowRequest(start:number,end:number,position:number){return{start:Math.max(start,position-READING_WINDOW_CHARS-2),end:Math.min(end,position+READING_WINDOW_CHARS+2)};}

/** Views use original paragraph boundaries. An exceptionally long original
 * paragraph is displayed in bounded fragments, never turned into new anchors. */
export function boundedReadingWindow(text:string,offset:number,position:number,chapterStart:number,chapterEnd:number,through?:number){
  if(through===undefined&&offset===chapterStart&&offset+text.length===chapterEnd&&text.length<=READING_WINDOW_CHARS&&originalParagraphs(text).length<=READING_WINDOW_LINES)return{start:chapterStart,end:chapterEnd,text,partialStart:false,partialEnd:false};
  let target=Math.max(0,Math.min(text.length-1,position-offset));
  if(target>0&&/[\uDC00-\uDFFF]/u.test(text[target]))target--;
  const before=text.slice(0,target),lastBreak=Math.max(before.lastIndexOf('\n'),before.lastIndexOf('\r'));
  let start=lastBreak>=0?lastBreak+1:offset===chapterStart?0:target;
  if(text[start]==='\n'&&text[start-1]==='\r')start++;
  let end=Math.min(text.length,start+READING_WINDOW_CHARS),lastEnd=0,lines=0;
  for(const match of text.slice(start,end).matchAll(/\r\n|\n|\r/gu)){lastEnd=start+match.index!+match[0].length;if(++lines>=READING_WINDOW_LINES){end=lastEnd;break;}}
  if(lines<READING_WINDOW_LINES&&offset+end<chapterEnd&&lastEnd>target)end=lastEnd;
  if(end>0&&/[\uDC00-\uDFFF]/u.test(text[end]??''))end--;
  if(text[end-1]==='\r'&&text[end]==='\n')end--;
  // If a single line exceeds the entire view, include the requested position
  // without reading farther merely to find that line's remote boundary.
  if(end<=target){start=target;end=Math.min(text.length,start+READING_WINDOW_CHARS);if(/[\uDC00-\uDFFF]/u.test(text[end]??''))end--;}
  if(through!==undefined){
    end=Math.min(text.length,through-offset);start=Math.max(0,end-READING_WINDOW_CHARS);
    const breaks=[...text.slice(start,end).matchAll(/\r\n|\n|\r/gu)];
    if(breaks.length>=READING_WINDOW_LINES){const cut=breaks[breaks.length-READING_WINDOW_LINES];start+=cut.index!+cut[0].length;}
    else if(start>0&&breaks.length){const cut=breaks[0],boundary=start+cut.index!+cut[0].length;if(boundary<end)start=boundary;}
    if(start>0&&/[\uDC00-\uDFFF]/u.test(text[start]??''))start--;
  }
  const partialStart=offset+start>chapterStart&&!/[\r\n]/u.test(text[start]??'')&&!/[\r\n]/u.test(text[start-1]??''),partialEnd=offset+end<chapterEnd&&!/[\r\n]/u.test(text[end]??'')&&!/[\r\n]/u.test(text[end-1]??'');
  return{start:offset+start,end:offset+end,text:text.slice(start,end),partialStart,partialEnd};
}

/** The rendered chapter title and whitespace are layout, not unread body text. */
export function chapterBodyCoverage(text: string, start: number, title: string, book: Parameters<typeof readingCoverage>[0]) {
  const body = readingParagraphs(text, start, title).filter(paragraph => !paragraph.heading).flatMap(paragraph =>
    [...paragraph.text.matchAll(/\S+/gu)].map(match => ({ start: paragraph.start + match.index!, end: paragraph.start + match.index! + match[0].length })));
  const counts = body.reduce((total, range) => {
    const next = readingCoverage(book, range);
    return { allowedChars: total.allowedChars + next.allowedChars, preparedChars: total.preparedChars + next.preparedChars, missingChars: total.missingChars + next.missingChars };
  }, { allowedChars: 0, preparedChars: 0, missingChars: 0 });
  const known = book.known.map(item => ({ ...item }));
  return { authorized: body.length > 0 && body.every(range => covers(known, range)), coverage: { ...counts, status: (!counts.allowedChars ? 'none' : counts.missingChars ? 'partial' : 'complete') as 'none' | 'partial' | 'complete' } };
}

export function chapterReadingRange(chapters: readonly Chapter[], boundary: number, position: number, original: string|number, pureVolumeHeadings:ReadonlySet<number>=new Set()) {
  const length = typeof original==='string'?original.length:original;
  let target = Math.max(boundary, Math.min(position, Math.max(boundary, length - 1)));
  const readable = chapters.filter(item => item.end > boundary && !(['part','volume'].includes(item.kind??'')&&item.contentStart!==undefined&&item.contentEnd!==undefined&&item.contentStart>=item.contentEnd) && !pureVolumeHeadings.has(item.index) && !(typeof original==='string'&&isVolumeHeading(item.title)&&original.slice(item.start,item.end).trim()===item.title));
  const chapter = readable.find(item => item.start <= target && item.end > target) ?? readable.find(item => item.start >= target) ?? readable.at(-1);
  if (!chapter) return;
  target = Math.max(Math.max(boundary, chapter.start), Math.min(target, chapter.end - 1));
  const index = readable.findIndex(item => item.index === chapter.index);
  return {
    chapter, start: Math.max(boundary, chapter.start), end: Math.min(length, chapter.end), position: target,
    firstReadingSection: index === 0,
    previousChapterStart: readable[index - 1] ? Math.max(boundary, readable[index - 1].start) : undefined,
    nextChapterStart: readable[index + 1]?.start,
  };
}
