import { t } from './i18n.ts';
import {memo} from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {Root,Element,Text} from 'hast';
import type {PluggableList} from 'unified';
import type {Range} from '../core/types.ts';
import {covers} from '../core/books.ts';
import './markdown-message.css';

// Keep rendered text tied to the original message for visibility receipts.
// Markdown formatting and link destinations are never mistaken for read text.
function sourcePositions(retained?:{offset:number;ranges:readonly Range[]}){
  return(tree:Root,file:{value:unknown})=>{
    const source=String(file.value);
    const mapped=(text:Text,start:number,end:number):Element=>({type:'element',tagName:'span',properties:{'data-reply-source-start':start,'data-reply-source-end':end},children:[text]});
    type TextFlow={shown:boolean;omitted:boolean};
    const flowStarts=new Set(['p','h1','h2','h3','h4','h5','h6','li','td','th','pre']);
    const walk=(parent:Root|Element,outerFlow?:TextFlow):boolean=>{
      let hasText=false;
      const flow=retained&&parent.type==='element'&&flowStarts.has(parent.tagName)?{shown:false,omitted:false}:outerFlow;
      const omitted=(value:string)=>{if(flow?.shown&&value.trim())flow.omitted=true;};
      const show=(node:Element):(Element|Text)[]=>{
        hasText=true;
        if(!flow)return [node];
        const separator:Text={type:'text',value:' … '};
        const nodes=flow.omitted?[separator,node]:[node];
        flow.shown=true;flow.omitted=false;
        return nodes;
      };
      parent.children=parent.children.flatMap((child):typeof parent.children=>{
        if(child.type==='element'){
          if(retained&&child.tagName==='br')return [child];
          const kept=walk(child,flow);
          hasText||=kept;
          return !retained||kept?[child]:[];
        }
        if(child.type!=='text')return retained?[]:[child];
        if(!child.value.trim())return [child];
        let start=child.position?.start.offset,end=child.position?.end.offset,text=child;
        if(start===undefined&&parent.type==='element'&&parent.tagName==='code'){
          const from=parent.position?.start.offset,to=parent.position?.end.offset;
          if(from!==undefined&&to!==undefined){
            const original=source.slice(from,to),body=child.value.replace(/\n$/,'');
            const afterFence=/^ {0,3}(?:`{3,}|~{3,})/.test(original)?original.indexOf('\n')+1:0;
            const exact=original.indexOf(child.value,afterFence),index=exact>=0?exact:original.indexOf(body,afterFence);
            if(index>=0&&body){if(exact<0)text={...child,value:body};start=from+index;end=start+text.value.length;}
          }
        }
        if(start===undefined||end===undefined){if(retained)omitted(text.value);return retained?[]:[child];}
        if(!retained)return show(mapped(text,start,end));
        // Clip already parsed text. Keeping its Markdown ancestors avoids
        // turning half a link, escape or inline code span into new prose.
        const match=source.indexOf(text.value,start),base=retained.offset;
        if(match<start||match+text.value.length>end){
          if(covers(retained.ranges,{start:base+start,end:base+end}))return show(mapped(text,start,end));
          omitted(text.value);return [];
        }
        let cursor=0;
        const shown=retained.ranges.flatMap(range=>{
          const from=Math.max(match,range.start-base),through=Math.min(match+text.value.length,range.end-base);
          if(through<=from)return [];
          const hidden=text.value.slice(cursor,from-match);
          cursor=through-match;
          omitted(hidden);
          return [...(hidden&&!hidden.trim()?([{type:'text',value:hidden}] satisfies Text[]):[]),
            ...show(mapped({...text,value:text.value.slice(from-match,cursor)},from,through))];
        });
        omitted(text.value.slice(cursor));
        return shown;
      }) as typeof parent.children;
      return hasText;
    };
    walk(tree);
  };
}
const remarkPlugins=[remarkGfm],fullSourcePlugins=[sourcePositions];
export const MarkdownMessage=memo(function MarkdownMessage({text,className='',sourceOffset=0,retainedRanges}:{text:string;className?:string;sourceOffset?:number;retainedRanges?:readonly Range[]}){
  const rehypePlugins:PluggableList=retainedRanges?[[sourcePositions,{offset:sourceOffset,ranges:retainedRanges}]]:fullSourcePlugins;
  return <div className={`markdown-message ${className}`} data-reply-source-offset={sourceOffset}><Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} skipHtml components={{
    a:({children,href})=><a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
    img:({alt})=><span>{alt||t("图片")}</span>,
  }}>{text}</Markdown></div>;
});
