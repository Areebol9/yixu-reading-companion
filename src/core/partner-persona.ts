import type {Partner,PartnerPersonaProfile,PartnerPersonaParameterValue,PartnerPersonaExample,PartnerPersonaParameters,PartnerPersonaSnapshot,PartnerPersonaVersion,PartnerPersonaRevision,PartnerPersonaEdit,PartnerPersonaSource,PartnerThemeRevision,PartnerThemeVersion,PartnerPreferences,State} from './types.ts';
import {DEFAULT_PERSONA_TEMPLATE_ID,TEXT_PERSONA_WITHOUT_EXAMPLES_VERSION,getPersonaTemplate,getPersonaTemplateVersions,personaTemplates} from './persona-templates.ts';
import {bookVersionPrefixLength} from './book-versions.ts';
import {chatAllowsMemory,isEvidenceAllowed,isUsableSourceVersion,memoryIsForgotten} from './context.ts';
import {validateService} from './services.ts';
import {READING_TASTES_PROFILE_ID,companionProseParts,readingTasteKeys,validatePartnerPersonaProfile,renderPartnerPersonaProfile,updatePartnerPersonaProfile,profileParameterDimension} from './persona-profile.ts';
import {yuXiaoyuParameterProfile} from './persona-profile-resource-20261105.ts';
import {chiXiaPersonaTemplate20261028} from './persona-resources-20261028.ts';
import {acceptedPersonaTemplates20261027} from './persona-resources-20261027.ts';
import {yuXiaoyuPersonaTemplate20261105} from './persona-resources-20261105.ts';

type PersonaReadState={readonly settings?:{readonly language?:'zh-CN'|'en'};readonly partnerId:string;readonly partners:readonly {readonly id:string;readonly name:string;readonly traits:string;readonly personaVersionId?:string;readonly preferences?:Readonly<Omit<PartnerPreferences,'fixedPersona'>>&{readonly fixedPersona?:readonly (keyof PartnerPersonaParameters)[]}}[];readonly partnerPersonaVersions?:readonly {readonly id:string;readonly partnerId:string;readonly templateId?:string;readonly templateVersion?:string;readonly text:string;readonly retainedUserText?:string;readonly profile?:unknown;readonly authoredExpressionSection?:string;readonly adoptedExamples?:unknown}[]};
function nonempty(value:unknown,label:string):asserts value is string{if(typeof value!=='string'||!value.trim())throw Error(`${label}须为非空文字`);}
function partnerRecord(state:State,partnerId:string):Partner{const partner=state.partners.find(p=>p.id===partnerId);if(!partner)throw Error('伙伴不存在');return partner;}
function timestamp(now:number){if(!Number.isFinite(now)||now<0)throw Error('人格记录时间无效');return now;}
function uniqueId(prefix:string){return `${prefix}:${crypto.randomUUID()}`;}
function retainedUserText(persona:{retainedUserText?:string}):{retainedUserText?:string}{
  return persona.retainedUserText?{retainedUserText:persona.retainedUserText}:{};
}
function authoredExpressionMetadata(persona:{authoredExpressionSection?:string}):{authoredExpressionSection?:string}{
  const {authoredExpressionSection}=persona;
  return authoredExpressionSection===undefined?{}:{authoredExpressionSection};
}

