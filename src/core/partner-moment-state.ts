import type {MomentKey,Partner,PartnerEmotion,PartnerMomentEdit,PartnerMomentSnapshot,PartnerMomentSource,PartnerMomentState,PartnerMomentValues,PartnerStatePatch,PartnerTaskMomentSource} from './types.ts';

export const partnerEmotionCategories = {
  joy:{zh:'喜悦',en:'Joy'},
  amusement:{zh:'觉得好笑',en:'Amusement'},
  excitement:{zh:'兴奋',en:'Excitement'},
  satisfaction:{zh:'满足',en:'Satisfaction'},
  relief:{zh:'释然',en:'Relief'},
  calmness:{zh:'平静',en:'Calmness'},
  interest:{zh:'感兴趣',en:'Interest'},
  confusion:{zh:'困惑',en:'Confusion'},
  surprise:{zh:'惊讶',en:'Surprise'},
  entrancement:{zh:'入迷',en:'Entrancement'},
  boredom:{zh:'无聊',en:'Boredom'},
  admiration:{zh:'钦佩',en:'Admiration'},
  adoration:{zh:'喜爱',en:'Adoration'},
  aesthetic_appreciation:{zh:'欣赏美感',en:'Aesthetic appreciation'},
  awe:{zh:'敬畏',en:'Awe'},
  romantic_feeling:{zh:'心动',en:'Romantic feeling'},
  craving:{zh:'渴望',en:'Craving'},
  sexual_desire:{zh:'性欲',en:'Sexual desire'},
  nostalgia:{zh:'怀旧',en:'Nostalgia'},
  anxiety:{zh:'担心',en:'Anxiety'},
  fear:{zh:'恐惧',en:'Fear'},
  horror:{zh:'惊骇',en:'Horror'},
  anger:{zh:'愤怒',en:'Anger'},
  disgust:{zh:'厌恶',en:'Disgust'},
  sadness:{zh:'悲伤',en:'Sadness'},
  empathic_pain:{zh:'为别人难受',en:'Empathic pain'},
  awkwardness:{zh:'尴尬',en:'Awkwardness'},
  guilt:{zh:'内疚',en:'Guilt'},
  shame:{zh:'羞耻',en:'Shame'},
} as const;
export const partnerEmotionIntensities = {
  mild:{zh:'轻微',en:'Mild'},
  clear:{zh:'明显',en:'Distinct'},
  strong:{zh:'强烈',en:'Strong'},
} as const;

