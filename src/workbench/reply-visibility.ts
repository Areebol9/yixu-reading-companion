export type ReplyRange = {start:number;end:number};

/** A contiguous run of fully painted glyphs, clipped by both the chat viewport and overlays. */
export function visibleReplyRange(element:HTMLElement, scroller:HTMLElement, sourceText?:string):ReplyRange|undefined {
  return measureReplyRanges(element,scroller,sourceText,true)[0];
}

export function visibleReplyRanges(element:HTMLElement,scroller:HTMLElement,sourceText:string):ReplyRange[]{
  return measureReplyRanges(element,scroller,sourceText,false);
}

function measureReplyRanges(element:HTMLElement, scroller:HTMLElement, sourceText:string|undefined,firstOnly:boolean):ReplyRange[] {
  const doc=element.ownerDocument,win=doc.defaultView;
  if(!win||doc.visibilityState!=='visible'||!element.getClientRects().length)return [];
  const box=scroller.getBoundingClientRect();
  const top=Math.max(0,box.top+scroller.clientTop),bottom=Math.min(win.innerHeight,box.bottom-scroller.clientTop);
  const left=Math.max(0,box.left+scroller.clientLeft),right=Math.min(win.innerWidth,box.right-scroller.clientLeft);
  if(bottom<=top||right<=left)return [];
  const nodes:Node[]=[];
  if(element.firstChild?.nodeType===3&&!element.firstChild.nextSibling)nodes.push(element.firstChild);
  else {
    const walker=doc.createTreeWalker(element,4); // NodeFilter.SHOW_TEXT, also safe across browser realms.
    for(let node=walker.nextNode();node;node=walker.nextNode())nodes.push(node);
  }
  const plain=sourceText===undefined||sourceText===element.textContent,observed:ReplyRange[]=[];
  let plainOffset=0;
  for(const node of nodes){
    const text=node.textContent??'',textOffset=plainOffset;plainOffset+=text.length;
    if(!text.trim())continue;
    let sourceOffset=textOffset,transformed:ReplyRange|undefined;
    if(!plain){
      // MarkdownMessage supplies the parser's source positions. Restrict each
      // lookup to its own source span, so repeated link labels cannot match URLs.
      const source=node.parentElement?.closest<HTMLElement>('[data-reply-source-start][data-reply-source-end]');
      if(!source||!element.contains(source))continue;
      const offset=Number(source.closest<HTMLElement>('[data-reply-source-offset]')?.dataset.replySourceOffset??0);
      const start=offset+Number(source.dataset.replySourceStart),end=offset+Number(source.dataset.replySourceEnd);
      if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>sourceText!.length)continue;
      sourceOffset=sourceText!.indexOf(text,start);
      if(sourceOffset<start||sourceOffset+text.length>end)transformed={start,end};
    }
    const offsets:number[]=[];let offset=0;for(const glyph of text){offsets.push(offset);offset+=glyph.length;}offsets.push(offset);
    const range=doc.createRange(),rect=(i:number)=>{range.setStart(node,offsets[i]);range.setEnd(node,offsets[i+1]);return range.getBoundingClientRect();};
    const lowerBound=(test:(index:number)=>boolean)=>{let low=0,high=offsets.length-1;while(low<high){const middle=(low+high)>>>1;if(test(middle))high=middle;else low=middle+1;}return low;};
    const begin=lowerBound(i=>rect(i).top>=top),end=lowerBound(i=>rect(i).bottom>bottom);
    let start:number|undefined,last:number|undefined,painted=0;
    const append=()=>{if(start!==undefined&&last!==undefined)observed.push({start:sourceOffset+start,end:sourceOffset+last});start=last=undefined;};
    for(let i=begin;i<end;i++){
      if(!text.slice(offsets[i],offsets[i+1]).trim())continue;
      const bounds=rect(i),hit=bounds.width>0&&bounds.height>0&&bounds.top>=top&&bounds.bottom<=bottom&&bounds.left>=left&&bounds.right<=right
        ?doc.elementFromPoint((bounds.left+bounds.right)/2,(bounds.top+bounds.bottom)/2):null;
      const parent=node.parentElement;
      if(hit&&(parent?(hit===parent||element.contains(hit)&&hit.contains(parent)):hit===element)){start??=offsets[i];last=offsets[i+1];painted++;}
      else if(!transformed&&start!==undefined){append();if(firstOnly)return observed;}
    }
    // Entities and escapes change lengths. The whole parser span is known only
    // when all glyphs from that span were actually visible.
    if(transformed){if(painted===[...text].filter(glyph=>glyph.trim()).length)observed.push(transformed);}
    else append();
    if(firstOnly&&observed.length)return observed;
  }
  return observed;
}

/** Keep only one acknowledgement in flight. Failed writes retry from a fresh visible measurement. */
export function observeReplyVisibility<T>(options:{measure:()=>T|undefined;record:(range:T)=>boolean|Promise<boolean>;schedule:(callback:()=>void)=>unknown;cancel:(handle:unknown)=>void;continuous?:boolean}){
  let stopped=false,recorded=false,pending=false,queued=false,retry:unknown;
  const check=()=>{
    if(stopped||recorded)return;
    if(pending){queued=true;return;}
    if(retry!==undefined){options.cancel(retry);retry=undefined;}
    const range=options.measure();if(!range)return;
    pending=true;
    let accepted=false;
    void Promise.resolve().then(()=>stopped?false:options.record(range)).then(result=>{accepted=result===true;recorded=accepted&&!options.continuous;},()=>{}).finally(()=>{
      pending=false;if(stopped||recorded)return;
      if(queued&&accepted){queued=false;check();}
      else if(!accepted){queued=false;retry=options.schedule(()=>{retry=undefined;check();});}
    });
  };
  return{check,stop(){stopped=true;if(retry!==undefined)options.cancel(retry);}};
}