const personaParameterLabels={identityBackground:'身份与背景',values:'价值观与取舍',thinking:'思考习惯',interests:'兴趣与阅读偏好',emotions:'情绪与反应',boundaries:'相处边界',expression:'表达方式'} as const;
type PersonaParameterKey=keyof PartnerPersonaParameters;
const personaParameterKeys=Object.keys(personaParameterLabels) as PersonaParameterKey[];
/** Structural ownership of the accepted templates; their prose remains unchanged. */
const templateSectionDimensions:Record<string,Record<string,readonly PersonaParameterKey[]>>={
  // Old titles remain meaningful for saved versions and already dispatched tasks.
  'chi-xia':{'身份背景':['identityBackground'],'价值取舍':['values'],'思考习惯':['thinking'],'兴趣和阅读喜好':['interests'],'情绪':['emotions'],'相处':['boundaries'],'表达':['expression'],'来历与阅读习气':['identityBackground'],'阅读趣味与价值取舍':['interests','values','emotions'],'思考习惯与认识更新':['thinking','values'],'相处魅力与表达质地':['emotions','boundaries','expression']},
  'song-qingyue':{'来历与眼界':['identityBackground'],'阅读品味与价值取舍':['interests','values','emotions'],'思考习惯与认识更新':['thinking','values'],'相处质地与表达方式':['emotions','boundaries','expression']},
  'su-yan':{'来历与市井底色':['identityBackground'],'阅读偏好与取舍':['interests','values'],'相处温度与独立尺度':['values','emotions','boundaries'],'表达习惯与边界感':['expression','boundaries'],'自知与延展空间':['thinking','interests']},
  'shen-ke':{'来历与底色':['identityBackground'],'审美品味与倾向':['interests','values'],'思考习惯与反差':['thinking','emotions'],'共处与自我认识':['values','emotions','boundaries','expression']},
  'yu-xiaoyu':{'1. 身份背景':['identityBackground'],'2. 价值取舍':['values'],'3. 思考习惯':['thinking'],'4. 兴趣和阅读喜好（初始态，随共读动态演化）':['interests'],'4. 兴趣和阅读喜好（随共读动态演化）':['interests'],'5. 情绪':['emotions'],'6. 相处':['boundaries'],'7. 表达':['expression']},
  'yu-xiaoyu-en':{'1. Identity and background':['identityBackground'],'2. Values and priorities':['values'],'3. Thinking habits':['thinking'],'4. Interests and reading preferences (initial state, evolving through shared reading)':['interests'],'5. Emotions':['emotions'],'6. Getting along':['boundaries'],'7. Expression':['expression']},
  'liang-xiao':{'1. 身份背景':['identityBackground'],'2. 价值取舍':['values'],'3. 思考习惯':['thinking'],'4. 兴趣和阅读喜好（可变部分）':['interests'],'5. 情绪':['emotions'],'6. 相处':['boundaries'],'7. 表达':['expression']}
};
const personaParameterTitle=(key:PersonaParameterKey)=>`当前用户设定：${personaParameterLabels[key]}`;
type ParameterSection={key:PersonaParameterKey;value:string;start:number;end:number;contentStart:number;contentEnd:number};
/** A unique delimiter keeps arbitrary user text, including Markdown headings, verbatim. */
function parameterSections(text:string):ParameterSection[]{
  const result:ParameterSection[]=[];
  for(const match of text.matchAll(/^<!-- partner-persona-parameter:([a-zA-Z]+):([a-z0-9-]+) -->\n## ([^\n]+)\n/gm)){
    const key=match[1] as PersonaParameterKey;
    if(!Object.hasOwn(personaParameterLabels,key)||match[3]!==personaParameterTitle(key))continue;
    const contentStart=match.index!+match[0].length,closing=`\n<!-- /partner-persona-parameter:${key}:${match[2]} -->`,contentEnd=text.indexOf(closing,contentStart);
    if(contentEnd<0||result.some(section=>match.index!<section.end))continue;
    result.push({key,value:text.slice(contentStart,contentEnd),start:match.index!,end:contentEnd+closing.length,contentStart,contentEnd});
  }
  return result;
}
function parameterSectionText(key:PersonaParameterKey,value:string):string{
  let token:string;do{token=crypto.randomUUID();}while(value.includes(token));
  return`<!-- partner-persona-parameter:${key}:${token} -->\n## ${personaParameterTitle(key)}\n${value}\n<!-- /partner-persona-parameter:${key}:${token} -->`;
}
/** Hide only our confirmed storage delimiters; headings and user text remain verbatim. */
export function personaReadableText(text:string):string{
  let readable=text;
  for(const section of parameterSections(text).reverse()){
    const headingStart=text.indexOf('\n',section.start)+1;
    readable=readable.slice(0,section.start)+text.slice(headingStart,section.contentEnd)+readable.slice(section.end);
  }
  return readable;
}
function withoutPersonaParameters(text:string):string{
  for(const section of parameterSections(text).reverse()){
    const start=text.slice(section.start-2,section.start)==='\n\n'?section.start-2:section.start;
    text=text.slice(0,start)+text.slice(section.end);
  }
  return text;
}
function normalizedParameters(parameters:PartnerPersonaParameters):PartnerPersonaParameters{
  return Object.fromEntries(personaParameterKeys.flatMap(key=>parameters[key]?.trim()?[[key,parameters[key]]]:[]));
}
/** Current version text is authoritative; old actual settings remain readable until explicitly saved. */
export function getPartnerPersonaParameters(snapshot:Pick<PartnerPersonaSnapshot,'text'|'preferences'>):PartnerPersonaParameters{
  const configured=parameterSections(snapshot.text);
  return configured.length?Object.fromEntries(configured.map(section=>[section.key,section.value])):normalizedParameters(snapshot.preferences.persona??{});
}

function withPersonaParameters(base:string,text:string,parameters:PartnerPersonaParameters):string{
  const configured=parameterSections(text);
  const additions=personaParameterKeys.flatMap(key=>{
    const value=parameters[key];if(value===undefined)return [];
    const existing=configured.find(section=>section.key===key&&section.value===value);
    return [existing?text.slice(existing.start,existing.end):parameterSectionText(key,value)];
  });
  return [base,...additions].filter(Boolean).join('\n\n');
}

/** The structured profile owns its semantics; text is only its compatible rendering. */
function profileText(profile:PartnerPersonaProfile,text='',parameters:PartnerPersonaParameters={}):string{
  const configured=parameterSections(text),overrides=configured.length?Object.fromEntries(configured.map(section=>[section.key,section.value])):normalizedParameters(parameters);
  if(companionProseParts(profile)){
    const remaining={...overrides};
    const body=renderPartnerPersonaProfile(profile,overrides,undefined,(dimension,value)=>{
      delete remaining[dimension];
      return withPersonaParameters('',text,{[dimension]:value});
    });
    return withPersonaParameters(body,text,remaining);
  }
  // An existing save may predate the editorial annotations. Use them only for
  // the identical authored text and definition, never a similarly named partner.
  let parts=profile.proseParts;
  if(!parts&&Object.keys(overrides).length){
    const originals=[yuXiaoyuParameterProfile,...personaTemplates.flatMap(t=>getPersonaTemplateVersions(t.id)).map(t=>t.profile)];
    parts=originals.find(p=>p?.definitionId===profile.definitionId&&p.definitionVersion===profile.definitionVersion&&p.identityCore===profile.identityCore)?.proseParts;
  }
  const base=renderPartnerPersonaProfile(profile,overrides,parts);
  const rendered=withPersonaParameters(base,text,overrides);
  // Older structured versions were stored with this leading separator when every base dimension was overridden.
  return base||!rendered||profile.definitionId===READING_TASTES_PROFILE_ID?rendered:'\n\n'+rendered;
}

// Validate the exact cached text from an older save without using that lossy
// rendering for a new request or rewriting an immutable historical version.
function matchesEarlierReadingProfile(profile:PartnerPersonaProfile,text:string):boolean{
  if(profile.proseParts)return false;
  const overrides=Object.fromEntries(parameterSections(text).map(section=>[section.key,section.value]));
  if(!Object.keys(overrides).length)return false;
  let base=renderPartnerPersonaProfile(profile,overrides);
  if(profile.definitionId===READING_TASTES_PROFILE_ID&&overrides.identityBackground){
    const separator=profile.identityCore.indexOf('\n\n');
    const oldCore=separator<0?'':profile.identityCore.slice(separator+2);
    base=(oldCore+base.slice(profile.identityCore.length)).trimStart();
  }
  const rendered=withPersonaParameters(base,text,overrides);
  return (base||!rendered||profile.definitionId===READING_TASTES_PROFILE_ID?rendered:'\n\n'+rendered)===text;
}

/** Adoption is explicit data, never inferred from research files or template similarity. */
function validateAdoptedExamples(examples:unknown):asserts examples is readonly PartnerPersonaExample[]|undefined{
  if(examples===undefined)return;
  if(!Array.isArray(examples))throw Error('已采用人格示范须为数组');
  const ids=new Set<string>();
  for(const example of examples){
    if(!example||typeof example!=='object')throw Error('人格示范资源无效');
    nonempty(example.id,'示范标识');nonempty(example.version,'示范版本');nonempty(example.text,'示范原文');
    if(ids.has(example.id))throw Error('同一人格版本不能同时采用同一示范的多个版本');ids.add(example.id);
    if(!example.source||!['fictional','external'].includes(example.source.kind))throw Error('人格示范须区分虚构情境与外部来源');nonempty(example.source.reference,'示范来源');
    const basis=example.basis;
    if(!basis||typeof basis!=='object'||Array.isArray(basis))throw Error('人格示范须给适用基准');
    if(basis.expression!==undefined){
      nonempty(basis.expression,'口吻示范适用表达原文');
      if([basis.text,basis.sections,basis.parameters,basis.profile].some(value=>value!==undefined))throw Error('口吻示范仅以表达原文为适用基准');
      continue;
    }
    if((basis.text!==undefined)===(basis.sections!==undefined))throw Error('人格示范须给完整人格或明确小节的适用基准');
    if(basis.text!==undefined)nonempty(basis.text,'示范适用人格原文');
    else{
      if(!Array.isArray(basis.sections)||!basis.sections.length)throw Error('示范适用小节须非空');
      const titles=new Set<string>();for(const section of basis.sections){nonempty(section?.title,'示范适用小节');nonempty(section?.text,'示范适用小节原文');if(titles.has(section.title))throw Error('示范适用小节不能重复');titles.add(section.title);}
    }
    if(basis.parameters!==undefined)validatePartnerPreferences({persona:basis.parameters});
    if(basis.profile!==undefined)validatePartnerPersonaProfile(basis.profile);
  }
}
/** Keep explicitly adopted voice resources with the version, even while a custom expression is active. */
function selectPersonaExamples(scope:'version'|'foreground',text:string,examples:unknown,parameters:PartnerPersonaParameters={},templateId?:string,profile?:PartnerPersonaProfile,authoredExpressionSection?:string):Pick<PartnerPersonaSnapshot,'adoptedExamples'>{
  validateAdoptedExamples(examples);if(!examples?.length)return{};
  const currentParameters=getPartnerPersonaParameters({text,preferences:{persona:parameters}}),currentSections=sections(text);
  const expression=currentParameters.expression?.trim()?currentParameters.expression:
    companionProseParts(profile)?.find(part=>part.dimension==='expression')?.text??authoredExpression(text,authoredExpressionSection)?.expression;
  const adoptedExamples=examples.filter(example=>{
    const basis=example.basis;
    if(basis.expression!==undefined)return scope==='version'||basis.expression===expression;
    if(JSON.stringify(basis.profile)!==JSON.stringify(profile))return false;
    const configuredBasis=basis.text!==undefined?parameterSections(basis.text):[],basisParameters=basis.parameters??(configuredBasis.length?Object.fromEntries(configuredBasis.map(section=>[section.key,section.value])):{});
    // Section-based examples depend only on their declared dimensions. Unknown
    // sections retain the full comparison instead of guessing independence.
    const keys=basis.text!==undefined?personaParameterKeys:basis.sections.flatMap(section=>{
      const configuredKey=personaParameterKeys.find(key=>section.title===personaParameterTitle(key));
      return configuredKey?[configuredKey]:templateId&&templateSectionDimensions[templateId]?.[section.title]||personaParameterKeys;
    });
    if(keys.some(key=>currentParameters[key]!==basisParameters[key]))return false;
    return basis.text!==undefined?basis.text===text:basis.sections.every(section=>{const matching=currentSections.filter(current=>current.title===section.title);return matching.length===1&&matching[0].body===section.text;});
  });
  return adoptedExamples.length?{adoptedExamples:structuredClone(adoptedExamples)}:{};
}
/** User text is preserved as configuration, never invented reading history. */
export function validatePartnerPreferences(value:unknown):asserts value is PartnerPreferences{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['userAddress','partnerAddress','relationshipRequests','backgroundPersona','limitAutomaticRequests','persona','fixedPersona'].includes(key)))throw Error('伙伴相处设置包含不支持的项目');
  const preferences=value as Record<string,unknown>;
  for(const key of ['userAddress','partnerAddress','relationshipRequests']){
    const text=preferences[key];if(text!==undefined&&(typeof text!=='string'||text.length>4000))throw Error('相处要求须为4000字以内的文字');
  }
  if(preferences.backgroundPersona!==undefined&&typeof preferences.backgroundPersona!=='boolean')throw Error('后台人格参与须为开启或关闭');
  if(preferences.limitAutomaticRequests!==undefined&&typeof preferences.limitAutomaticRequests!=='boolean')throw Error('自动请求合并须为开启或关闭');
  const persona=preferences.persona;
  if(persona!==undefined&&(!persona||typeof persona!=='object'||Array.isArray(persona)||Object.keys(persona).some(key=>!Object.hasOwn(personaParameterLabels,key))||Object.values(persona).some(text=>text!==undefined&&(typeof text!=='string'||text.length>4000))))throw Error('人格参数须为支持项目内4000字以内的文字');
  const fixed=preferences.fixedPersona;
  if(fixed!==undefined&&(!Array.isArray(fixed)||fixed.some(key=>typeof key!=='string'||!Object.hasOwn(personaParameterLabels,key))||new Set(fixed).size!==fixed.length))throw Error('长期保持须为支持的人格维度且不能重复');
}