const scalarKeys:readonly MomentKey[]=['feeling','attention','unfinished','valence','arousal','state_justification'];
const keys=[...scalarKeys,'emotions'] as const;
const userKeys=['valence','arousal','state_justification','emotions','feeling'];
const numeric=(key:MomentKey)=>key==='valence'||key==='arousal';
const numericValue=(key:MomentKey,value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&(key==='valence'?value>=-1&&value<=1:Number.isInteger(value)&&value>=1&&value<=5);
const carriesAcrossBooks=(key:MomentKey)=>key==='feeling'||key==='valence'||key==='arousal'||key==='state_justification';
// Storage bounds for private state only.
const maxText=8000;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const identifier=(value:unknown):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=256;
const textValue=(value:unknown):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=maxText;
const validKeys=(raw:Record<string,unknown>,allowed:readonly string[])=>Object.keys(raw).every(key=>allowed.includes(key));

function taskSource(raw:unknown):PartnerTaskMomentSource {
  if(!record(raw)||!validKeys(raw,['kind','taskId','bookId','conversationId','personaVersionId'])||
    raw.kind!==undefined&&raw.kind!=='task'||!identifier(raw.taskId)||
    Object.entries(raw).some(([key,value])=>key!=='kind'&&!identifier(value)))throw Error('partner-state-source-invalid');
  return {...raw} as PartnerTaskMomentSource;
}
function source(raw:unknown):PartnerMomentSource {
  if(!record(raw)||raw.kind!=='user')return taskSource(raw);
  if(!validKeys(raw,['kind','partnerId','personaVersionId','basis'])||!identifier(raw.partnerId)||
    raw.personaVersionId!==undefined&&!identifier(raw.personaVersionId))throw Error('partner-state-source-invalid');
  return {kind:'user',partnerId:raw.partnerId,...(raw.personaVersionId?{personaVersionId:raw.personaVersionId as string}:{}),
    ...(raw.basis===undefined?{}:{basis:taskSource(raw.basis)})};
}
export const partnerMomentTaskSource=(value:PartnerMomentSource)=>value.kind==='user'?value.basis:value;

export const partnerStateSchema = {
  type:'object',
  description:'可选的当下状态。按此刻的感受决定注意什么以及是否开口，允许几种感受同时存在。事件有变化时可以减弱、换掉或结束它。只在状态确实改变时填。feeling是自由表述；attention是仍留意的事，unfinished是还想做的事。这些文字字段直接填写字符串。valence是近来心情的愉快程度，-1最不愉快、0中性、1最愉快。arousal是精神的活跃程度，1最平缓、5最活跃。两种数值和单项感受的强弱各有自己的尺度。改变数值时，同次用feeling或state_justification简述真实缘由。省略保留已有值，标量null清除。',
  properties:{
    ...Object.fromEntries(scalarKeys.filter(key=>!numeric(key)).map(key=>[key,{type:['string','null']}])),
    valence:{type:['number','null'],minimum:-1,maximum:1},
    arousal:{type:['integer','null'],minimum:1,maximum:5},
    emotions:{
      type:'array',
      description:'此刻的感受集合。只在变化时提供整组，[]表示这些感受已过去。强度描述这一项感受，mild轻微，clear明显，strong强烈。对象、缘由可以只写已知情况或自己的感受。按字段填写 category、intensity 和需要的 object、reason。',
      items:{
        type:'object',properties:{
          category:{type:'string',enum:Object.keys(partnerEmotionCategories)},
          intensity:{type:'string',enum:Object.keys(partnerEmotionIntensities)},
          object:{type:'string',minLength:1,maxLength:maxText},
          reason:{type:'string',minLength:1,maxLength:maxText},
        },required:['category','intensity'],additionalProperties:false,
      },
    },
  },
  additionalProperties:false,
};

function parseEmotions(raw:unknown):PartnerEmotion[] {
  if(!Array.isArray(raw))throw Error('partner-state-emotions-invalid');
  const seen=new Set<string>();
  return raw.map((item:unknown)=>{
    if(!record(item)||!validKeys(item,['category','intensity','object','reason'])||
      typeof item.category!=='string'||!Object.hasOwn(partnerEmotionCategories,item.category)||
      typeof item.intensity!=='string'||!Object.hasOwn(partnerEmotionIntensities,item.intensity)||
      item.object!==undefined&&!textValue(item.object)||item.reason!==undefined&&!textValue(item.reason))throw Error('partner-state-emotion-invalid');
    const identity=JSON.stringify([item.category,item.object,item.reason]);
    if(seen.has(identity))throw Error('partner-state-emotion-duplicate');
    seen.add(identity);
    return {...item} as PartnerEmotion;
  });
}

function parseStateFields(raw:unknown,retainValidFields=false):{patch:PartnerStatePatch;issue?:string} {
  if(!record(raw)||!validKeys(raw,keys))throw Error('partner-state-shape-invalid');
  const patch:PartnerStatePatch={};
  let issue:string|undefined;
  for(const key of scalarKeys)if(Object.hasOwn(raw,key)){
    const value=raw[key];
    if(value!==null&&(numeric(key)?!numericValue(key,value):!textValue(value))){
      if(!retainValidFields)throw Error('partner-state-value-invalid');
      issue??='partner-state-value-invalid';
      continue;
    }
    Object.assign(patch,{[key]:value});
  }
  if(Object.hasOwn(raw,'emotions')){
    try{patch.emotions=parseEmotions(raw.emotions);}
    catch(error){
      if(!retainValidFields)throw error;
      issue??=(error as Error).message;
    }
  }
  if((typeof patch.valence==='number'||typeof patch.arousal==='number')&&!hasNumericReason(patch)){
    if(typeof patch.valence==='number')delete patch.valence;
    if(typeof patch.arousal==='number')delete patch.arousal;
    issue??='partner-state-justification-required';
  }
  return {patch,issue};
}

export function parsePartnerStatePatch(raw:unknown):PartnerStatePatch {
  return parseStateFields(raw).patch;
}
function hasNumericReason(patch:PartnerStatePatch):boolean {
  return [patch.feeling,patch.state_justification].some(textValue);
}

/** Optional metadata never rejects an otherwise valid answer. */
export function partnerStateFields(raw:unknown,allowed:boolean):{partnerState?:PartnerStatePatch;partnerStateIssue?:{reason:string}} {
  if(raw===undefined)return {};
  if(!allowed)return {partnerStateIssue:{reason:'partner-state-not-available'}};
  try{
    // The model sometimes copies the display wrapper. Its labels and origin
    // carry no authorship; the accepted task supplies provenance.
    const value=record(raw)?{...raw}:raw;
    if(record(value)){
      for(const key of scalarKeys){
        const field=value[key];
        if(!record(field))continue;
        if(numeric(key)&&Object.hasOwn(field,'value')&&validKeys(field,['value']))value[key]=field.value;
        if(!numeric(key)&&Object.hasOwn(field,'text')&&validKeys(field,
          key==='attention'||key==='unfinished'?['text','origin','minutesSinceChange']:['text']))value[key]=field.text;
      }
      if(Array.isArray(value.emotions))value.emotions=value.emotions.map((item:unknown)=>{
        if(!record(item))return item;
        const {label,intensityLabel,...emotion}=item;
        return emotion;
      });
    }
    const {patch,issue}=parseStateFields(value,true);
    return {...(!issue||Object.keys(patch).length?{partnerState:patch}:{}),...(issue?{partnerStateIssue:{reason:issue}}:{})};
  }catch(error){return {partnerStateIssue:{reason:(error as Error).message}};}
}

function storedMomentState(raw:unknown,tolerateInvalidValues:boolean):PartnerMomentState {
  if(!record(raw)||!validKeys(raw,['revision','lastOperationId','values'])||!Number.isSafeInteger(raw.revision)||
    Number(raw.revision)<1||!identifier(raw.lastOperationId)||!record(raw.values))throw Error('partner-moment-state-invalid');
  const values:PartnerMomentValues={};
  for(const [key,value] of Object.entries(raw.values)){
    try{
      if(!record(value)||typeof value.formedAt!=='number'||!Number.isFinite(value.formedAt)||value.formedAt<0)throw Error('partner-moment-value-invalid');
      const provenance={formedAt:value.formedAt,source:source(value.source)};
      if(key==='emotions'){
        if(!validKeys(value,['emotions','formedAt','source']))throw Error('partner-moment-value-invalid');
        values.emotions={emotions:parseEmotions(value.emotions),...provenance};
      }else{
        const scalar=key as MomentKey;
        if(!scalarKeys.includes(scalar)||!validKeys(value,['text','value','formedAt','source'])||!textValue(value.text)||
          (numeric(scalar)?!numericValue(scalar,value.value)||value.text!==String(value.value):value.value!==undefined))throw Error('partner-moment-value-invalid');
        values[scalar]={text:value.text,...(numeric(scalar)?{value:value.value as number}:{}),...provenance};
      }
    }catch(error){if(!tolerateInvalidValues)throw error;}
  }
  if(Object.keys(raw.values).length&&!Object.keys(values).length)throw Error('partner-moment-state-invalid');
  return {revision:Number(raw.revision),lastOperationId:raw.lastOperationId,values};
}
export function parsePartnerMomentState(raw:unknown):PartnerMomentState {
  return storedMomentState(raw,false);
}
export function sanitizePartnerMomentState(raw:unknown):PartnerMomentState|undefined {
  try{return storedMomentState(raw,true);}catch{return undefined;}
}
export function snapshotPartnerMoment(partner:Partner):PartnerMomentSnapshot {
  const state=sanitizePartnerMomentState(partner.momentState);
  return {partnerId:partner.id,...(partner.personaVersionId?{personaVersionId:partner.personaVersionId}:{}),baseRevision:state?.revision??0,...(state?{state}:{})};
}

/** Every task source must still pass the engine's real task permission check. */
export function partnerMomentMaterial(snapshot:PartnerMomentSnapshot,bookId:string,options:{allowSource?:(source:PartnerMomentSource)=>boolean}={}):{baseRevision:number;values:PartnerMomentValues} {
  const values:PartnerMomentValues={},state=sanitizePartnerMomentState(snapshot.state);
  for(const key of keys){
    const value=state?.values[key];
    if(!value||!options.allowSource?.(value.source))continue;
    const task=partnerMomentTaskSource(value.source);
    if(task&&task.bookId!==bookId&&(key==='emotions'||!carriesAcrossBooks(key)))continue;
    if(key==='emotions')values.emotions=structuredClone(state?.values.emotions);
    else values[key]=structuredClone(state?.values[key]);
  }
  return {baseRevision:snapshot.baseRevision,values};
}

export function applyPartnerMomentState(input:{partner:Partner;snapshot?:PartnerMomentSnapshot;patch?:unknown;operationId:string;source:PartnerMomentSource;formedAt:number;eligible:boolean;readOnly?:boolean}):{status:'applied'|'skipped'|'duplicate';state?:PartnerMomentState;reason?:string} {
  const current=sanitizePartnerMomentState(input.partner.momentState),skip=(reason:string)=>({status:'skipped' as const,reason});
  if(input.patch===undefined)return skip('partner-state-absent');
  if(input.readOnly||!input.eligible)return skip('partner-state-task-ineligible');
  if(!identifier(input.operationId))return skip('partner-state-operation-invalid');
  if(current?.lastOperationId===input.operationId)return {status:'duplicate',state:current};
  const snapshot=input.snapshot;
  if(!snapshot||snapshot.partnerId!==input.partner.id)return skip('partner-state-snapshot-missing');
  if(snapshot.personaVersionId!==input.partner.personaVersionId)return skip('partner-state-persona-changed');
  if(snapshot.baseRevision!==(current?.revision??0))return skip('partner-state-revision-changed');
  try{
    const patch=parsePartnerStatePatch(input.patch),actualSource=source(input.source);
    if(actualSource.personaVersionId!==snapshot.personaVersionId)return skip('partner-state-source-persona-mismatch');
    if(actualSource.kind==='user'&&actualSource.partnerId!==snapshot.partnerId)return skip('partner-state-source-partner-mismatch');
    if(!Number.isFinite(input.formedAt)||input.formedAt<0)return skip('partner-state-time-invalid');
    if(!Object.keys(patch).length)return skip('partner-state-unchanged');
    const values:PartnerMomentValues=structuredClone(current?.values??{});
    const provenance={formedAt:input.formedAt,source:actualSource};
    for(const key of scalarKeys)if(Object.hasOwn(patch,key)){
      const value=patch[key];
      if(value===null)delete values[key];
      else values[key]={text:String(value),...(numeric(key)?{value:value as number}:{}),...provenance};
    }
    if(patch.emotions!==undefined)values.emotions={emotions:patch.emotions,...provenance};
    if((current?.revision??0)>=Number.MAX_SAFE_INTEGER)return skip('partner-state-revision-invalid');
    return {status:'applied',state:{revision:(current?.revision??0)+1,lastOperationId:input.operationId,values}};
  }catch(error){return skip((error as Error).message);}
}

export function parsePartnerMomentEdit(raw:unknown,language:'zh-CN'|'en'|undefined):PartnerMomentEdit {
  if(!record(raw)||!validKeys(raw,['personaVersionId','patch'])||
    raw.personaVersionId!==undefined&&!identifier(raw.personaVersionId)||!record(raw.patch)||!validKeys(raw.patch,userKeys))throw Error('当前心情或感受的设置无效');
  try{
    const values=raw.patch as PartnerMomentEdit['patch'];
    const needsReason=(typeof values.valence==='number'||typeof values.arousal==='number')&&
      values.state_justification===undefined&&!hasNumericReason(values);
    const patch=parsePartnerStatePatch(needsReason?{...values,state_justification:language==='en'?'Set by the reader in companion preferences':'由用户在伙伴设置中调整'}:values);
    if(Object.keys(raw.patch).some(key=>!Object.hasOwn(patch,key)))throw Error('incomplete');
    return {...(raw.personaVersionId?{personaVersionId:raw.personaVersionId as string}:{}),patch};
  }catch{throw Error('当前心情或感受的设置无效');}
}

export function applyUserPartnerMoment(partner:Partner,patch:PartnerMomentEdit['patch'],operationId:string,formedAt:number):void {
  const snapshot=snapshotPartnerMoment(partner),previous=snapshot.state?.values.emotions;
  // Editing the intensity or category of a book-derived sensation does not
  // make the original object or reason available outside that book.
  const inherited=previous&&patch.emotions?.some(item=>previous.emotions.some(old=>
    !!item.object&&item.object===old.object||!!item.reason&&item.reason===old.reason));
  const basis=inherited&&previous?partnerMomentTaskSource(previous.source):undefined;
  const provenance:PartnerMomentSource={kind:'user',partnerId:partner.id,...(partner.personaVersionId?{personaVersionId:partner.personaVersionId}:{})};
  const outcome=applyPartnerMomentState({partner,snapshot,patch,operationId,formedAt,source:provenance,eligible:true});
  if(outcome.status==='duplicate'||outcome.reason==='partner-state-unchanged')return;
  if(outcome.status!=='applied'||!outcome.state)throw Error('当前心情或感受的设置无效');
  if(basis&&outcome.state.values.emotions)outcome.state.values.emotions.source={...provenance,basis};
  partner.momentState=outcome.state;
}
