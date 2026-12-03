export const MATERIAL_CONTINUATION='继续原任务；原材料、工具结果和已核验回执保持。';
type MaterialInputPart={role:string;content:string};

/** Apply the same role boundary even when an envelope is nested in other JSON. */
export function materialEnvelopeParts(value:unknown):string[]|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value)||(value as {format?:unknown}).format!=='yixu-task-input-v1')return;
  const parts=(value as {parts?:unknown}).parts;
  if(!Array.isArray(parts)||parts.some(part=>!part||typeof part!=='object'||typeof part.content!=='string'||!['user','tool','assistant','system'].includes(part.role)))return[];
  return parts.filter(part=>part.role==='user'||part.role==='tool').map(part=>part.content);
}

/** New task packets have an explicit boundary while retaining each input byte. */
export function encodeMaterialInput(parts:readonly (string|MaterialInputPart)[]):string{
  const messages=parts.map(part=>typeof part==='string'?{role:'user',content:part}:part);
  return messages.length===1&&['user','tool'].includes(messages[0].role)?messages[0].content:JSON.stringify({format:'yixu-task-input-v1',parts:messages.map(({role,content})=>({role,content}))});
}

/** Read old runtime carriers without splitting prose or JSON string bodies.
 * Legacy multi-packets must consist entirely of complete objects/arrays joined
 * by the runtime's blank-line separator. Partial/mixed prose grants nothing. */
export function decodeMaterialInput(text:string):unknown[]{
  try{return[JSON.parse(text)];}catch{}
  // The pre-envelope bootstrap appended exactly this host-owned tail. Other
  // runtime instructions are JSON packets and need no prose compatibility.
  const legacyTail='\n\n'+MATERIAL_CONTINUATION;
  if(text.endsWith(legacyTail))return decodeMaterialInput(text.slice(0,-legacyTail.length));
  const values:unknown[]=[];let position=0;
  while(position<text.length){
    while(/\s/.test(text[position]??'')&&position<text.length)position++;
    const start=position;if(text[start]!=='{'&&text[start]!=='[')return[];
    const stack:string[]=[];let quoted=false,escaped=false;
    for(;position<text.length;position++){
      const char=text[position];
      if(quoted){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')quoted=false;continue;}
      if(char==='"'){quoted=true;continue;}
      if(char==='{'||char==='[')stack.push(char);
      else if(char==='}'||char===']'){
        if(stack.pop()!==(char==='}'?'{':'['))return[];
        if(!stack.length){position++;break;}
      }
    }
    if(quoted||stack.length)return[];
    try{values.push(JSON.parse(text.slice(start,position)));}catch{return[];}
    const separatorStart=position;while(position<text.length&&/\s/.test(text[position]))position++;
    if(position<text.length&&!/\r?\n\r?\n/.test(text.slice(separatorStart,position)))return[];
  }
  return values.length>1?values:[];
}

type InputObject=Record<string,unknown>;
const object=(value:unknown):value is InputObject=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** Duplicate uses keep references to the byte-exact body actually supplied in
 * this request. Only structured host input is changed. Native replay, tool
 * outputs and arbitrary prose use their original carriers. */
export function projectCurrentMaterialInputs<T extends MaterialInputPart>(parts:readonly T[]):T[]{
  const parsed=parts.map(part=>{
    if(part.role!=='user')return;
    try{const value:unknown=JSON.parse(part.content);return object(value)?value:undefined;}catch{return;}
  });
  const changed=new Set<InputObject>(),bodies=new Map<string,Set<string>>(),originals=new Set<string>();
  const conversationParts=parsed.filter((part):part is InputObject=>!!part&&part.task==='conversation'&&typeof part.userChatId==='string'&&typeof part.userText==='string');
  for(const packet of parsed){
    if(!packet)continue;
    const reference=(row:unknown,kind:string)=>{
      if(!object(row)||typeof row.id!=='string'||typeof row.text!=='string'||row.navigationOnly===true||row.bodyFormat==='preview')return;
      // An invitation can refer to the reader's own saved paragraph comment.
      // Preserve its anchor here and let the actual, final reader turn speak.
      if(kind==='chat'&&row.role==='user'&&conversationParts.some(turn=>turn.userChatId===row.id&&turn.userText===row.text)){
        delete row.text;row.bodyRefId=row.id;changed.add(packet);return;
      }
      const version=kind==='chat'?row.role:row.version??row.bodyHash;
      if(typeof version!=='string')return;
      const key=JSON.stringify([kind,row.id,version]),seen=bodies.get(key)??new Set<string>();
      if(seen.has(row.text)){delete row.text;row.bodyRefId=row.id;changed.add(packet);}
      else{seen.add(row.text);bodies.set(key,seen);}
    };
    for(const [field,kind]of [['conversation','chat'],['newConversation','chat'],['memories','memory'],['views','view']]){
      const rows=packet[field];if(Array.isArray(rows))for(const row of rows)reference(row,kind);
    }
    reference(packet.paragraphComment,'chat');
    for(const field of ['original','previous']){
      const rows=packet[field];
      if(!Array.isArray(rows))continue;
      const unique=rows.filter(row=>{
        if(!object(row)||typeof row.text!=='string'||typeof row.start!=='number'||typeof row.end!=='number')return true;
        const key=JSON.stringify(row);
        if(originals.has(key)){changed.add(packet);return false;}
        originals.add(key);return true;
      });
      if(unique.length!==rows.length)packet[field]=unique;
    }
    if(packet.task==='scene'&&typeof packet.userText==='string'&&packet.userText&&conversationParts.length===1&&conversationParts[0].userText===packet.userText){
      packet.userMessageId=conversationParts[0].userChatId;
      delete packet.userText;
      changed.add(packet);
    }
  }
  return parts.map((part,index)=>{const packet=parsed[index];return packet&&changed.has(packet)?{...part,content:JSON.stringify(packet)}:part;});
}
