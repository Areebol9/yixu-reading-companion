export type MessageActionTarget={id:string;kind:'chat'|'paragraph-comment';role:'user'|'assistant';text:string;bookId:string;partnerId?:string;conversationId?:string};
/** Optional adapters are supplied by the host. No playback or external share
 * service is selected by the message UI. */
export type MessageActionPorts={copy?:(target:Readonly<MessageActionTarget>)=>Promise<void>;speak?:(target:Readonly<MessageActionTarget>)=>Promise<void>;share?:(target:Readonly<MessageActionTarget>)=>Promise<void>};
export async function copyMessageText(text:string,clipboard:Pick<Clipboard,'writeText'>|undefined=globalThis.navigator?.clipboard,ownerDocument:Document|undefined=globalThis.document):Promise<void>{
 if(clipboard)try{await clipboard.writeText(text);return;}catch{}
 if(!ownerDocument)throw Error('MESSAGE_COPY_UNAVAILABLE');
 const previous=ownerDocument.activeElement,selection=ownerDocument.getSelection(),ranges=selection?Array.from({length:selection.rangeCount},(_,index)=>selection.getRangeAt(index).cloneRange()):[];
 const field=ownerDocument.createElement('textarea');field.value=text;field.readOnly=true;field.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';field.setAttribute('aria-hidden','true');ownerDocument.body.append(field);
 try{field.select();if(!ownerDocument.execCommand('copy'))throw Error('MESSAGE_COPY_UNAVAILABLE');}
 finally{field.remove();if(previous instanceof HTMLElement)previous.focus({preventScroll:true});if(selection){selection.removeAllRanges();for(const range of ranges)selection.addRange(range);}}
}
