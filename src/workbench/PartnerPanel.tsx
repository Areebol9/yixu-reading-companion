import { modelEffortLabel, t, interfaceLanguage } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { WorkbenchClient, WorkbenchSnapshot } from './contract.ts';
import { getPartnerPersonaSnapshot, changedPersonaDimensions, getPartnerPersonaParameters, getPartnerPersonaVersionChoices, personaReadableText, previewPartnerPersonaAdoption } from '../core/partner-persona.ts';
import type { ModelParameterPatch, PartnerEmotion, PartnerMomentEdit, PartnerPersonaParameters, PartnerPersonaParameterValue, PartnerPersonaProfile } from '../core/types.ts';
import {partnerEmotionCategories,partnerEmotionIntensities} from '../core/partner-moment-state.ts';
import {READING_TASTES_PROFILE_ID,profileParameterDimension,updatePartnerPersonaProfile} from '../core/persona-profile.ts';
import { DEFAULT_PERSONA_TEMPLATE_ID, personaTemplates } from '../core/persona-templates.ts';
import { workbenchErrorLabel } from './copy.ts';
import { Dialog } from './components.tsx';
import { MarkdownMessage } from './MarkdownMessage.tsx';
import { personaScaleLabels, readerProfile, type ReaderProfile } from './persona-document.ts';
import { Icon } from './icons.tsx';
import { PartnerAvatar, avatarPresets } from './PartnerAvatar.tsx';
import { avatarCropBox, cropAvatar, initialAvatarCrop, loadAvatarImage } from './avatar-crop.ts';
import type { AvatarImage, AvatarCrop } from './avatar-crop.ts';
import { ModelParameterFields, modelParameterError } from './ModelParameterFields.tsx';
import type { ModelParameterValues } from './ModelParameterFields.tsx';

type PartnerTab = 'about' | 'relationship' | 'memories';
export type PartnerSection = 'about' | 'relationship' | 'model';
type MomentDraft = {valence:string;arousal:string;feeling:string;emotions:readonly PartnerEmotion[]|undefined};
type ProfileDraft = { name: string; userAddress: string; partnerAddress: string; relationshipRequests: string; backgroundPersona: boolean; limitAutomaticRequests: boolean; persona: Required<PartnerPersonaParameters>; personaParameterValues?:Record<string,PartnerPersonaParameterValue>;fixedPersona: Array<keyof PartnerPersonaParameters>; modelServiceId: string; modelParameters: ModelParameterValues; moment:MomentDraft };
const personaFields: { key: keyof PartnerPersonaParameters; label: string; hint: string }[] = [
  { key: 'identityBackground', get label(){return t("身份与背景");}, get hint(){return t("身份、来历与生活背景");} },
  { key: 'values', get label(){return t("价值观");}, get hint(){return t("在意的事情与判断原则");} },
  { key: 'thinking', get label(){return t("思考方式");}, get hint(){return t("观察、理解与分析事情的方式");} },
  { key: 'interests', get label(){return t("兴趣与偏好");}, get hint(){return t("阅读兴趣与个人偏好");} },
  { key: 'emotions', get label(){return t("情绪与反应");}, get hint(){return t("情绪倾向与回应方式");} },
  { key: 'boundaries', get label(){return t("相处边界");}, get hint(){return t("个人界限与相处分寸");} },
  { key: 'expression', get label(){return t("表达方式");}, get hint(){return t("语气、用词与交流习惯");} },
];
const tabLabels: { id: PartnerTab; label: string }[] = [{ id: 'about', get label(){return t("伙伴介绍");} }, { id: 'relationship', get label(){return t("相处方式");} }, { id: 'memories', get label(){return t("共同经历");} }];