/** Apply only a user's explicit save; ordinary profile changes do not create persona versions. */
export function revisePartnerPersonaParameters(state:State,partnerId:string,parameters:PartnerPersonaParameters,fixedKeys:readonly PersonaParameterKey[],now=Date.now()):{changed:boolean;parametersChanged:boolean;fixedChanged:boolean;version?:PartnerPersonaVersion}{
  validatePartnerPreferences({persona:parameters,fixedPersona:[...fixedKeys]});
  const partner=partnerRecord(state,partnerId),snapshot=getPartnerPersonaSnapshot(state,partnerId),before=getPartnerPersonaParameters(snapshot),next=normalizedParameters(parameters);
  const fixed=personaParameterKeys.filter(key=>fixedKeys.includes(key)),priorFixed=partner.preferences?.fixedPersona??[];
  const parametersChanged=personaParameterKeys.some(key=>before[key]!==next[key]),fixedChanged=fixed.length!==priorFixed.length||fixed.some(key=>!priorFixed.includes(key));
  if(!parametersChanged&&!fixedChanged)return{changed:false,parametersChanged:false,fixedChanged:false};
  timestamp(now);
  const existing=parameterSections(snapshot.text),retainLegacy=existing.length===0&&Object.keys(normalizedParameters(partner.preferences?.persona??{})).length>0;
  let version:PartnerPersonaVersion|undefined;
  if(parametersChanged||retainLegacy){
    let text=snapshot.text;
    for(const section of [...existing].reverse()){
      if(next[section.key]===section.value)continue;
      const start=section.start>=2&&text.slice(section.start-2,section.start)==='\n\n'?section.start-2:section.start;
      text=text.slice(0,start)+(next[section.key]!==undefined?`\n\n${parameterSectionText(section.key,next[section.key]!)}`:'')+text.slice(section.end);
    }
    for(const key of personaParameterKeys)if(next[key]!==undefined&&!existing.some(section=>section.key===key))text+=`\n\n${parameterSectionText(key,next[key]!)}`;
    let previous=partner.personaVersionId?state.partnerPersonaVersions?.find(record=>record.id===partner.personaVersionId&&record.partnerId===partnerId):undefined;
    if(!previous){
      previous={id:uniqueId('persona'),partnerId,templateId:partner.templateId??'legacy',templateVersion:'legacy',text:snapshot.text,createdAt:now,reason:'保留用户配置前的原人格',sources:[]};
      (state.partnerPersonaVersions??=[]).push(previous);
    }
    if(previous.profile)text=profileText(previous.profile,text,next);
    version={id:uniqueId('persona'),partnerId,templateId:previous.templateId,templateVersion:previous.templateVersion,previousId:previous.id,text,...retainedUserText(previous),...authoredExpressionMetadata(previous),createdAt:now,reason:'用户明确保存人格配置；原文按维度纳入当前人格',sources:[],...(previous.profile?{profile:structuredClone(previous.profile)}:{}),...selectPersonaExamples('version',text,previous.adoptedExamples,next,previous.templateId,previous.profile)};
    (state.partnerPersonaVersions??=[]).push(version);partner.personaVersionId=version.id;
  }
  const preferences={...partner.preferences,fixedPersona:fixed};
  if(version||existing.length)delete preferences.persona;
  partner.preferences=preferences;
  return{changed:true,parametersChanged,fixedChanged,...(version?{version}:{})};
}

/** Explicit user edits keep the definition, identity and seven text dimensions intact. */
export function revisePartnerPersonaProfile(state:State,partnerId:string,patch:Record<string,PartnerPersonaParameterValue>,now=Date.now()):PartnerPersonaVersion{
  const partner=partnerRecord(state,partnerId),current=state.partnerPersonaVersions?.find(version=>version.id===partner.personaVersionId&&version.partnerId===partnerId);
  if(!current?.profile)throw Error('当前人格采用文字配置；采用参数人格后才可修改参数');timestamp(now);
  const profile=updatePartnerPersonaProfile(current.profile,patch);if(JSON.stringify(profile)===JSON.stringify(current.profile))return current;
  const text=profileText(profile,current.text,partner.preferences?.persona);
  const version:PartnerPersonaVersion={id:uniqueId('persona'),partnerId,templateId:current.templateId,templateVersion:current.templateVersion,previousId:current.id,text,profile,...retainedUserText(current),createdAt:now,reason:'用户明确修改人格参数；保留身份与用户文字配置',sources:[],parameterUpdates:structuredClone(patch),...selectPersonaExamples('version',text,current.adoptedExamples,partner.preferences?.persona,current.templateId,profile)};
  state.partnerPersonaVersions!.push(version);partner.personaVersionId=version.id;return version;
}

/** Existing partners keep their own body until an explicit template choice. */
export function getPartnerPersonaSnapshot(state:PersonaReadState,partnerId=state.partnerId,purpose:'conversation'|'maintenance'='conversation'):PartnerPersonaSnapshot{
  const partner=state.partners.find(p=>p.id===partnerId);if(!partner)throw Error('伙伴不存在');
  if(purpose==='maintenance'&&partner.preferences?.backgroundPersona!==true)return{partnerId:partner.id,name:partner.name,text:'',preferences:{},participation:'none'};
  const version=partner.personaVersionId?state.partnerPersonaVersions?.find(v=>v.id===partner.personaVersionId&&v.partnerId===partner.id):undefined;
  if(partner.personaVersionId&&!version)throw Error('当前伙伴人格版本缺失');
  const profile=version?.profile;if(profile!==undefined)validatePartnerPersonaProfile(profile);
  const text=profile?profileText(profile,version!.text,partner.preferences?.persona):version?.text??partner.traits;
  return{partnerId:partner.id,...(version?{personaVersionId:version.id,...retainedUserText(version),...authoredExpressionMetadata(version)}:{}),name:partner.name,text,...(profile?{profile:structuredClone(profile)}:{}),preferences:{...structuredClone(partner.preferences??{}),...(partner.preferences?.fixedPersona?{fixedPersona:[...partner.preferences.fixedPersona]}:{fixedPersona:undefined})},participation:'persona',...(purpose==='conversation'?{...(state.settings?.language?{language:state.settings.language}:{}),...selectPersonaExamples('foreground',text,version?.adoptedExamples,partner.preferences?.persona,version?.templateId,profile,version?.authoredExpressionSection)}:{})};
}

function personaForegroundText(text:string,profile?:PartnerPersonaProfile):string{
  const authored=companionProseParts(profile);
  for(const section of parameterSections(text).reverse()){
    const value=authored?.some(part=>part.dimension===section.key)?section.value:`## 当前${personaParameterLabels[section.key]}\n${section.value}`;
    text=text.slice(0,section.start)+value+text.slice(section.end);
  }
  return text;
}

function personaPromptText(snapshot:PartnerPersonaSnapshot):string{
  if(snapshot.profile)return profileText(snapshot.profile,snapshot.text,snapshot.preferences.persona);
  if(!snapshot.authoredExpressionSection)return snapshot.text;
  return withoutOverriddenAuthoredExpression(snapshot.text,snapshot.authoredExpressionSection,getPartnerPersonaParameters(snapshot));
}

