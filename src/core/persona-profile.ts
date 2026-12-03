import type {PartnerPersonaParameters,PartnerPersonaProfile,PartnerPersonaParameterValue,PersonaProsePart} from './types.ts';

export const READING_TASTES_PROFILE_ID = 'yu-xiaoyu-reading-tastes';
export const readingTasteKeys = ['tempo_preference','trope_affinity','trope_aversion'] as const;
export const companionProseDimensions = ['identityBackground','values','boundaries'] as const;

/** A standalone paragraph per editable dimension, including authored voice when present. */
export function companionProseParts(profile?:PartnerPersonaProfile):readonly PersonaProsePart[]|undefined{
  const parts=profile?.proseParts;
  if(profile?.definitionId!==READING_TASTES_PROFILE_ID||!parts?.length)return;
  if(!companionProseDimensions.every((key,index)=>parts[index]?.dimension===key))return;
  if(new Set(parts.map(part=>part.dimension)).size!==parts.length)return;
  return parts.every((part,index)=>index===0||part.prefix==='\n\n')?parts:undefined;
}

const dimensionKeys:Record<string,keyof PartnerPersonaParameters>={'1':'identityBackground','2':'values','3':'thinking','4':'interests','5':'emotions','6':'boundaries','7':'expression'};
export function profileParameterDimension(profile:PartnerPersonaProfile,key:string):keyof PartnerPersonaParameters{
  const dimension=dimensionKeys[profile.parameterDefinitions[key]?.dimension?.match(/^([1-7])\./)?.[1]??''];
  if(!dimension)throw Error('参数所属人格维度无效');return dimension;
}
export function validatePartnerPersonaProfile(value:unknown):asserts value is PartnerPersonaProfile{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('参数人格配置无效');
  const profile=value as PartnerPersonaProfile;
  if(profile.formatVersion!=='2026-11-05'||['definitionId','definitionVersion','identityCore'].some(key=>typeof (profile as unknown as Record<string,unknown>)[key]!=='string'||!(profile as unknown as Record<string,string>)[key].trim()))throw Error('参数人格定义版本或身份无效');
  if(profile.proseParts!==undefined&&(!Array.isArray(profile.proseParts)||profile.proseParts.some(part=>!part||!Object.values(dimensionKeys).includes(part.dimension)||typeof part.text!=='string'||!part.text.trim()||part.prefix!==undefined&&typeof part.prefix!=='string')||profile.proseParts.map(part=>(part.prefix??'')+part.text).join('')!==profile.identityCore))throw Error('人格维度与人物原稿不一致');
  if(!profile.parameterDefinitions||typeof profile.parameterDefinitions!=='object'||Array.isArray(profile.parameterDefinitions)||!profile.parameterValues||typeof profile.parameterValues!=='object'||Array.isArray(profile.parameterValues))throw Error('参数人格目录与当前值无效');
  const keys=Object.keys(profile.parameterDefinitions);if(!keys.length||Object.keys(profile.parameterValues).length!==keys.length||Object.keys(profile.parameterValues).some(key=>!Object.hasOwn(profile.parameterDefinitions,key)))throw Error('参数人格当前值须与定义逐项对应');
  if(profile.definitionId===READING_TASTES_PROFILE_ID&&(keys.length!==readingTasteKeys.length||profile.parameterDefinitions.tempo_preference?.type!=='enum'||profile.parameterDefinitions.trope_affinity?.type!=='string_list'||profile.parameterDefinitions.trope_aversion?.type!=='string_list'))throw Error('阅读口味须保存节奏偏好、偏爱与反感');
  for(const key of keys){
    const definition=profile.parameterDefinitions[key],current=profile.parameterValues[key];
    if(!definition||typeof definition.description!=='string'||!definition.description.trim()||definition.update_mode!=='slow_evolution_with_experience')throw Error('参数定义无效');
    profileParameterDimension(profile,key);
    if(definition.type==='integer_scale_1_to_5'){
      if(!definition.scale||Object.keys(definition.scale).length!==5||[1,2,3,4,5].some(level=>typeof definition.scale![String(level)]!=='string'||!definition.scale![String(level)].trim())||typeof current!=='number'||!Number.isInteger(current)||current<1||current>5)throw Error('人格标尺须有完整五档语义及1至5的整数当前值');
    }else if(definition.type==='enum'){
      if(!definition.options||!Object.keys(definition.options).length||Object.values(definition.options).some(text=>typeof text!=='string'||!text.trim())||typeof current!=='string'||!Object.hasOwn(definition.options,current))throw Error('人格枚举须采用已定义选项');
    }else if(definition.type==='string_list'){
      if(!Array.isArray(current)||current.length>100||current.some(tag=>typeof tag!=='string'||!tag.trim()||tag.length>4000)||new Set(current).size!==current.length)throw Error('人格偏好须为不重复的文字标签');
    }else throw Error('人格参数类型无效');
  }
}
/** Pure absolute-value update; callers enforce user/maintenance authority. */
export function updatePartnerPersonaProfile(profile:PartnerPersonaProfile,patch:Record<string,PartnerPersonaParameterValue>):PartnerPersonaProfile{
  validatePartnerPersonaProfile(profile);
  if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(key=>!Object.hasOwn(profile.parameterDefinitions,key)))throw Error('人格参数更新含未知项目');
  const next=structuredClone(profile);Object.assign(next.parameterValues,structuredClone(patch));validatePartnerPersonaProfile(next);return next;
}
/** Runtime sees only selected meanings, never the full scale or editorial notes. */
export function renderPartnerPersonaProfile(profile:PartnerPersonaProfile,overrides:PartnerPersonaParameters={},proseParts:readonly PersonaProsePart[]|undefined=profile.proseParts,renderOverride=(dimension:keyof PartnerPersonaParameters,value:string)=>value):string{
  validatePartnerPersonaProfile(profile);
  const sections=companionProseParts(profile);
  if(sections){
    const body=sections.map(part=>{
      const value=overrides[part.dimension];
      return (part.prefix??'')+(value?.trim()?renderOverride(part.dimension,value):part.text);
    }).join('');
    return body+'\n\n'+renderReadingTastes(profile);
  }
  let body=profile.identityCore;
  if(proseParts?.some(part=>overrides[part.dimension]?.trim())){
    let last=-1;body='';
    for(const [index,part] of proseParts.entries()){
      if(overrides[part.dimension]?.trim())continue;
      const separator=index===last+1?part.prefix??'':body?'\n\n':'';
      body+=separator+part.text;
      last=index;
    }
  }
  if(profile.definitionId===READING_TASTES_PROFILE_ID){
    if(overrides.interests?.trim())return body;
    return [body,renderReadingTastes(profile)].filter(Boolean).join('\n\n');
  }
  const replacedBackground=!!overrides.identityBackground?.trim();
  const parts=body&&(!replacedBackground||proseParts)?[`## ${replacedBackground?'人物特点':'身份与背景'}\n${body}`]:[];
  for(const [key,definition]of Object.entries(profile.parameterDefinitions)){
    if(overrides[profileParameterDimension(profile,key)]?.trim())continue;
    const value=profile.parameterValues[key];
    const meaning=definition.type==='integer_scale_1_to_5'?definition.scale![String(value)]:definition.type==='enum'?definition.options![value as string]:(value as string[]).join('、');
    parts.push(`### ${definition.description}\n${meaning}`);
  }
  return parts.join('\n\n');
}

function renderReadingTastes(profile:PartnerPersonaProfile):string{
  const tempo=profile.parameterDefinitions.tempo_preference.options![profile.parameterValues.tempo_preference as string];
  const affinity=profile.parameterValues.trope_affinity as string[],aversion=profile.parameterValues.trope_aversion as string[];
  return '## 阅读口味\n'+[tempo,affinity.length?`偏爱：${affinity.join('、')}。`:'',aversion.length?`反感：${aversion.join('、')}。`:''].filter(Boolean).join('\n');
}