export function PartnerPanel({ client, snapshot, initialSection, onClose }: { client: WorkbenchClient; snapshot: WorkbenchSnapshot; initialSection?: PartnerSection; onClose: () => void }) {
  const state = snapshot.app.state, partner = state.partners.find(item => item.id === state.partnerId);
  const profile = profileDraft(snapshot);
  const [draft, setDraft] = useState(profile), [tab, setTab] = useState<PartnerTab>(initialSection === 'model' ? 'relationship' : initialSection ?? 'about');
  const [templateMode, setTemplateMode] = useState<'create' | 'adopt' | 'update'>(), [templateId, setTemplateId] = useState(interfaceLanguage()==='en'?'yu-xiaoyu-en':DEFAULT_PERSONA_TEMPLATE_ID);
  const [previewVersion, setPreviewVersion] = useState<string>();
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [saving, setSaving] = useState(false), [switching, setSwitching] = useState(false);
  const [nextAction, setNextAction] = useState<{ action: () => void }>();
  const [image, setImage] = useState<AvatarImage>(), [crop, setCrop] = useState<AvatarCrop>(initialAvatarCrop), [decoding, setDecoding] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null), page = useRef<HTMLElement>(null), pickerSequence = useRef(0);
  const initialHeading = useRef<HTMLHeadingElement>(null);
  const close = useRef<() => void>(() => {}), mounted = useRef(true);
  const dirty = JSON.stringify(draft) !== JSON.stringify(profile);
  const busy = saving || decoding;
  const persona = partner ? getPartnerPersonaSnapshot(state, partner.id) : undefined;
  const savedVersion = partner?.personaVersionId ? state.partnerPersonaVersions?.find(version => version.id === partner.personaVersionId && version.partnerId === partner.id) : undefined;
  const availableServices = snapshot.services.filter(service => !service.binding && (service.scope === 'workbench' || !snapshot.services.some(other => other.id === service.id && other.scope === 'workbench')));
  const selectedModelService = draft.modelServiceId === 'bound' ? undefined : availableServices.find(service => service.id === draft.modelServiceId);
  const boundModelService = partner?.modelService;
  const parameterService = selectedModelService ?? boundModelService;
  const personaVersions = partner && getPartnerPersonaVersionChoices(state, partner.id);
  const currentTemplate = personaVersions?.templates.find(item => item.version === personaVersions.currentVersion);
  const hasVersionChoice = (personaVersions?.templates.length ?? 0) > 1;
  const previewTemplate = templateMode === 'update' ? personaVersions?.templates.find(item => item.version === previewVersion) ?? personaVersions?.templates[0] : undefined;
  const template = previewTemplate ?? personaTemplates.find(item => item.id === templateId) ?? personaTemplates[0];
  const alreadyAdopted = templateMode === 'update' && template.version === personaVersions?.currentVersion;
  const adoptionPreview = partner && !alreadyAdopted && (previewTemplate || templateMode === 'adopt')
    ? previewPartnerPersonaAdoption(state, partner.id, template.id, template.version)
    : undefined;
  const currentDocument = persona && readerProfile({
    templateId: savedVersion?.templateId, version: savedVersion?.templateVersion,
    customDimensions: configuredDimensions(getPartnerPersonaParameters(persona)),
    updatedDimensions: changedPersonaDimensions(savedVersion?.templateId, savedVersion?.templateVersion, persona.text, persona.profile),
    values: persona.profile?.parameterValues, examples: persona.adoptedExamples,
    hasCustomText: Boolean(persona.retainedUserText), hasSavedPersona: Boolean(persona.text.trim()),
  });
  const previewDocument = alreadyAdopted && currentDocument ? currentDocument : readerProfile({
    templateId: template.id, version: template.version,
    customDimensions: configuredDimensions(adoptionPreview?.parameters),
    updatedDimensions: adoptionPreview?.profile ? changedPersonaDimensions(template.id, template.version, '', adoptionPreview.profile) : [],
    values: (adoptionPreview?.profile ?? template.profile)?.parameterValues,
    examples: adoptionPreview ? adoptionPreview.adoptedExamples : template.adoptedExamples,
    hasCustomText: Boolean(adoptionPreview?.retainedUserText),
  });
  const privateText = persona?.retainedUserText || (!currentDocument?.registered ? persona?.text : undefined);
  const savedThemes = state.partnerThemes?.filter(item => item.partnerId === partner?.id) ?? [];
  const previousThemes = new Set(savedThemes.map(item => item.previousId).filter(Boolean));
  const themes = savedThemes.filter(item => !previousThemes.has(item.id) && !item.retired);
  const memories = state.memories.filter(item => item.partnerId === partner?.id && !item.forgotten && !item.invalidatedBy && !item.replacedBy && !item.historicalOnly);
  const assistantCounts=new Map((snapshot.app.conversationStatistics?.byBookPartner??[]).filter(item=>item.partnerId===partner?.id).map(item=>[item.bookId,item.assistantCount]));
  const books = state.books.map(book => ({ book, memories: memories.filter(item => item.bookId === book.id), assistantCount:assistantCounts.get(book.id)??0 })).filter(item => item.memories.length || item.assistantCount);
  const currentPartnerId = useRef(partner?.id);
  const previousProfile = useRef(profile);
  const partnerDrafts = useRef(new Map<string, { draft: ProfileDraft; profile: ProfileDraft }>());

  useEffect(() => {
    if (currentPartnerId.current === partner?.id) return;
    if (currentPartnerId.current) partnerDrafts.current.set(currentPartnerId.current, { draft, profile: previousProfile.current });
    currentPartnerId.current = partner?.id;
    previousProfile.current = profile;
    const cached = partner?.id ? partnerDrafts.current.get(partner.id) : undefined;
    setDraft(cached ? mergeProfileDraft(cached.draft, cached.profile, profile) : profile); setTemplateMode(undefined); setImage(undefined); setError(''); setNotice(''); setDecoding(false);
    pickerSequence.current++;
  }, [partner?.id]);
  useEffect(() => {
    const previous = previousProfile.current;
    previousProfile.current = profile;
    setDraft(current => mergeProfileDraft(current, previous, profile));
  }, [partner?.id, JSON.stringify(profile)]);
  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url); }, [image]);
  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement as HTMLElement | null;
    const target = initialHeading.current ?? page.current;
    target?.focus({ preventScroll: true });
    initialHeading.current?.scrollIntoView({ block: 'start', inline: 'nearest' });
    const key = (event: KeyboardEvent) => {
      if (Array.from(document.querySelectorAll('[role="dialog"]')).at(-1) !== page.current) return;
      if (event.key === 'Escape') { event.preventDefault(); close.current(); }
      if (event.key === 'Tab') {
        const controls = Array.from(page.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]):not([hidden]),textarea:not([disabled]),select:not([disabled]),summary,[tabindex="0"]') ?? []).filter(element => element.getClientRects().length);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && (document.activeElement === first || document.activeElement === page.current)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === page.current)) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { mounted.current = false; pickerSequence.current++; document.removeEventListener('keydown', key); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);

  function continueWith(action: () => void) { if (busy) return; if (dirty) setNextAction({ action }); else action(); }
  close.current = () => continueWith(onClose);
  async function run(action: () => Promise<unknown>, message: string, changePartner = false) {
    if (changePartner) setSwitching(true); else setSaving(true);
    setError(''); setNotice('');
    try { await action(); if (mounted.current) setNotice(message); return true; }
    catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : t("这次修改尚未保存，请重试。")); return false; }
    finally { if (mounted.current) { if (changePartner) setSwitching(false); else setSaving(false); } }
  }
  function applyTemplate() {
    const creating = templateMode === 'create';
    if (templateMode === 'update' && (!previewTemplate || alreadyAdopted)) return;
    void run(async () => {
      if (creating) {
        const id = await client.createPartner(template.id);
        await client.selectPartner(id);
      } else if (partner) await client.adoptPartnerPersona(partner.id, template.id, template.version);
      setTemplateMode(undefined);
      setTab('about');
    }, creating ? t('新伙伴已建立。') : template.versionLabel ? t('已采用「{0}」。',t(template.versionLabel)) : t('当前伙伴已采用所选人格。'), creating);
  }
  function openPersonaVersions() {
    if (!personaVersions) return;
    continueWith(() => {
      setPreviewVersion(currentTemplate?.version ?? personaVersions.templates[0].version);
      setTemplateMode('update');
    });
  }
  async function saveProfile() {
    if (!partner || !draft.name.trim()) { setError(t("请填写伙伴的显示名。")); return false; }
    if (draft.modelServiceId !== 'bound' && !selectedModelService) { setError(t("所选模型服务已发生变化，请刷新列表后重新选择。")); return false; }
    const cleaned: ProfileDraft = { ...draft, name: draft.name.trim(), userAddress: draft.userAddress.trim(), partnerAddress: draft.partnerAddress.trim(), relationshipRequests: draft.relationshipRequests.trim(), persona: { identityBackground: draft.persona.identityBackground.trim(), values: draft.persona.values.trim(), thinking: draft.persona.thinking.trim(), interests: draft.persona.interests.trim(), emotions: draft.persona.emotions.trim(), boundaries: draft.persona.boundaries.trim(), expression: draft.persona.expression.trim() } };
    const { name, modelServiceId, modelParameters, personaParameterValues, moment, ...preferences } = cleaned;
    const momentPatch:PartnerMomentEdit['patch']={};
    if(moment.valence!==profile.moment.valence)momentPatch.valence=moment.valence===''?null:Number(moment.valence);
    if(moment.arousal!==profile.moment.arousal)momentPatch.arousal=moment.arousal===''?null:Number(moment.arousal);
    if(typeof momentPatch.valence==='number'&&(!Number.isFinite(momentPatch.valence)||Math.abs(momentPatch.valence)>1)){
      setError(t("愉快程度请输入 −1 到 1 之间的数值。"));return false;
    }
    if((momentPatch.valence===null||momentPatch.arousal===null)&&!moment.valence&&!moment.arousal)momentPatch.state_justification=null;
    if(moment.feeling.trim()!==profile.moment.feeling.trim())momentPatch.feeling=moment.feeling.trim()||null;
    if(JSON.stringify(moment.emotions)!==JSON.stringify(profile.moment.emotions)){
      momentPatch.emotions=(moment.emotions??[]).map(({category,intensity,object,reason})=>({
        category,intensity,...(object?.trim()?{object:object.trim()}:{}),...(reason?.trim()?{reason:reason.trim()}:{}),
      }));
    }
    const personaPatch=Object.fromEntries(Object.entries(personaParameterValues??{}).filter(([key,value])=>JSON.stringify(value)!==JSON.stringify(profile.personaParameterValues?.[key])));
    if(persona?.profile&&Object.keys(personaPatch).length){try{updatePartnerPersonaProfile(persona.profile,personaPatch);}catch(error){setError(error instanceof Error?error.message:t('人格参数值无效'));return false;}}
    const parametersChanged = modelServiceId !== 'bound' || JSON.stringify(modelParameters) !== JSON.stringify(profile.modelParameters);
    if (parametersChanged && parameterService) { const parameterError = modelParameterError({ ...parameterService, effort: draft.modelParameters.effort }, draft.modelParameters); if (parameterError) { setError(parameterError); return false; } }
    const parameterPatch: ModelParameterPatch = { ...modelParameters, temperature: modelParameters.temperature ?? null, topP: modelParameters.topP ?? null };
    const saved = await run(() => client.updatePartnerProfile(partner.id, { name, preferences: { ...partner.preferences, ...preferences }, ...(Object.keys(momentPatch).length?{moment:{personaVersionId:partner.personaVersionId,patch:momentPatch}}:{}), ...(Object.keys(personaPatch).length?{personaParameterValues:personaPatch}:{}),...(modelServiceId !== 'bound' ? { modelServiceId } : {}), ...(parametersChanged ? { modelParameters: parameterPatch } : {}) }), t("相处设置已保存。"));
    if (saved) { const savedDraft = profileDraft(client.getSnapshot(), partner.id); setDraft(savedDraft); partnerDrafts.current.set(partner.id, { draft: savedDraft, profile: savedDraft }); }
    return saved;
  }
  async function chooseImage(file: File) {
    const sequence = ++pickerSequence.current;
    setDecoding(true); setError('');
    try {
      const selected = await loadAvatarImage(file);
      if (sequence !== pickerSequence.current || !mounted.current) { URL.revokeObjectURL(selected.url); return; }
      setImage(selected); setCrop({ ...initialAvatarCrop });
    } catch (error) { if (sequence === pickerSequence.current && mounted.current) setError(error instanceof Error ? error.message : t("图片无法打开，请重新选择。")); }
    finally { if (sequence === pickerSequence.current && mounted.current) setDecoding(false); }
  }
  async function saveImage() {
    if (!partner || !image) return;
    let dataUrl: string;
    try { dataUrl = cropAvatar(image, crop); } catch (error) { setError(error instanceof Error ? error.message : t("图片裁剪未完成，请重试。")); return; }
    if (await run(() => client.setPartnerAvatar(partner.id, dataUrl), t("头像已保存。"))) setImage(undefined);
  }
  const cropBox = image ? avatarCropBox(image, crop, 240) : undefined;

  return <section className="partner-page" role="dialog" aria-modal="true" aria-label={t("阅读伙伴")} tabIndex={-1} ref={page}>
    <header className="partner-page-header"><button className="btn btn-subtle partner-back" disabled={busy} onClick={() => continueWith(onClose)}><Icon name="arrow" size={17} />{t("返回阅读")}</button><span>{t("阅读伙伴")}</span></header>
    <div className="partner-page-layout">
      <aside className="partner-rail" aria-label={t("我的伙伴")}><h2>{t("我的伙伴")}</h2><div className="partner-list">{state.partners.map(item => <button key={item.id} className={`partner-list-item${item.id === partner?.id ? ' selected' : ''}`} disabled={busy || switching} aria-pressed={item.id === partner?.id} onClick={() => { if (item.id === partner?.id) { setTemplateMode(undefined); return; } continueWith(() => { void run(() => client.selectPartner(item.id), t("已切换伙伴。"), true); }); }}><PartnerAvatar client={client} avatar={item.avatar} name={item.name} size={39} /><span><strong>{item.name}</strong><small>{item.id === partner?.id ? t("当前伙伴") : t("切换到这位伙伴")}</small></span>{item.id === partner?.id && <Icon name="check" size={14} />}</button>)}</div><button className="btn btn-outline partner-new" disabled={busy || switching} onClick={() => continueWith(() => setTemplateMode('create'))}><Icon name="plus" size={15} />{t("认识新伙伴")}</button><p className="partner-rail-note">{t("可随时切回其他伙伴。")}</p></aside>
      <main className="partner-main">
        {switching && <p className="partner-feedback partner-switching" role="status"><Icon name="clock" size={15} />{t("正在保存共读并切换伙伴…")}</p>}{error && <div className="callout amber partner-feedback" role="alert">{workbenchErrorLabel(error)}</div>}{notice && <p className="partner-feedback partner-success" role="status"><Icon name="check" size={15} />{notice}</p>}
        {templateMode ? <>
          <div className="partner-section-heading"><div><h1>{templateMode === 'update' ? (hasVersionChoice ? t('人格版本') : t('预览新版人格')) : t('从一份完整介绍开始')}</h1><p>{templateMode === 'create' ? t('选定人格后会创建一位新伙伴。') : hasVersionChoice ? t('采用后，这位伙伴会带着已有经历按所选版本继续。可在此切回其他版本。') : t('采用后，这位伙伴会带着已有经历按所选人格继续。')}</p></div><button className="text-action" disabled={busy} onClick={() => setTemplateMode(undefined)}>{t('返回当前伙伴')}<Icon name="chevron" size={12} /></button></div>
          {templateMode === 'update' && hasVersionChoice && <div className="persona-choices" aria-label={t('人格版本')}>
            {personaVersions?.templates.map(item => <button key={item.version} className={`persona-choice${template.version === item.version ? ' selected' : ''}`} aria-pressed={template.version === item.version} disabled={busy} onClick={() => setPreviewVersion(item.version)}>
              <strong>{t(item.versionLabel ?? item.version)}</strong>
              {item.version === personaVersions.currentVersion && <small>{t('当前使用')}</small>}
              {template.version === item.version && <Icon name="check" size={15} />}
            </button>)}
          </div>}
          {templateMode !== 'update' && <div className="persona-choices" aria-label={t('初始人格')}>{[...personaTemplates].sort((a,b)=>interfaceLanguage()==='en'?Number(b.id==='yu-xiaoyu-en')-Number(a.id==='yu-xiaoyu-en'):0).map(item => <button key={item.id} className={`persona-choice${templateId === item.id ? ' selected' : ''}`} aria-pressed={templateId === item.id} disabled={busy} onClick={() => setTemplateId(item.id)}><PartnerAvatar client={client} avatar={item.avatar} name={item.name} size={46} /><strong>{t(item.name)}</strong><small>{item.id==='yu-xiaoyu-en'?'English':t('中文人格')}</small>{item.id === (interfaceLanguage()==='en'?'yu-xiaoyu-en':DEFAULT_PERSONA_TEMPLATE_ID) && <small>{t('默认初始人格')}</small>}{templateId === item.id && <Icon name="check" size={15} />}</button>)}</div>}
          <section className="partner-card persona-introduction">
            <div className="partner-card-heading"><div><h2>{templateMode === 'update' ? partner?.name : t(template.name)}</h2><p>{template.versionLabel ? t(template.versionLabel) : templateMode === 'update' ? t('新版人格') : t('初始人格')}</p></div></div>
            {previewDocument.summary && <p className="partner-persona-summary">{previewDocument.summary}</p>}
            <FullPersona key={`${template.id}:${template.version}`} document={previewDocument} expanded={templateMode === 'update'} />
            {adoptionPreview && !alreadyAdopted && <PersonaInheritance preview={adoptionPreview} />}
            {alreadyAdopted ? <p className="form-hint">{t('正在使用此版本')}</p> : <button className="btn btn-primary" disabled={busy || switching || !partner && templateMode !== 'create'} onClick={applyTemplate}>{templateMode === 'update' ? (hasVersionChoice ? t('采用此版本') : t('采用新版人格')) : templateMode === 'adopt' ? t('当前伙伴采用这个人格') : t('选择{0}',t(template.name))}<Icon name="arrow" size={15} /></button>}
          </section>
        </> : partner ? <>
          <div className="partner-hero"><PartnerAvatar client={client} avatar={partner.avatar} name={partner.name} size={82} /><div><p className="partner-eyebrow">{t("当前阅读伙伴")}</p><h1>{partner.name}</h1><p>{currentDocument?.summary ?? (currentDocument?.personal ? t('这位伙伴使用自定义设定。') : t("为这位伙伴选择人格，或先设置彼此的称呼。"))}</p></div></div>
          <nav className="partner-tabs" aria-label={t("伙伴资料")}>{tabLabels.map(item => <button key={item.id} className={tab === item.id ? 'selected' : ''} aria-current={tab === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}>{item.label}</button>)}</nav>
          {tab === 'about' && <>
            <section className="partner-card persona-introduction"><div className="partner-card-heading"><div><h2 ref={initialSection === 'about' ? initialHeading : undefined} tabIndex={initialSection === 'about' ? -1 : undefined}>{t("认识")}{partner.name}</h2><p>{t("在「相处方式」中修改设定。")}</p>{currentTemplate?.versionLabel && <p>{t('当前使用「{0}」',t(currentTemplate.versionLabel))}</p>}</div>{personaVersions ? <button className="btn btn-outline btn-small" disabled={busy} onClick={openPersonaVersions}>{hasVersionChoice ? t('查看人格版本') : t('预览新版人格')}<Icon name="chevron" size={13} /></button> : !persona?.personaVersionId && <button className="btn btn-outline btn-small" disabled={busy} onClick={() => continueWith(() => setTemplateMode('adopt'))}>{t('选择初始人格')}<Icon name="chevron" size={13} /></button>}</div>{currentDocument && (currentDocument.sections.length > 0 || currentDocument.examples.length > 0 || currentDocument.personal) ? <FullPersona key={partner.id} document={currentDocument} /> : <div className="partner-empty"><Icon name="leaf" size={27} /><h3>{t("从初始人格认识彼此")}</h3><p>{t("选择并采用一份完整人格后，会在这里展示这位伙伴的介绍。")}</p></div>}</section>
            <p className="partner-section-note">{t("这里介绍角色设定。「共同经历」记录实际共读和交流。")}</p>
          </>}
          {tab === 'relationship' && <>
            <PartnerMomentFields headingRef={initialSection === 'relationship' ? initialHeading : undefined} draft={draft.moment} disabled={busy} onChange={moment=>setDraft(previous=>({...previous,moment}))} />
            <section className="partner-card partner-model-card"><div className="partner-card-heading"><div><h2 ref={initialSection === 'model' ? initialHeading : undefined} tabIndex={initialSection === 'model' ? -1 : undefined}>{t("聊天模型")}</h2><p>{t("保存后用于这位伙伴接下来的聊天。后台整理模型可在「设置」里选择。")}</p></div><button className="text-action" disabled={busy} onClick={() => { setError(''); void client.refreshServices().catch(error => setError(error instanceof Error ? error.message : t("模型服务列表刷新失败，请重试。"))); }}>{t("刷新服务列表")}<Icon name="history" size={12} /></button></div>
              {boundModelService ? <div className="partner-bound-model"><span>{t("当前聊天模型")}</span><strong>{boundModelService.model}{boundModelService.effort && ' · ' + t("思考强度：{0}", modelEffortLabel(boundModelService.effort))}</strong><small>{boundModelService.name || boundModelService.model}</small></div> : <p className="form-hint partner-unbound-model">{t("请选择这位伙伴的聊天模型，再保存。")}</p>}
              <label className="form-field"><span>{t("选择模型服务")}</span><select value={draft.modelServiceId} disabled={busy || !availableServices.length} onChange={event => { const id = event.target.value, service = id === 'bound' ? boundModelService : availableServices.find(item => item.id === id); setDraft(previous => ({ ...previous, modelServiceId: id, modelParameters: parametersForService(service, snapshot) })); }}><option value="bound">{boundModelService ? t("沿用当前服务") : t("请选择模型服务")}</option>{draft.modelServiceId !== 'bound' && !selectedModelService && <option value={draft.modelServiceId} disabled>{t("所选服务已变化，请重新选择")}</option>}{availableServices.map(service => <option key={`${service.scope}:${service.id}`} value={service.id}>{service.name && service.name !== service.model ? service.name + ' · ' : ''}{service.model} · {t("思考强度：{0}", modelEffortLabel(service.effort ?? 'high'))} · {service.hasKey ? t("已配置") : t("需要配置")}</option>)}</select></label>
              {selectedModelService && <p className="form-hint partner-model-selection" role="status">{t("保存后使用 {0}，思考强度为{1}。", selectedModelService.model, modelEffortLabel(draft.modelParameters.effort))}</p>}
              {!availableServices.length && <p className="form-hint">{t("先在「设置」里添加服务，再回这里刷新列表。")}</p>}
              {parameterService && <details className="partner-model-parameters"><summary>{t("模型参数")}<Icon name="chevron" size={14} /></summary><ModelParameterFields service={{ ...parameterService, effort: draft.modelParameters.effort }} values={draft.modelParameters} disabled={busy} onChange={modelParameters => setDraft(previous => ({ ...previous, modelParameters }))} /></details>}
            </section>
            <section className="partner-card"><div className="partner-card-heading"><div><h2>{t("头像与称呼")}</h2><p>{t("头像选定即保存。称呼随相处设置保存。")}</p></div></div><div className="partner-avatar-editor"><PartnerAvatar client={client} avatar={partner.avatar} name={draft.name || partner.name} size={76} /><div className="partner-avatar-options"><div className="avatar-presets" aria-label={t("预设头像")}>{avatarPresets.map(item => <button key={item.id} className={`avatar-preset${partner.avatar?.kind === 'preset' && partner.avatar.id === item.id ? ' selected' : ''}`} aria-label={t("使用{0}头像",item.label)} title={item.label} aria-pressed={partner.avatar?.kind === 'preset' && partner.avatar.id === item.id} disabled={busy} onClick={() => { void run(() => client.updatePartnerProfile(partner.id, { avatar: { kind: 'preset', id: item.id } }), t("头像已保存。")); }}><PartnerAvatar client={client} avatar={{ kind: 'preset', id: item.id }} name={draft.name || partner.name} size={39} /></button>)}</div><button className="text-action" disabled={busy} onClick={() => fileInput.current?.click()}>{decoding ? t("正在打开图片…") : t("上传并裁剪头像")}<Icon name="chevron" size={12} /></button><input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void chooseImage(file); }} /></div></div>
            <label className="form-field"><span>{t("伙伴显示名")}</span><input disabled={busy} value={draft.name} maxLength={100} onChange={event => setDraft(previous => ({ ...previous, name: event.target.value }))} /></label><div className="form-grid"><label className="form-field"><span>{t("伙伴怎样称呼你")}</span><input disabled={busy} value={draft.userAddress} maxLength={100} onChange={event => setDraft(previous => ({ ...previous, userAddress: event.target.value }))} placeholder={t("选填，按你的习惯设置")} /></label><label className="form-field"><span>{t("你怎样称呼伙伴")}</span><input disabled={busy} value={draft.partnerAddress} maxLength={100} onChange={event => setDraft(previous => ({ ...previous, partnerAddress: event.target.value }))} placeholder={t("选填，例如昵称")} /></label></div></section>
            <section className="partner-card"><div className="partner-card-heading"><div><h2>{t("相处要求")}</h2></div></div><label className="form-field"><span>{t("写下你希望怎样相处")}</span><textarea disabled={busy} value={draft.relationshipRequests} rows={5} maxLength={4000} onChange={event => setDraft(previous => ({ ...previous, relationshipRequests: event.target.value }))} placeholder={t("可以随时补充或修改")} /></label></section>
            <section className="partner-card"><div className="partner-background-setting"><div><label htmlFor="partner-limit-automatic">{t("减少自动用量")}</label><p>{t("合并相近的自动处理可节省用量，也可能错过短暂细节。主动提问和邀请回复照常。")}</p></div><button id="partner-limit-automatic" className="switch" type="button" role="switch" aria-label={t("减少自动用量")} aria-checked={draft.limitAutomaticRequests} disabled={busy} onClick={() => setDraft(previous => ({ ...previous, limitAutomaticRequests: !previous.limitAutomaticRequests }))}><span /></button></div></section>
            <details className="partner-card partner-advanced" key={partner.id}>
              <summary><span><strong>{t("人格与后台整理")}</strong></span><Icon name="chevron" size={16} /></summary>
              <div className="partner-advanced-content">
                <div className="partner-background-setting"><div><label htmlFor="partner-background-persona">{t("后台整理使用伙伴人格")}</label><p>{t("开启后，后台会参考人格，并可依据真实共读经历更新未锁定的倾向。聊天始终使用所选人格。")}</p></div><button id="partner-background-persona" className="switch" type="button" role="switch" aria-label={t("后台整理使用伙伴人格")} aria-checked={draft.backgroundPersona} disabled={busy} onClick={() => setDraft(previous => ({ ...previous, backgroundPersona: !previous.backgroundPersona }))}><span /></button></div>
                {persona?.profile&&draft.personaParameterValues&&<PersonaParameterFields profile={persona.profile} values={draft.personaParameterValues} overrides={draft.persona} fixed={draft.fixedPersona} disabled={busy} onChange={(key,value)=>setDraft(previous=>({...previous,personaParameterValues:{...previous.personaParameterValues,[key]:value}}))}/>}
                {privateText && <details className="partner-persona-details"><summary>{t('已保存的自定义原文')}<Icon name="chevron" size={14} /></summary><PersonaText text={privateText} /></details>}
                <p className="form-hint partner-persona-hint">{t("留空沿用原设定。保存文字会形成新版本。勾选「长期保持」可锁定该项。")}{persona?.profile&&t('有文字时优先使用文字。清空文字后恢复使用已保存的参数。')}</p>
                <div className="partner-persona-fields">{personaFields.map(field => <div className="partner-persona-dimension" key={field.key}><div className="partner-persona-dimension-heading"><label htmlFor={`partner-persona-${field.key}`}>{field.label}</label>{field.key==='identityBackground'?<small>{t("仅由你修改")}</small>:<label className="check-choice"><input type="checkbox" disabled={busy} checked={draft.fixedPersona.includes(field.key)} onChange={event => { const checked = event.target.checked; setDraft(previous => ({ ...previous, fixedPersona: personaFields.filter(item => item.key === field.key ? checked : previous.fixedPersona.includes(item.key)).map(item => item.key) })); }} />{t("长期保持")}</label>}</div><textarea id={`partner-persona-${field.key}`} aria-label={field.label} disabled={busy} value={draft.persona[field.key]} rows={3} maxLength={4000} onChange={event => setDraft(previous => ({ ...previous, persona: { ...previous.persona, [field.key]: event.target.value } }))} placeholder={t("选填：{0}",field.hint)} /></div>)}</div>
              </div>
            </details>
            <div className="partner-save-row"><small>{dirty ? t("有修改等待保存") : t("相处设置已保存")}</small><button className="btn btn-primary" disabled={busy || !dirty || !draft.name.trim()} onClick={() => void saveProfile()}><Icon name="check" size={15} />{saving ? t("保存中…") : t("保存相处设置")}</button></div>
          </>}
          {tab === 'memories' && <>
            <section className="partner-card"><div className="partner-card-heading"><div><h2>{t("实际经历")}</h2></div></div>{books.length ? <div className="partner-experience-list">{books.map(item => <article key={item.book.id}><span className="partner-book-icon"><Icon name="book" size={20} /></span><div><h3>{item.book.title}</h3><p>{[item.memories.length ? t("{0} 份已保存理解",item.memories.length) : '', item.assistantCount ? t("{0} 条实际回复",item.assistantCount) : ''].filter(Boolean).join(' · ')}</p></div></article>)}</div> : <div className="partner-empty"><Icon name="book" size={27} /><h3>{t("共同经历从共读开始")}</h3></div>}</section>
            <section className="partner-card"><div className="partner-card-heading"><div><h2>{t("个人主题")}</h2><p>{t("伙伴从共读和交流中形成的体会。")}</p></div></div>{themes.length ? <div className="partner-theme-list">{themes.map(theme => <details key={theme.id}><summary><span>{theme.title}</span><Icon name="chevron" size={14} /></summary><p>{theme.summary}</p><PersonaText text={theme.text} /></details>)}</div> : <div className="partner-empty"><Icon name="leaf" size={27} /><h3>{t("体会会随经历慢慢积累")}</h3></div>}</section>
          </>}
        </> : <div className="partner-empty"><h1>{t("选择一位阅读伙伴")}</h1><button className="btn btn-primary" onClick={() => setTemplateMode('create')}>{t("认识新伙伴")}</button></div>}
      </main>
    </div>
    {nextAction && <Dialog title={t("保存相处设置")} onClose={() => setNextAction(undefined)}><p className="form-hint">{t("要保存这次修改吗？")}</p>{error && <p className="callout amber" role="alert">{workbenchErrorLabel(error)}</p>}<div className="dialog-actions"><button className="btn btn-subtle" disabled={busy} onClick={() => setNextAction(undefined)}>{t("继续编辑")}</button><button className="btn btn-outline" disabled={busy} onClick={() => { const next = nextAction.action; setDraft(profile); setNextAction(undefined); next(); }}>{t("放弃修改并继续")}</button><button className="btn btn-primary" disabled={busy || !draft.name.trim()} onClick={() => { void (async () => { if (await saveProfile()) { const next = nextAction.action; setNextAction(undefined); next(); } })(); }}>{t("保存并继续")}</button></div></Dialog>}
    {image && cropBox && <Dialog title={t("裁剪头像")} onClose={() => { if (!saving) setImage(undefined); }}><p className="form-hint">{t("调整缩放与位置，圆形区域就是头像效果。")}</p><div className="avatar-crop-preview"><img src={image.url} alt={t("头像裁剪预览")} draggable={false} style={cropBox} /></div><label className="avatar-crop-control"><span>{t("缩放")}</span><input type="range" min="1" max="3" step="0.01" value={crop.zoom} disabled={saving} onChange={event => setCrop(previous => ({ ...previous, zoom: Number(event.target.value) }))} /></label><label className="avatar-crop-control"><span>{t("左右位置")}</span><input type="range" min="0" max="100" step="1" value={crop.x} disabled={saving} onChange={event => setCrop(previous => ({ ...previous, x: Number(event.target.value) }))} /></label><label className="avatar-crop-control"><span>{t("上下位置")}</span><input type="range" min="0" max="100" step="1" value={crop.y} disabled={saving} onChange={event => setCrop(previous => ({ ...previous, y: Number(event.target.value) }))} /></label>{error && <p className="callout amber" role="alert">{workbenchErrorLabel(error)}</p>}<div className="dialog-actions"><button className="btn btn-outline" disabled={saving} onClick={() => setImage(undefined)}>{t("取消")}</button><button className="btn btn-primary" disabled={saving} onClick={() => void saveImage()}>{saving ? t("保存中…") : t("使用这张头像")}</button></div></Dialog>}
  </section>;
}