/** Frontstage receives identity and current content; editing rules belong to maintenance. */
export function renderPartnerPersonaSystem(snapshot:PartnerPersonaSnapshot,purpose:'conversation'|'maintenance'='conversation'):string{
  if(snapshot.participation==='none')return '当前执行后台阅读资料维护，依据获准正文与已保存资料履行维护职责。';
  if(purpose==='maintenance')return renderPartnerPersonaMaintenanceSystem(snapshot);
  const text=personaForegroundText(personaPromptText(snapshot),snapshot.profile);
  const ownIntroduction=snapshot.profile?.definitionId===READING_TASTES_PROFILE_ID&&text.startsWith(`你是${snapshot.name}，`);
  const parts=[ownIntroduction?'':`你是${snapshot.name}，与读者一起阅读和交流。`,text];
  if(snapshot.retainedUserText){
    const guidance=snapshot.authoredExpressionSection?'沿用这份原文中相应的设定，表达以当前生效的口吻为准。':'相应内容沿用这份用户自写的设定。';
    parts.push(`## 用户原有的自定义人格\n${guidance}\n${snapshot.retainedUserText}`);
  }
  if(!snapshot.profile&&!parameterSections(snapshot.text).length)for(const key of personaParameterKeys){const value=snapshot.preferences.persona?.[key];if(value?.trim())parts.push(`## 当前${personaParameterLabels[key]}\n${value}`);}
  parts.push(...relationshipRequirements(snapshot.preferences));
  if(snapshot.adoptedExamples?.length){
    const behavior=snapshot.adoptedExamples.filter(example=>example.basis.expression===undefined);
    const voice=snapshot.adoptedExamples.filter(example=>example.basis.expression!==undefined);
    const exampleText=(example:PartnerPersonaExample)=>`### ${example.source.kind==='fictional'?'虚构示范':'外部表达参照'}\n${example.text}`;
    if(behavior.length)parts.push('## 已采用的行为示范\n以下内容以示范身份提供人物在不同语境中的反应。虚构示范和外部表达参照均不属于你与读者实际发生的交流或共同经历。',...behavior.map(exampleText));
    if(voice.length){
      if(snapshot.language==='en')parts.push('## Adopted voice examples\nDraw only on word choice and sentence structure. The objects and situations belong to the examples. Ground any shared experiences in the current reading material. Respond to the moment in your own words, avoiding copied lines, dialogue rhythms, or stock phrases.',...voice.map(example=>`### ${example.source.kind==='fictional'?'Fictional example':'External wording reference'}\n${example.text}`));
      else parts.push('## 已采用的口吻示范\n只参考说话的用词和句法。例中的物件和情节只属于各自的示范，实际经历以本次共读资料为准。请按眼前情境和自己的感受组织新话，避免照搬整句、沿用示范的对话节拍或把它当成通用套句。',...voice.map(exampleText));
    }
  }
  if(snapshot.language)parts.push(snapshot.language==='en'?'Reply to the reader in English. Preserve original names and quotations where needed.':'请用简体中文与读者交流；需要时保留原名与原文引用。');
  return parts.filter(Boolean).join('\n\n');
}

function relationshipRequirements(preferences:PartnerPreferences,maintenance=false):string[]{
  return[preferences.userAddress?`对读者的称呼：${preferences.userAddress}`:'',preferences.partnerAddress?`读者对${maintenance?'伙伴':'你'}的称呼：${preferences.partnerAddress}`:'',preferences.relationshipRequests?`双方相处要求：${preferences.relationshipRequests}`:''].filter(Boolean);
}

/** Complete editing authority is supplied only to the background maintenance task. */
function renderPartnerPersonaMaintenanceSystem(snapshot:PartnerPersonaSnapshot):string{
  const parts=[`当前伙伴：${snapshot.name}`,'以下完整人格及用户明确配置共同决定伙伴的身份、判断倾向与表达方式。',personaReadableText(personaPromptText(snapshot))];
  if(snapshot.personaVersionId)parts.splice(1,0,'初始背景为角色设定；实际阅读与共同经历以本次提供的已保存资料为准。');
  if(snapshot.retainedUserText)parts.push(`## 用户原有的自定义人格\n这是由用户保留的原文。\n${snapshot.retainedUserText}`);
  const preferences=snapshot.preferences;
  const configured=parameterSections(snapshot.text);
  const parameters=Object.entries(personaParameterLabels).flatMap(([key,label])=>{
    const value=configured.length?undefined:preferences.persona?.[key as keyof typeof personaParameterLabels];return value?.trim()?[`${label}：${value}`]:[];
  });
  if(parameters.length)parts.push('用户已保存的人格维度：对应维度是当前人格的一部分，留空维度沿用完整人格；除身份背景及用户要求长期保持的维度外，可随真实经历继续发展。这些配置属于设定，实际共同经历仍以已保存资料为准。\n'+parameters.join('\n\n'));
  if(configured.length)parts.push('“当前用户设定”小节是本版完整人格的一部分，相应维度以这些小节为准；除身份背景及用户要求长期保持的维度外，可依据真实经历进行有来源的局部修订。');
  const fixed=(preferences.fixedPersona??[]).map(key=>personaParameterLabels[key]);
  parts.push('身份与背景保留当前设定，日常人格维护不改写；用户明确重新配置时可以修改。'+(fixed.length?`用户要求长期保持的人格维度：${fixed.join('、')}。日常维护须保留这些维度，包括原人格相关段落及当前用户设定小节；用户明确重新配置时可以修改。`:''));
  if(snapshot.profile)parts.push(`参数人格定义：${snapshot.profile.definitionId} / ${snapshot.profile.definitionVersion}。当前参数语义由配置目录与值展开；长期参数或偏好变化通过parameterUpdates提交绝对新值，不能用文字局部修订改写参数含义或身份背景。用户文字设定覆盖相应参数供入；用户要求长期保持的维度和已覆盖维度保留当前参数。需要完整标尺时按需读取参数目录。`);
  parts.push(...relationshipRequirements(preferences,true));
  return parts.filter(Boolean).join('\n\n');
}

/** Tell the reader view where a preset description has gone stale, without returning prompt prose. */
export function changedPersonaDimensions(id:string|undefined,version:string|undefined,text:string,profile?:PartnerPersonaProfile):PersonaParameterKey[]{
  if(!id||!version)return [];
  const template=[...getPersonaTemplateVersions(id),chiXiaPersonaTemplate20261028,yuXiaoyuPersonaTemplate20261105,...acceptedPersonaTemplates20261027]
    .find(item=>item.id===id&&item.version===version);
  if(profile){
    const original=template?.profile??(id==='yu-xiaoyu'&&profile.definitionId===yuXiaoyuParameterProfile.definitionId?yuXiaoyuParameterProfile:undefined);
    if(!original)return [];
    if(original.identityCore!==profile.identityCore)return personaParameterKeys;
    return [...new Set(Object.keys(profile.parameterValues)
      .filter(key=>JSON.stringify(profile.parameterValues[key])!==JSON.stringify(original.parameterValues[key]))
      .map(key=>profileParameterDimension(profile,key)))];
  }
  if(!template)return [];
  const current=withoutPersonaParameters(text);
  if(current===template.text)return [];
  const original=sections(template.text),edited=sections(current);
  if(!edited.length||edited.length!==original.length||edited.some((part,i)=>part.title!==original[i].title)||
    current.slice(0,sectionHeadingStart(current,edited[0]))!==template.text.slice(0,sectionHeadingStart(template.text,original[0])))return personaParameterKeys;
  return [...new Set(edited.flatMap((part,i)=>part.body.trim()===original[i].body.trim()?[]:
    part.title===template.authoredExpressionSection?['expression' as const]:templateSectionDimensions[id]?.[part.title]??personaParameterKeys))];
}

export function createPartnerFromTemplate(state:State,templateId=DEFAULT_PERSONA_TEMPLATE_ID,options:{id?:string;name?:string;now?:number}={}):Partner{
  const template=getPersonaTemplate(templateId),id=options.id??uniqueId('partner');nonempty(id,'伙伴标识');
  if(state.partners.some(p=>p.id===id))throw Error('伙伴标识已存在');
  const name=options.name??template.name;nonempty(name,'伙伴名称');
  const text=templatePersonaText(template);
  const version:PartnerPersonaVersion={id:uniqueId('persona'),partnerId:id,templateId:template.id,templateVersion:template.version,text,...authoredExpressionMetadata(template),...(template.profile?{profile:structuredClone(template.profile)}:{}),createdAt:timestamp(options.now??Date.now()),reason:'从所选初始人格建立伙伴',sources:[],...selectPersonaExamples('version',text,template.adoptedExamples,{},template.id,template.profile)};
  const partner:Partner={id,name,traits:'',backgroundBooks:[],templateId:template.id,personaVersionId:version.id,avatar:structuredClone(template.avatar),preferences:{}};
  (state.partnerPersonaVersions??=[]).push(version);state.partners.push(partner);return partner;
}

