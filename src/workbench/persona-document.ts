import type {PartnerPersonaExample,PartnerPersonaParameters,PartnerPersonaParameterValue} from '../core/types.ts';
import {readerPersonaCopy} from './persona-reader-copy.ts';
import {t} from './i18n.ts';

type Dimension = keyof PartnerPersonaParameters;
const dimensions: readonly Dimension[] = ['identityBackground','values','thinking','interests','emotions','boundaries','expression'];
const tempoLabels: Record<string,string> = {fast_paced:'快节奏',balanced:'节奏适中',slow_burn:'慢热'};
export const personaScaleLabels: Record<string,{dimension:Dimension;label:string}> = {
  scene_visual_concreteness:{dimension:'thinking',label:'场景具象程度'},
  intuition_gambling_drive:{dimension:'thinking',label:'直觉押宝冲动'},
  tolerance_for_frustration:{dimension:'values',label:'憋屈耐受'},
  bias_protection_rate:{dimension:'values',label:'护短偏心'},
  emotional_reactivity:{dimension:'emotions',label:'情绪反应'},
  tsundere_softness:{dimension:'emotions',label:'嘴硬心软'},
  companion_attachment:{dimension:'boundaries',label:'同伴亲近'},
  spontaneous_sharing_urge:{dimension:'expression',label:'分享冲动'},
  forum_vernacular_resonance:{dimension:'expression',label:'论坛语感'},
  fun_novelty_hunger:{dimension:'interests',label:'新奇兴趣'},
};

type ReaderOptions = {
  templateId?:string; version?:string;
  customDimensions?:readonly Dimension[]; updatedDimensions?:readonly Dimension[];
  values?:Readonly<Record<string,PartnerPersonaParameterValue>>;
  examples?:readonly PartnerPersonaExample[];
  hasCustomText?:boolean;
  hasSavedPersona?:boolean;
};
export type ReaderProfile = ReturnType<typeof readerProfile>;

/** This view takes public copy and structured selections, never a model's role text. */
export function readerProfile({templateId,version,customDimensions=[],updatedDimensions=[],values={},examples=[],hasCustomText=false,hasSavedPersona=false}:ReaderOptions){
  const copy=templateId ? readerPersonaCopy(templateId,version) : undefined;
  const sections=dimensions.flatMap(dimension=>{
    const custom=customDimensions.includes(dimension),updated=updatedDimensions.includes(dimension);
    const facts:{label:string;value:string}[]=[];
    if(!custom){
      if(dimension==='interests'){
        const tempo=values.tempo_preference;
        if(typeof tempo==='string'&&Object.hasOwn(tempoLabels,tempo))facts.push({label:t('故事节奏'),value:t(tempoLabels[tempo])});
        for(const [key,label] of [['trope_affinity','偏爱的题材与元素'],['trope_aversion','反感的题材与元素']]){
          const tags=values[key];
          if(Array.isArray(tags)&&tags.length)facts.push({label:t(label),value:tags.join(t('、'))});
        }
      }
      for(const [key,scale] of Object.entries(personaScaleLabels)){
        if(scale.dimension===dimension&&typeof values[key]==='number')facts.push({label:t(scale.label),value:String(values[key])+' / 5'});
      }
    }
    const body=custom ? t('已使用你的自定义设定。') : updated ? (facts.length?'':t('这一项已随共读更新。')) : copy?.sections[dimension];
    return body||facts.length ? [{dimension,body,facts}] : [];
  });
  const revised=customDimensions.length>0||updatedDimensions.length>0||hasCustomText;
  const summary=revised ? sections.find(section=>section.body&&!customDimensions.includes(section.dimension)&&!updatedDimensions.includes(section.dimension))?.body : copy?.summary;
  // Samples are deliberate fictional dialogues. Their model-facing basis and source metadata stay out of this view.
  return {summary,sections,registered:Boolean(copy),personal:revised||(!copy&&hasSavedPersona),examples:examples.map(example=>({id:example.id,text:example.text,voice:example.basis.expression!==undefined}))};
}