function mergeProfileDraft(draft: ProfileDraft, previous: ProfileDraft, current: ProfileDraft): ProfileDraft {
  const merge = <T extends object>(editing: T, before: T, saved: T): T => Object.fromEntries(Object.keys(saved).map(key => {
    const field = key as keyof T;
    return [key, JSON.stringify(editing[field]) === JSON.stringify(before[field]) ? saved[field] : editing[field]];
  })) as T;
  return { ...merge(draft, previous, current), moment:merge(draft.moment,previous.moment,current.moment), persona: merge(draft.persona, previous.persona, current.persona),...(draft.personaParameterValues&&previous.personaParameterValues&&current.personaParameterValues?{personaParameterValues:merge(draft.personaParameterValues,previous.personaParameterValues,current.personaParameterValues)}:{}),modelParameters: draft.modelServiceId === 'bound' ? merge(draft.modelParameters, previous.modelParameters, current.modelParameters) : draft.modelParameters };
}

function parametersForService(service: { effort?: ModelParameterValues['effort']; maxOutput?: number; contextLimit?: number; temperature?: number; topP?: number } | undefined, snapshot: WorkbenchSnapshot): ModelParameterValues {
  return { effort: service?.effort ?? snapshot.settings.effort, maxOutput: service?.maxOutput ?? snapshot.settings.maxOutput, contextLimit: service?.contextLimit ?? snapshot.settings.contextLimit, temperature: service?.temperature, topP: service?.topP };
}
function profileDraft(snapshot: WorkbenchSnapshot, partnerId = snapshot.app.state.partnerId): ProfileDraft {
  const state = snapshot.app.state, partner = state.partners.find(item => item.id === partnerId);
  const persona: PartnerPersonaParameters = partner ? getPartnerPersonaParameters(getPartnerPersonaSnapshot(state, partner.id)) : {};
  const moment=partner?.momentState?.values;
  return { name: partner?.name ?? '', userAddress: partner?.preferences?.userAddress ?? '', partnerAddress: partner?.preferences?.partnerAddress ?? '', relationshipRequests: partner?.preferences?.relationshipRequests ?? '', backgroundPersona: partner?.preferences?.backgroundPersona === true, limitAutomaticRequests: partner?.preferences?.limitAutomaticRequests !== false,
    personaParameterValues:partner?getPartnerPersonaSnapshot(state,partner.id).profile?.parameterValues:undefined,
    moment:{valence:String(moment?.valence?.value??''),arousal:String(moment?.arousal?.value??''),feeling:moment?.feeling?.text??'',emotions:moment?.emotions?.emotions},
    persona: { identityBackground: persona.identityBackground ?? '', values: persona.values ?? '', thinking: persona.thinking ?? '', interests: persona.interests ?? '', emotions: persona.emotions ?? '', boundaries: persona.boundaries ?? '', expression: persona.expression ?? '' },
    fixedPersona: personaFields.filter(field => partner?.preferences?.fixedPersona?.includes(field.key)).map(field => field.key), modelServiceId: 'bound', modelParameters: parametersForService(partner?.modelService, snapshot) };
}