/** Explicit language setup may localize an untouched empty archive's default. */
export function initializeDefaultPartnerLanguage(state:State,language:'zh-CN'|'en'):void{
  if(language!=='en'||state.books.length||state.chats.length||state.memories.length||state.usage.length||state.conversations.length||state.partners.length!==1)return;
  const partner=state.partners[0],versions=state.partnerPersonaVersions??[],initial=getPersonaTemplate(DEFAULT_PERSONA_TEMPLATE_ID),previous=versions[0];
  if(partner.id!=='default'||state.partnerId!==partner.id||partner.templateId!==initial.id||partner.name!==initial.name||partner.traits||partner.momentState||partner.backgroundBooks.length||Object.keys(partner.preferences??{}).length||versions.length!==1||!previous||previous.id!==partner.personaVersionId||previous.previousId||previous.templateId!==initial.id||previous.sources.length||JSON.stringify(partner.avatar)!==JSON.stringify(initial.avatar))return;
  const untouched=[...getPersonaTemplateVersions(initial.id),chiXiaPersonaTemplate20261028].some(template=>template.version===previous.templateVersion&&template.text===previous.text);
  if(!untouched)return;
  const template=getPersonaTemplate('yu-xiaoyu-en');
  const text=templatePersonaText(template);
  const version:PartnerPersonaVersion={id:uniqueId('persona'),partnerId:partner.id,templateId:template.id,templateVersion:template.version,previousId:previous.id,text,...authoredExpressionMetadata(template),...(template.profile?{profile:structuredClone(template.profile)}:{}),createdAt:Date.now(),reason:'首次英文设置采用默认英文伙伴',sources:[],...selectPersonaExamples('version',text,template.adoptedExamples,{},template.id,template.profile)};
  versions.push(version);partner.templateId=template.id;partner.personaVersionId=version.id;partner.name=template.name;partner.avatar=structuredClone(template.avatar);
}

export function getPartnerPersonaVersionChoices(state:PersonaReadState,partnerId:string){
  const partner=state.partners.find(item=>item.id===partnerId);
  const current=state.partnerPersonaVersions?.find(version=>version.id===partner?.personaVersionId&&version.partnerId===partnerId);
  if(!current?.templateId)return undefined;
  const templates=getPersonaTemplateVersions(current.templateId);
  if(!templates.some(template=>template.version!==current.templateVersion))return undefined;
  return {currentVersion:current.templateVersion,templates};
}

export function previewPartnerPersonaAdoption(state:PersonaReadState,partnerId:string,templateId:string,templateVersion?:string){
  const snapshot=getPartnerPersonaSnapshot(state,partnerId);
  const current=state.partnerPersonaVersions?.find(version=>version.id===snapshot.personaVersionId&&version.partnerId===partnerId);
  const template=getPersonaTemplate(templateId,templateVersion);
  const preview=personaAdoptionPreview(template,snapshot,current);
  const text=adoptionText(preview,snapshot);
  const effectiveText=withoutOverriddenAuthoredExpression(text,preview.authoredExpressionSection,preview.parameters);
  const examples=templateExamplesForAdoption(template,preview.parameters);
  return {...preview,effectiveText:personaForegroundText(effectiveText,preview.profile),
    ...selectPersonaExamples('foreground',text,examples,preview.parameters,template.id,preview.profile,preview.authoredExpressionSection)};
}

function personaAdoptionPreview(template:ReturnType<typeof getPersonaTemplate>,snapshot:PartnerPersonaSnapshot,current?:{templateId?:string;templateVersion?:string}){
  const parameters=getPartnerPersonaParameters(snapshot);
  const prior=snapshot.profile;
  const priorBase=withoutPersonaParameters(snapshot.text);
  const introducedAuthoredExpression=template.authoredExpressionSection!==undefined&&!snapshot.authoredExpressionSection;
  const inheritedPlainEdits=introducedAuthoredExpression&&!prior&&priorBase.trim()?retainedPlainPersonaEdits(priorBase,current):undefined;
  const inheritedText=[...new Set([snapshot.retainedUserText,inheritedPlainEdits].filter(Boolean))].join('\n\n');
  const userText=inheritedText||(!snapshot.personaVersionId&&snapshot.text.trim()?snapshot.text:undefined);
  const templateProfile=template.profile;
  let profile=templateProfile&&structuredClone(templateProfile);
  const retiredParameters:{key:string;label:string;value:PartnerPersonaParameterValue}[]=[];
  const priorXiaoyu=prior?.definitionId===yuXiaoyuParameterProfile.definitionId;
  if(profile?.definitionId===READING_TASTES_PROFILE_ID&&(priorXiaoyu||prior?.definitionId===READING_TASTES_PROFILE_ID)){
    const inheritedTastes:Record<string,PartnerPersonaParameterValue>={};
    for(const key of readingTasteKeys){
      const value=prior.parameterValues[key];
      if(key==='tempo_preference'?typeof value==='string'&&Object.hasOwn(profile.parameterDefinitions[key].options!,value):Array.isArray(value))inheritedTastes[key]=value;
    }
    profile=updatePartnerPersonaProfile(profile,inheritedTastes);
    for(const [key,value] of Object.entries(prior.parameterValues)){
      if(!priorXiaoyu||Object.hasOwn(profile.parameterValues,key)||JSON.stringify(value)===JSON.stringify(yuXiaoyuParameterProfile.parameterValues[key]))continue;
      retiredParameters.push({key,label:prior.parameterDefinitions[key].description,value:structuredClone(value)});
    }
  }
  const keepCurrentText=template.version===TEXT_PERSONA_WITHOUT_EXAMPLES_VERSION&&!!snapshot.personaVersionId&&!prior&&!snapshot.authoredExpressionSection&&priorBase.trim();
  const baseText=keepCurrentText?priorBase:template.text;
  return {parameters,profile,retiredParameters,baseText,retainedUserText:userText,...authoredExpressionMetadata(template)};
}

function adoptionText(preview:ReturnType<typeof personaAdoptionPreview>,snapshot:PartnerPersonaSnapshot):string{
  const {parameters,profile,baseText}=preview;
  const text=profile?profileText(profile,withPersonaParameters('',snapshot.text,parameters)):withPersonaParameters(baseText,snapshot.text,parameters);
  validateAuthoredExpression(text,preview.authoredExpressionSection,profile);
  return text;
}

/** This is an explicit user configuration operation, never an archive migration. */
export function adoptPartnerTemplate(state:State,partnerId:string,templateId:string,now=Date.now(),templateVersion?:string):PartnerPersonaVersion{
  const partner=partnerRecord(state,partnerId),template=getPersonaTemplate(templateId,templateVersion);timestamp(now);
  if(partner.personaVersionId)return replacePartnerPersona(state,partner,template,now);
  const version=storePersonaAdoption(state,partner,template,now);
  if(!partner.avatar)partner.avatar=structuredClone(template.avatar);
  if(partner.name==='共读伙伴'||!partner.name.trim())partner.name=template.name;
  return version;
}

/** Explicitly replace this character's base body; preserve settings and immutable history. */
export function replacePartnerPersonaFromTemplate(state:State,partnerId:string,templateId:string,now=Date.now()):PartnerPersonaVersion{
  return replacePartnerPersona(state,partnerRecord(state,partnerId),getPersonaTemplate(templateId),timestamp(now));
}

function replacePartnerPersona(state:State,partner:Partner,template:ReturnType<typeof getPersonaTemplate>,now:number):PartnerPersonaVersion{
  const current=partner.personaVersionId?state.partnerPersonaVersions?.find(version=>version.id===partner.personaVersionId&&version.partnerId===partner.id):undefined;
  if((current?.templateId??partner.templateId)!==template.id)throw Error('替换正文须保持当前伙伴身份；其他人格请建立新伙伴');
  if(current?.templateVersion===template.version)return current;
  return storePersonaAdoption(state,partner,template,now,current);
}

function templateExamplesForAdoption(template:ReturnType<typeof getPersonaTemplate>,parameters:PartnerPersonaParameters){
  return template.adoptedExamples?.map(example=>example.basis.expression!==undefined?example:{...example,basis:{...example.basis,parameters}});
}

function storePersonaAdoption(state:State,partner:Partner,template:ReturnType<typeof getPersonaTemplate>,now:number,current?:PartnerPersonaVersion):PartnerPersonaVersion{
  const partnerId=partner.id,snapshot=getPartnerPersonaSnapshot(state,partnerId);
  const preview=personaAdoptionPreview(template,snapshot,current),{parameters,profile}=preview;
  const text=adoptionText(preview,snapshot);
  // A new explicit adoption captures the user's current related settings. Later
  // unrelated dimension changes do not invalidate these section-based examples.
  const examples=templateExamplesForAdoption(template,parameters);
  const adoption=selectPersonaExamples('version',text,examples,parameters,template.id,profile);
  let previous=current;
  if(!previous){
    previous={id:uniqueId('persona'),partnerId,templateId:partner.templateId??'legacy',templateVersion:'legacy',text:snapshot.text,createdAt:now,reason:'保留用户明确替换前的原人格',sources:[]};
    (state.partnerPersonaVersions??=[]).push(previous);
  }
  const version:PartnerPersonaVersion={id:uniqueId('persona'),partnerId,templateId:template.id,templateVersion:template.version,previousId:previous.id,text,...retainedUserText(preview),...authoredExpressionMetadata(preview),...(profile?{profile}:{}),createdAt:now,reason:'用户明确采用人格模板；保留原人格与用户配置',sources:[],...adoption};
  (state.partnerPersonaVersions??=[]).push(version);partner.personaVersionId=version.id;partner.templateId=template.id;
  if(partner.preferences?.persona){const preferences={...partner.preferences};delete preferences.persona;partner.preferences=preferences;}
  return version;
}