function PartnerMomentFields({ draft, disabled, onChange, headingRef }: { draft: MomentDraft; disabled: boolean; onChange: (draft: MomentDraft) => void; headingRef?: Ref<HTMLHeadingElement> }) {
  const language=interfaceLanguage()==='en'?'en':'zh',emotions=draft.emotions??[];
  const replace=(index:number,change:Partial<PartnerEmotion>)=>onChange({
    ...draft,emotions:emotions.map((emotion,i)=>i===index?{...emotion,...change}:emotion),
  });
  return <section className="partner-card">
    <div className="partner-card-heading"><div><h2 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{t("当前心情")}</h2><p>{t("保存后用于接下来的阅读和聊天。")}</p></div></div>
    <div className="form-grid">
      <label className="form-field">
        <span>{t("愉快程度")}</span>
        <input type="number" min={-1} max={1} step="any" placeholder={t("未记录")} value={draft.valence} disabled={disabled} onChange={event=>onChange({...draft,valence:event.target.value})} />
        <small className="form-hint">{t("−1 低落，0 中性，1 愉快")}</small>
      </label>
      <label className="form-field">
        <span>{t("精神活跃程度")}</span>
        <select value={draft.arousal} disabled={disabled} onChange={event=>onChange({...draft,arousal:event.target.value})}>
          <option value="">{t("未记录")}</option>
          {['很平静','偏平静','适中','偏活跃','很活跃'].map((label,index)=><option key={label} value={index+1}>{index+1} · {t(label)}</option>)}
        </select>
      </label>
    </div>
    <div className="partner-moment-emotions">
      <div className="partner-persona-dimension-heading">
        <h3>{t("此刻的感受")}</h3>
        <button type="button" className="btn btn-outline btn-small" disabled={disabled} onClick={()=>onChange({...draft,emotions:[...emotions,{category:'joy',intensity:'clear'}]})}>{t("添加感受")}</button>
      </div>
      {emotions.map((emotion,index)=><fieldset className="partner-moment-emotion" key={index} disabled={disabled}>
        <legend>{partnerEmotionCategories[emotion.category][language]}</legend>
        <div className="form-grid">
          <label className="form-field"><span>{t("感受类别")}</span><select value={emotion.category} onChange={event=>replace(index,{category:event.target.value as PartnerEmotion['category']})}>
            {Object.entries(partnerEmotionCategories).map(([id,label])=><option value={id} key={id}>{label[language]}</option>)}
          </select></label>
          <label className="form-field"><span>{t("程度")}</span><select value={emotion.intensity} onChange={event=>replace(index,{intensity:event.target.value as PartnerEmotion['intensity']})}>
            {Object.entries(partnerEmotionIntensities).map(([id,label])=><option value={id} key={id}>{label[language]}</option>)}
          </select></label>
          <label className="form-field"><span>{t("感受的对象（选填）")}</span><input value={emotion.object??''} maxLength={8000} onChange={event=>replace(index,{object:event.target.value||undefined})} /></label>
          <label className="form-field"><span>{t("来由（选填）")}</span><input value={emotion.reason??''} maxLength={8000} onChange={event=>replace(index,{reason:event.target.value||undefined})} /></label>
        </div>
        <button type="button" className="text-action" onClick={()=>onChange({...draft,emotions:emotions.filter((_,i)=>i!==index)})}>{t("移除这项感受")}</button>
      </fieldset>)}
      {!emotions.length&&<p className="form-hint">{draft.emotions===undefined?t("尚未记录此刻的感受"):t("此前的感受已结束")}</p>}
      <label className="form-field partner-moment-feeling"><span>{t("补充感受（选填）")}</span><textarea value={draft.feeling} rows={2} maxLength={8000} disabled={disabled} onChange={event=>onChange({...draft,feeling:event.target.value})} /></label>
    </div>
  </section>;
}

const tasteParameterLabels: Record<string,string> = {tempo_preference:'节奏偏好',trope_affinity:'偏爱题材',trope_aversion:'反感题材'};
function PersonaTagInput({id,label,disabled,value,onChange}:{id:string;label:string;disabled:boolean;value:string[];onChange:(tags:string[])=>void}){
  const parse=(text:string)=>text.split('\n').map(tag=>tag.trim()).filter(Boolean),[text,setText]=useState(value.join('\n'));
  useEffect(()=>setText(current=>JSON.stringify(parse(current))===JSON.stringify(value)?current:value.join('\n')),[JSON.stringify(value)]);
  return <textarea id={id} aria-label={label} disabled={disabled} rows={3} value={text} onChange={event=>{setText(event.target.value);onChange(parse(event.target.value));}} placeholder={t('每行一个题材标签；清空可移除所有标签')}/>;
}
function readingTasteLabel(key:string, fallback:string):string{
  switch(key){
    case 'tempo_preference': return t('故事节奏');
    case 'trope_affinity': return t('偏爱的题材与元素');
    case 'trope_aversion': return t('反感的题材与元素');
    default: return fallback;
  }
}
function PersonaInheritance({preview}:{preview:ReturnType<typeof previewPartnerPersonaAdoption>}){
  const {parameters,retiredParameters}=preview;
  const savedText=personaFields.filter(field=>parameters[field.key]);
  return <section className="partner-persona-details" aria-label={t('采用后继承的内容')}>
    <h3>{t('采用后继承的内容')}</h3>
    <p className="form-hint">{t('显示名、称呼、模型、共同经历和成长设置随这位伙伴保留。')}</p>
    {savedText.length>0&&<p>{t('沿用自定义设定的栏目：{0}',savedText.map(({label})=>label).join(t('、')))}</p>}
    {retiredParameters.length>0&&<><h3>{t('保存在旧人格版本中的修改')}</h3><ul>{retiredParameters.map(({key,label,value})=><li key={key}>{label} · {typeof value==='number'?t('{0} 档',value):String(value)}</li>)}</ul></>}
  </section>;
}
function PersonaParameterFields({profile,values,overrides,fixed,disabled,onChange}:{profile:PartnerPersonaProfile;values:Record<string,PartnerPersonaParameterValue>;overrides:PartnerPersonaParameters;fixed:Array<keyof PartnerPersonaParameters>;disabled:boolean;onChange:(key:string,value:PartnerPersonaParameterValue)=>void}){
  const tastes=profile.definitionId===READING_TASTES_PROFILE_ID;
  const title=tastes?t('阅读口味'):t('人格参数');
  return <section className="partner-parameter-settings" aria-label={title}><h3>{title}</h3>{!tastes&&<p className="form-hint">{t('档位代表倾向的程度，保存后用于后续交流。')}</p>}<div className="partner-persona-fields">{Object.entries(profile.parameterDefinitions).map(([key,definition])=>{
    const value=values[key],dimension=profileParameterDimension(profile,key),override=overrides[dimension]?.trim(),label=tastes?readingTasteLabel(key,definition.description):t(personaScaleLabels[key]?.label??tasteParameterLabels[key]??definition.description),controlId=`partner-parameter-${key}`;
    const meaning=definition.type==='integer_scale_1_to_5'?definition.scale?.[String(value)]:definition.type==='enum'?definition.options?.[String(value)]:undefined;
    return <div className="partner-persona-dimension partner-parameter-field" key={key}><div className="partner-persona-dimension-heading"><label htmlFor={controlId}>{label}</label>{fixed.includes(dimension)&&<small>{t('长期保持')}</small>}</div><p className="form-hint">{definition.description}</p>{definition.type==='integer_scale_1_to_5'?<select id={controlId} aria-label={label} disabled={disabled} value={String(value)} onChange={event=>onChange(key,Number(event.target.value))}>{[1,2,3,4,5].map(level=><option key={level} value={level}>{t('{0} 档',level)} · {definition.scale?.[String(level)]}</option>)}</select>:definition.type==='enum'?<select id={controlId} aria-label={label} disabled={disabled} value={String(value)} onChange={event=>onChange(key,event.target.value)}>{Object.entries(definition.options??{}).map(([option,text])=><option key={option} value={option}>{text}</option>)}</select>:<PersonaTagInput id={controlId} label={label} disabled={disabled} value={Array.isArray(value)?value:[]} onChange={tags=>onChange(key,tags)}/>}<p className="partner-parameter-meaning">{meaning}</p>{override&&<p className="partner-parameter-override">{t('清空「{0}」中的文字后，此处参数才生效。',personaFields.find(field=>field.key===dimension)?.label??'')}</p>}</div>;
  })}</div></section>;
}