type Section={title:string;start:number;end:number;body:string};
function sections(text:string):Section[]{
  const parameters=parameterSections(text),headings=[...text.matchAll(/^#{2,4} (.+)$/gm)].filter(heading=>!parameters.some(section=>heading.index!>=section.start&&heading.index!<section.end));
  const base=headings.map((heading,index)=>{
    const start=heading.index!+heading[0].length;let end=headings[index+1]?.index??text.length;
    const parameter=parameters.find(section=>section.start>=start&&section.start<end);
    if(parameter)end=parameter.start>=2&&text.slice(parameter.start-2,parameter.start)==='\n\n'?parameter.start-2:parameter.start;
    return{title:heading[1],start,end,body:text.slice(start,end)};
  });
  return [...base,...parameters.map(section=>({title:personaParameterTitle(section.key),start:section.contentStart,end:section.contentEnd,body:section.value}))].sort((a,b)=>a.start-b.start);
}

function sectionHeadingStart(text:string,section:Section):number{
  return text.lastIndexOf('\n',section.start-1)+1;
}

function retainedPlainPersonaEdits(text:string,current?:{templateId?:string;templateVersion?:string}):string|undefined{
  const oldTemplates=[...getPersonaTemplateVersions(current?.templateId??''),...(current?.templateId===chiXiaPersonaTemplate20261028.id?[chiXiaPersonaTemplate20261028]:[])];
  if(oldTemplates.some(template=>template.text===text))return;
  const old=oldTemplates.find(template=>template.version===current?.templateVersion);
  if(!old)return text;

  // The old version stays intact in history. Carry forward only whole paragraphs that actually changed.
  const original=sections(old.text),edited=sections(text);
  const paragraphs=(body:string)=>body.replace(/^\n+|\n+$/g,'').split(/\n[ \t]*\n+/).filter(paragraph=>paragraph.trim());
  const changes=(body:string,prior:string)=>{
    const known=new Set(paragraphs(prior));
    return paragraphs(body).filter(paragraph=>!known.has(paragraph)).join('\n\n');
  };
  const intro=(body:string,section?:Section)=>section?body.slice(0,sectionHeadingStart(body,section)):body;
  const retained=[changes(intro(text,edited[0]),intro(old.text,original[0]))];
  for(const section of edited){
    const prior=original.find(candidate=>candidate.title===section.title);
    const kept=changes(section.body,prior?.body??'');
    if(kept)retained.push(`## ${section.title}\n${kept}`);
  }
  return retained.filter(Boolean).join('\n\n')||undefined;
}

/** Stored text keeps the template paragraph so clearing an override can reveal the same words. */
function authoredExpression(text:string,title?:string){
  if(title===undefined)return;
  nonempty(title,'作者口吻小节标题');
  const matches=sections(text).filter(section=>section.title===title);
  if(matches.length!==1||personaParameterKeys.some(key=>title===personaParameterTitle(key)))throw Error('作者口吻须有单独且唯一的人格小节');
  const section=matches[0],expression=section.body.replace(/^\n+|\n+$/g,'');
  nonempty(expression,'作者口吻原文');
  return {section,expression};
}

function validateAuthoredExpression(text:string,title?:string,profile?:PartnerPersonaProfile):void{
  if(title===undefined)return;
  if(profile)throw Error('文字人格的作者口吻小节与参数人格分开保存');
  authoredExpression(text,title);
}

function templatePersonaText(template:ReturnType<typeof getPersonaTemplate>):string{
  const text=template.profile?profileText(template.profile):template.text;
  validateAuthoredExpression(text,template.authoredExpressionSection,template.profile);
  return text;
}

function withoutOverriddenAuthoredExpression(text:string,title:string|undefined,parameters:PartnerPersonaParameters):string{
  if(!title||!parameters.expression?.trim())return text;
  const {section}=authoredExpression(text,title)!;
  const headingStart=sectionHeadingStart(text,section);
  const before=text.slice(0,headingStart).replace(/\n+$/,'');
  const after=text.slice(section.end).replace(/^\n+/,'');
  return [before,after].filter(Boolean).join('\n\n');
}

function localEdits(text:string,edits:readonly {oldText:string;newText:string}[]):string{
  if(!Array.isArray(edits))throw Error('局部修订须为数组');
  const located=edits.map(edit=>{
    nonempty(edit.oldText,'原段落');if(typeof edit.newText!=='string'||edit.oldText===edit.newText)throw Error('局部修订须给不同的新文字');
    const start=text.indexOf(edit.oldText);if(start<0||text.indexOf(edit.oldText,start+1)>=0)throw Error('修订原文须在目标正文内唯一逐字匹配');
    return{...edit,start,end:start+edit.oldText.length};
  }).sort((a,b)=>a.start-b.start);
  for(let i=1;i<located.length;i++)if(located[i].start<located[i-1].end)throw Error('局部修订段落互相重叠');
  let result='',cursor=0;for(const edit of located){result+=text.slice(cursor,edit.start)+edit.newText;cursor=edit.end;}return result+text.slice(cursor);
}
function unchangedEditParagraphs(base:string,current:string,edits:readonly {oldText:string;newText:string}[]):boolean{
  return edits.every(edit=>{
    if(!edit||typeof edit.oldText!=='string'||!edit.oldText)return false;
    const before=base.indexOf(edit.oldText),after=current.indexOf(edit.oldText);
    if(before<0||after<0||base.indexOf(edit.oldText,before+1)>=0||current.indexOf(edit.oldText,after+1)>=0)return false;
    const paragraph=(text:string,start:number)=>{const end=text.indexOf('\n\n',start+edit.oldText.length),boundary=text.lastIndexOf('\n\n',start);return text.slice(boundary<0?0:boundary+2,end<0?text.length:end);};
    return paragraph(base,before)===paragraph(current,after);
  });
}
function personaText(current:PartnerPersonaVersion,base:PartnerPersonaVersion,edits:readonly PartnerPersonaEdit[],fixedKeys:readonly PersonaParameterKey[]):string{
  if(!Array.isArray(edits)||!edits.length)throw Error('人格修订须有明确局部修改');
  const template=personaTemplates.find(item=>item.id===current.templateId),dimensions=templateSectionDimensions[current.templateId];if(base.templateId!==current.templateId||base.templateVersion!==current.templateVersion)throw Error('人格模板已改变，请接续当前版本');
  const baseSections=sections(base.text),currentSections=sections(current.text),grouped=new Map<string,PartnerPersonaEdit[]>();
  const overrides=parameterSections(current.text);
  for(const edit of edits){
    if(!edit||typeof edit.section!=='string'||template?.protectedSections.includes(edit.section)||dimensions?.[edit.section]?.includes('identityBackground')||edit.section===personaParameterTitle('identityBackground'))throw Error('初始身份与来历不在日常修订范围');
    const configuredKey=personaParameterKeys.find(key=>edit.section===personaParameterTitle(key));
    if(!template&&!configuredKey)throw Error('该原人格尚无明确的小节维护边界，保留原文；用户配置的小节可按现有维度维护');
    const effectiveDimension=(key:PersonaParameterKey)=>key==='expression'&&current.authoredExpressionSection!==undefined?edit.section===current.authoredExpressionSection:dimensions?.[edit.section]?.includes(key);
    if(fixedKeys.some(key=>edit.section===personaParameterTitle(key)||effectiveDimension(key)))throw Error('用户要求长期保持的人格维度不在日常修订范围');
    if(edit.section===current.authoredExpressionSection&&overrides.some(section=>section.key==='expression'&&section.value.trim()))throw Error('用户设定覆盖期间保留作者口吻原文');
    if(typeof edit.newText!=='string'||/^#{1,6}\s/m.test(edit.newText)||/<!-- \/?partner-persona-parameter:/.test(edit.newText))throw Error('局部修改不能增改人格标题或小节边界');
    grouped.set(edit.section,[...(grouped.get(edit.section)??[]),edit]);
  }
  const replacements:{oldText:string;newText:string}[]=[];
  for(const [title,changes]of grouped){
    const before=baseSections.filter(s=>s.title===title),live=currentSections.filter(s=>s.title===title);
    if(before.length!==1||live.length!==1||!unchangedEditParagraphs(before[0].body,live[0].body,changes))throw Error('人格目标段落已有变化，保留本次修订候选');
    const body=localEdits(live[0].body,changes);nonempty(body,'修订后小节');replacements.push({oldText:live[0].body,newText:body});
  }
  const text=localEdits(current.text,replacements),before=overrides,after=parameterSections(text);
  if(before.length!==after.length||before.some(section=>!after.some(next=>next.key===section.key)))throw Error('局部修改须保留用户设定小节边界');
  if(before.some(section=>(section.key==='identityBackground'||fixedKeys.includes(section.key))&&after.find(next=>next.key===section.key)?.value!==section.value))throw Error('局部修改须保留身份背景及长期保持的人格维度');
  return text;
}

function sourceAvailable(state:State,partnerId:string,source:PartnerPersonaSource,live:boolean,seen:Set<string>):boolean{
  if(!source||typeof source.id!=='string'||!source.id)return false;
  if(source.kind==='theme'){
    const theme=state.partnerThemes?.find(t=>t.id===source.id&&t.partnerId===partnerId);
    if(!theme||seen.has(theme.id))return false;
    const visited=new Set(seen);visited.add(theme.id);
    return(!live||!theme.retired)&&theme.sources.length>0&&theme.sources.every(s=>sourceAvailable(state,partnerId,s,live,visited));
  }
  if(source.kind!=='memory'&&source.kind!=='chat')return false;
  const book=state.books.find(b=>b.id===source.bookId);if(!book||bookVersionPrefixLength(book,source.version)===undefined)return false;
  if(source.kind==='memory'){
    const memory=state.memories.find(m=>m.id===source.id&&m.bookId===book.id&&m.partnerId===partnerId);
    return!!memory&&(!live||isUsableSourceVersion(state,memory)&&!memoryIsForgotten(state,memory)&&isEvidenceAllowed(book,memory.evidence)&&memory.evidence.every(e=>e.bookId===book.id&&e.end<=(bookVersionPrefixLength(book,source.version)??0)));
  }
  const chat=state.chats.find(c=>c.id===source.id&&c.bookId===book.id&&(!c.partnerId||c.partnerId===partnerId));
  return!!chat&&(!live||!chat.excluded&&!chat.futureGrant&&!chat.replacedBy&&!chat.outdatedBy&&chatAllowsMemory(state,chat)&&isEvidenceAllowed(book,chat.evidence)&&chat.evidence.every(e=>e.bookId===book.id&&e.end<=(bookVersionPrefixLength(book,source.version)??0)));
}
function assertSources(state:State,partnerId:string,sources:readonly PartnerPersonaSource[],live=true){
  if(!Array.isArray(sources)||!sources.length||sources.some(s=>!sourceAvailable(state,partnerId,s,live,new Set())))throw Error('伙伴修订须引用本伙伴真实、可用的已保存来源');
}

export function applyPartnerPersonaRevision(state:State,proposal:PartnerPersonaRevision,now=Date.now()):PartnerPersonaVersion{
  const partner=partnerRecord(state,proposal.partnerId),current=state.partnerPersonaVersions?.find(v=>v.id===partner.personaVersionId&&v.partnerId===partner.id),base=state.partnerPersonaVersions?.find(v=>v.id===proposal.baseVersionId&&v.partnerId===partner.id);
  if(!current||!base)throw Error('人格修订基准版本缺失');nonempty(proposal.reason,'修订理由');assertSources(state,partner.id,proposal.sources);timestamp(now);
  if(!Array.isArray(proposal.edits))throw Error('人格文字修订须为数组');
  let profile=current.profile?structuredClone(current.profile):undefined,text=current.text;
  if(profile){
    if(!base.profile||base.templateId!==current.templateId||base.templateVersion!==current.templateVersion||JSON.stringify({...base.profile,parameterValues:{}})!==JSON.stringify({...profile,parameterValues:{}}))throw Error('参数人格定义已改变，请接续当前版本');
    const updates=proposal.parameterUpdates,overrides=getPartnerPersonaParameters(getPartnerPersonaSnapshot(state,partner.id));
    if(updates!==undefined){
      updatePartnerPersonaProfile(profile,updates);
      for(const key of Object.keys(updates)){
        const dimension=profileParameterDimension(profile,key);
        if(dimension==='identityBackground'||partner.preferences?.fixedPersona?.includes(dimension)||overrides[dimension]?.trim())throw Error('用户固定或文字设定覆盖的人格维度保留当前参数');
        if(JSON.stringify(base.profile.parameterValues[key])!==JSON.stringify(profile.parameterValues[key]))throw Error('人格目标参数已有变化，保留本次修订候选');
      }
      profile=updatePartnerPersonaProfile(profile,updates);
    }
    if(proposal.edits.length){
      if(proposal.edits.some(edit=>!personaParameterKeys.some(key=>edit.section===personaParameterTitle(key))))throw Error('参数人格含义由配置维护，文字修订仅用于用户文字设定小节');
      text=personaText(current,base,proposal.edits,partner.preferences?.fixedPersona??[]);
    }
    text=profileText(profile,text,partner.preferences?.persona);
  }else{
    if(proposal.parameterUpdates!==undefined)throw Error('文字人格不支持参数值修订');
    text=personaText(current,base,proposal.edits,partner.preferences?.fixedPersona??[]);
  }
  if(text===current.text&&JSON.stringify(profile)===JSON.stringify(current.profile))throw Error('人格修订未形成实际变化');
  validateAuthoredExpression(text,current.authoredExpressionSection,profile);
  const version:PartnerPersonaVersion={id:uniqueId('persona'),partnerId:partner.id,templateId:current.templateId,templateVersion:current.templateVersion,previousId:current.id,text,...retainedUserText(current),...authoredExpressionMetadata(current),...(profile?{profile}:{}),createdAt:now,reason:proposal.reason,sources:structuredClone(proposal.sources),edits:structuredClone(proposal.edits),...(proposal.parameterUpdates?{parameterUpdates:structuredClone(proposal.parameterUpdates)}:{}),...selectPersonaExamples('version',text,current.adoptedExamples,partner.preferences?.persona,current.templateId,profile)};
  state.partnerPersonaVersions!.push(version);partner.personaVersionId=version.id;return version;
}

function themeHeads(state:Pick<State,'partnerThemes'>,partnerId:string):PartnerThemeVersion[]{
  const versions=(state.partnerThemes??[]).filter(t=>t.partnerId===partnerId),parents=new Set(versions.map(t=>t.previousId));return versions.filter(t=>!parents.has(t.id));
}
export function partnerThemeGuide(state:State,partnerId=state.partnerId):Pick<PartnerThemeVersion,'id'|'themeId'|'title'|'summary'|'revision'>[]{
  return themeHeads(state,partnerId).filter(t=>!t.retired&&t.sources.length>0&&t.sources.every(s=>sourceAvailable(state,partnerId,s,true,new Set([t.id])))).map(({id,themeId,title,summary,revision})=>({id,themeId,title,summary,revision}));
}
export function readPartnerThemes(state:State,ids:readonly string[],partnerId=state.partnerId,options:{history?:boolean}={}):PartnerThemeVersion[]{
  const allowed=options.history?state.partnerThemes??[]:themeHeads(state,partnerId);
  return ids.map(id=>{const theme=allowed.find(t=>t.id===id&&t.partnerId===partnerId);if(!theme||theme.retired)throw Error('个人阅读主题版本不可用');assertSources(state,partnerId,theme.sources);return structuredClone(theme);});
}

export function applyPartnerThemeRevision(state:State,proposal:PartnerThemeRevision,now=Date.now()):PartnerThemeVersion{
  partnerRecord(state,proposal.partnerId);nonempty(proposal.reason,'修订理由');assertSources(state,proposal.partnerId,proposal.sources);timestamp(now);
  let previous:PartnerThemeVersion|undefined,text:string,title:string,summary:string;
  if(proposal.themeId){
    const heads=themeHeads(state,proposal.partnerId).filter(t=>t.themeId===proposal.themeId),base=state.partnerThemes?.find(t=>t.id===proposal.baseVersionId&&t.themeId===proposal.themeId&&t.partnerId===proposal.partnerId);
    if(heads.length!==1||!base)throw Error('个人主题修订基准版本缺失');previous=heads[0];
    if(previous.retired)throw Error('该个人主题已结束');if(proposal.text!==undefined)throw Error('已有个人主题须局部修订，不能整稿覆盖');
    if(base.id!==previous.id&&(!unchangedEditParagraphs(base.text,previous.text,proposal.edits??[])||proposal.appendText!==undefined&&base.text!==previous.text||proposal.title!==undefined&&base.title!==previous.title||proposal.summary!==undefined&&base.summary!==previous.summary||proposal.retired&&base.text!==previous.text))throw Error('个人主题目标已有变化，保留本次修订候选');
    text=localEdits(previous.text,proposal.edits??[]);if(proposal.appendText!==undefined){nonempty(proposal.appendText,'追加正文');text+='\n\n'+proposal.appendText;}
    title=proposal.title??previous.title;summary=proposal.summary??previous.summary;
    if(text===previous.text&&title===previous.title&&summary===previous.summary&&!proposal.retired)throw Error('个人主题修订未形成实际变化');
  }else{
    if(proposal.baseVersionId!==undefined||proposal.edits!==undefined||proposal.appendText!==undefined||proposal.retired)throw Error('新主题须给完整正文与真实来源');
    nonempty(proposal.text,'主题正文');nonempty(proposal.title,'主题标题');nonempty(proposal.summary,'主题导览');text=proposal.text;title=proposal.title;summary=proposal.summary;
  }
  nonempty(text,'主题正文');nonempty(title,'主题标题');nonempty(summary,'主题导览');
  const version:PartnerThemeVersion={id:uniqueId('theme-version'),themeId:previous?.themeId??uniqueId('theme'),partnerId:proposal.partnerId,...(previous?{previousId:previous.id}:{}),revision:(previous?.revision??0)+1,title,summary,text,reason:proposal.reason,sources:structuredClone(proposal.sources),createdAt:now,...(proposal.edits?{edits:structuredClone(proposal.edits)}:{}),...(proposal.appendText?{appendText:proposal.appendText}:{}),...(proposal.retired?{retired:true}:{})};
  (state.partnerThemes??=[]).push(version);return version;
}

/** Validate persisted references without treating superseded evidence as current. */
export function validatePartnerPersonas(state:State):void{
  for(const collection of [state.partnerPersonaVersions,state.partnerThemes]){
    if(collection!==undefined&&!Array.isArray(collection))throw Error('伙伴资料集合无效');const seen=new Set<string>();
    for(const record of collection??[]){if(!record||typeof record.id!=='string'||!record.id||seen.has(record.id)||!state.partners.some(p=>p.id===record.partnerId))throw Error('伙伴资料身份无效');seen.add(record.id);timestamp(record.createdAt);nonempty(record.reason,'伙伴资料理由');}
  }
  if(state.partnerMaintenanceCandidates!==undefined&&!Array.isArray(state.partnerMaintenanceCandidates))throw Error('人格维护原候选集合无效');
  const candidateIds=new Set<string>();
  for(const candidate of state.partnerMaintenanceCandidates??[]){
    if(!candidate||typeof candidate.id!=='string'||!candidate.id||candidateIds.has(candidate.id)||!state.partners.some(p=>p.id===candidate.partnerId)||!state.books.some(b=>b.id===candidate.bookId)||candidate.usageId!==undefined&&!state.usage.some(u=>u.id===candidate.usageId)||!Object.hasOwn(candidate,'proposal'))throw Error('人格维护原候选身份无效');
    candidateIds.add(candidate.id);nonempty(candidate.reason,'原候选保存理由');timestamp(candidate.createdAt);
  }
  for(const partner of state.partners){
    if(partner.preferences!==undefined)validatePartnerPreferences(partner.preferences);
    if(partner.modelService!==undefined)validateService(partner.modelService);
    const avatar=partner.avatar;if(avatar!==undefined&&(!avatar||avatar.kind==='preset'&&(typeof avatar.id!=='string'||!avatar.id)||avatar.kind==='image'&&(typeof avatar.assetId!=='string'||!avatar.assetId)||!['preset','image'].includes(avatar.kind)))throw Error('伙伴头像引用无效');
    if(partner.personaVersionId&&!state.partnerPersonaVersions?.some(v=>v.id===partner.personaVersionId&&v.partnerId===partner.id))throw Error('当前人格指向无效');
  }
  for(const version of state.partnerPersonaVersions??[]){
    if(typeof version.text!=='string'||typeof version.templateId!=='string'||typeof version.templateVersion!=='string'||!Array.isArray(version.sources))throw Error('人格版本正文无效');
    if(version.retainedUserText!==undefined)nonempty(version.retainedUserText,'保留的用户原有人格');
    validateAdoptedExamples(version.adoptedExamples);
    validateAuthoredExpression(version.text,version.authoredExpressionSection,version.profile);
    if(version.profile!==undefined){validatePartnerPersonaProfile(version.profile);if(profileText(version.profile,version.text)!==version.text&&!matchesEarlierReadingProfile(version.profile,version.text))throw Error('参数人格文字须与配置当前值一致');}
    if(version.previousId&&!state.partnerPersonaVersions?.some(v=>v.id===version.previousId&&v.partnerId===version.partnerId&&v.id!==version.id))throw Error('人格前版引用无效');
    if(version.sources.length)assertSources(state,version.partnerId,version.sources,false);
    let cursor:PartnerPersonaVersion|undefined=version;const visited=new Set<string>();
    while(cursor){if(visited.has(cursor.id))throw Error('人格版本前后引用形成循环');visited.add(cursor.id);cursor=state.partnerPersonaVersions?.find(v=>v.id===cursor!.previousId);}
  }
  for(const theme of state.partnerThemes??[]){
    nonempty(theme.themeId,'主题标识');nonempty(theme.title,'主题标题');nonempty(theme.summary,'主题导览');nonempty(theme.text,'主题正文');assertSources(state,theme.partnerId,theme.sources,false);
    if(!Number.isSafeInteger(theme.revision)||theme.revision<1||theme.retired!==undefined&&theme.retired!==true)throw Error('主题版本无效');
    const previous=theme.previousId&&state.partnerThemes?.find(t=>t.id===theme.previousId&&t.themeId===theme.themeId&&t.partnerId===theme.partnerId);
    if(theme.previousId? !previous||previous.revision!==theme.revision-1:theme.revision!==1)throw Error('主题前版引用无效');
  }
  for(const partner of state.partners){const heads=themeHeads(state,partner.id),seen=new Set<string>();for(const theme of heads){if(seen.has(theme.themeId))throw Error('同一个人主题存在冲突的当前版本');seen.add(theme.themeId);}}
}

/** Normal archive restore retains immutable versions required by local tasks. */
export function mergePartnerPersonas(target:State,local:State):void{
  const partnerIds=new Set(target.partners.map(p=>p.id));
  for(const key of ['partnerPersonaVersions','partnerThemes'] as const){
    const records=new Map((target[key]??[]).map(v=>[v.id,v]));
    for(const record of local[key]??[]){if(!partnerIds.has(record.partnerId))continue;const prior=records.get(record.id);if(prior&&JSON.stringify(prior)!==JSON.stringify(record))throw Error('同一伙伴资料版本出现冲突，原件保持');if(!prior)records.set(record.id,structuredClone(record));}
    if(records.size)(target as unknown as Record<string,unknown>)[key]=[...records.values()];
  }
  for(const partner of target.partners){
    const current=local.partners.find(p=>p.id===partner.id);if(!current?.personaVersionId)continue;
    let cursor=local.partnerPersonaVersions?.find(v=>v.id===current.personaVersionId);const visited=new Set<string>();
    while(cursor&&!visited.has(cursor.id)){if(cursor.id===partner.personaVersionId||!partner.personaVersionId&&cursor.templateId==='legacy'&&cursor.text===partner.traits){partner.personaVersionId=current.personaVersionId;partner.templateId=current.templateId;break;}visited.add(cursor.id);cursor=local.partnerPersonaVersions?.find(v=>v.id===cursor!.previousId);}
  }
  const candidates=new Map((target.partnerMaintenanceCandidates??[]).map(c=>[c.id,c]));
  for(const candidate of local.partnerMaintenanceCandidates??[])if(partnerIds.has(candidate.partnerId)&&target.books.some(b=>b.id===candidate.bookId)){
    const prior=candidates.get(candidate.id);if(prior&&JSON.stringify(prior)!==JSON.stringify(candidate))throw Error('同一人格维护原候选出现冲突');if(!prior)candidates.set(candidate.id,structuredClone(candidate));
  }
  if(candidates.size)target.partnerMaintenanceCandidates=[...candidates.values()];
  validatePartnerPersonas(target);
}