function configuredDimensions(parameters?: PartnerPersonaParameters) {
  return personaFields.filter(field => parameters?.[field.key]?.trim()).map(field => field.key);
}

function FullPersona({document, expanded}: {document: ReaderProfile; expanded?: boolean}) {
  const voice = document.examples.filter(example => example.voice);
  const behavior = document.examples.filter(example => !example.voice);
  const groups = [{label: t('口吻示例'), items: voice}, {label: t('行为示例'), items: behavior}];
  return <details className="partner-persona-details" open={expanded || undefined}>
    <summary>{t('查看完整人格')}<Icon name="chevron" size={14} /></summary>
    <div className="persona-prose persona-document">
      {document.sections.map(({dimension, body, facts}) => <section key={dimension}>
        <h3>{personaFields.find(field => field.key === dimension)?.label}</h3>
        {body && <p>{body}</p>}
        {facts.length>0 && <dl className="reader-persona-facts">{facts.map(({label,value})=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      </section>)}
      {document.personal && <p className="form-hint">{t('自定义设定可在「相处方式」中查看。')}</p>}
      {groups.filter(group => group.items.length > 0).map(({label, items}) =>
        <section key={label}><h3>{label}</h3>
          {items.map(example => <div className="persona-example" key={example.id}><MarkdownMessage text={example.text} /></div>)}
        </section>
      )}
    </div>
  </details>;
}

function PersonaText({ text }: { text: string }) {
  const sections = personaReadableText(text).split(/(^#{1,6} .+$)/m).flatMap(section => /^#{1,6}\s/.test(section) ? [section] : section.split(/\n\s*\n/)).map(section => section.trim()).filter(Boolean);
  return <div className="persona-prose">{sections.map((paragraph, index) => /^#{1,6}\s/.test(paragraph) ? <h3 key={index}>{paragraph.replace(/^#{1,6}\s+/, '')}</h3> : <p key={index}>{paragraph}</p>)}</div>;
}
