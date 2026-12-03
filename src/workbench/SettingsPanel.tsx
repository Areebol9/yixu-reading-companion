import { modelEffortLabel, t } from './i18n.ts';
import type { InterfaceLanguage } from './i18n.ts';
import {tokensFromWan} from './token-display.ts';
import { workbenchErrorLabel } from './copy.ts';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Drawer } from './components.tsx';
import { Icon } from './icons.tsx';
import type { WorkbenchService } from './contract.ts';
import type { ModelEffort, Service } from '../core/types.ts';
import { ModelParameterFields, modelParameterError } from './ModelParameterFields.tsx';

export type SettingsDraft = { api?:Service['api'];serviceId?: string; mode: 'offline' | 'live'; endpoint: string; model: string; effort: ModelEffort; thinking?: Service['thinking']; temperature?: number; topP?: number; apiKey: string; tokenLimit: number; maxOutput: number; contextLimit: number; pageChars: number };
export type SettingsSection = 'language' | 'model' | 'budget' | 'developer';
export function SettingsPanel({ initial, initialSection, language, onLanguageChange, secretPresent, modelReady, services, developerContent, developerMode=false, onRefreshServices, onUseService, onSave, onClose }: { initial: SettingsDraft; initialSection?: SettingsSection; language:InterfaceLanguage; onLanguageChange:(value:InterfaceLanguage)=>Promise<void>; secretPresent: boolean; modelReady: boolean; services: WorkbenchService[]; developerContent?: ReactNode; developerMode?:boolean; onRefreshServices: () => Promise<void>; onUseService: (id: string) => Promise<SettingsDraft>; onSave: (draft: SettingsDraft) => Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState(initial), [showKey, setShowKey] = useState(false), [operation, setOperation] = useState<'selecting'|'saving'>(), [error, setError] = useState('');
  const showDeveloper = developerMode && !!developerContent;
  const [tab,setTab]=useState<'model'|'developer'>(initialSection === 'developer' && showDeveloper ? 'developer' : 'model');
  const showSettings = !showDeveloper || tab === 'model';
  const languageHeading = useRef<HTMLHeadingElement>(null);
  const modelHeading = useRef<HTMLHeadingElement>(null);
  const budgetHeading = useRef<HTMLHeadingElement>(null);
  const developerTab = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!initialSection) return;
    const target = { language: languageHeading, model: modelHeading, budget: budgetHeading, developer: developerTab }[initialSection].current;
    target?.focus({ preventScroll: true });
    if (initialSection !== 'developer') target?.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, []);
  const saving=operation!==undefined;
  const available = services.filter(service => !service.binding && (service.scope === 'workbench' || !services.some(other => other.id === service.id && other.scope === 'workbench')));
  const nativeService = available.find(service => service.transport === 'native-codex' && service.baseUrl === draft.endpoint);
  const selectedService = available.find(service => service.baseUrl === draft.endpoint && service.model === draft.model && (!draft.serviceId || service.id === draft.serviceId));
  const keyPresent = selectedService?.hasKey ?? (draft.endpoint === initial.endpoint && draft.model === initial.model && secretPresent);
  const patch = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => setDraft(previous => ({ ...previous, [key]: value, ...(['endpoint','model'].includes(key) ? {serviceId:undefined} : {}) }));
  const parameterService = { api:draft.api??selectedService?.api,id: draft.serviceId, baseUrl: draft.endpoint, model: draft.model, effort: draft.effort, thinking: draft.thinking ?? selectedService?.thinking };
  async function save() {
    setError('');
    if (!Number.isSafeInteger(draft.tokenLimit)||draft.tokenLimit<0||![draft.maxOutput, draft.contextLimit, draft.pageChars].every(value => Number.isSafeInteger(value) && value > 0)) { setError(t("请检查用量上限。总用量上限可填 0，单次输出和上下文上限须大于 0。")); return; }
    const parameterError = modelParameterError(parameterService, draft);
    if (parameterError) { setError(parameterError); return; }
    if (draft.mode === 'live' && (!draft.endpoint.trim() || !draft.model.trim())) { setError(t("请选择已有服务，或在高级服务设置中填写接口地址和模型名称。")); return; }
    setOperation('saving');
    try { await onSave(draft); onClose(); } catch (error) { setError(error instanceof Error ? error.message : t("设置保存未完成，请重试。")); } finally { setOperation(undefined); }
  }
  return <Drawer title={t("设置")} subtitle={t("界面语言、后台整理和用量")} onClose={onClose} tabs={showDeveloper && <nav className="drawer-tabs" aria-label={t("设置分类")}><button className={showSettings?'selected':''} aria-current={showSettings?'page':undefined} onClick={()=>setTab('model')}>{t("模型设置")}</button><button className={!showSettings?'selected':''} aria-current={!showSettings?'page':undefined} ref={developerTab} onClick={()=>setTab('developer')}>{t("开发者")}</button></nav>} footer={showSettings && <><small>{t("保存只更新设置。使用模型时才产生用量。")}</small><button className="btn btn-primary" onClick={() => void save()} disabled={saving}><Icon name="check" size={15} />{operation==='selecting'?t("正在选择…"):operation==='saving'?t("保存中…"):t("保存设置")}</button></>}>
    {showSettings && <>
    <section className="form-section"><h3 ref={languageHeading} tabIndex={-1}>{t('界面语言')}</h3><label className="form-field"><span>Language / 语言</span><select value={language} disabled={saving} onChange={event=>{const value=event.target.value as InterfaceLanguage;setOperation('saving');setError('');void onLanguageChange(value).catch(error=>setError(error instanceof Error?error.message:t('语言设置尚未保存，请重试。'))).finally(()=>setOperation(undefined));}}><option value="zh-CN">简体中文</option><option value="en">English</option></select></label><p>{t('切换语言后立即保存。')}</p></section>
    {developerMode&&<section className="form-section"><h3>{t("阅读方式")}</h3><div className="choice-row"><button className={`choice${draft.mode === 'offline' ? ' selected' : ''}`} aria-pressed={draft.mode === 'offline'} onClick={() => patch('mode', 'offline')}><strong><Icon name="leaf" size={16} />{t("界面演示")}</strong><small>{t("用本机固定回复体验操作。")}</small></button><button className={`choice${draft.mode === 'live' ? ' selected' : ''}`} aria-pressed={draft.mode === 'live'} onClick={() => patch('mode', 'live')}><strong><Icon name="spark" size={16} />{t("AI共读")}</strong><small>{t("跟读和提问使用所选模型服务。")}</small></button></div><p>{t("保存后会用当前书籍和阅读位置新建一份存档。可从「阅读存档」切回原存档。")}</p></section>}
    <section className="form-section"><div className="side-heading"><h3 ref={modelHeading} tabIndex={-1} style={{ marginBottom: 0 }}>{t("后台整理模型")}</h3><button className="text-action" onClick={() => { setError(''); void onRefreshServices().catch(error => setError(error instanceof Error ? error.message : t("渠道读取失败，请确认本机服务正在运行。"))); }}>{t("刷新服务列表")}<Icon name="history" size={12} /></button></div>
      <label className="form-field"><span>{t("可用模型服务")}</span><select value={selectedService?.id ?? ''} disabled={saving} onChange={event => { const id = event.target.value; if (!id) return; setOperation('selecting'); setError(''); void onUseService(id).then(config => setDraft(previous => ({ ...config, mode: previous.mode, tokenLimit: previous.tokenLimit, pageChars: previous.pageChars }))).catch(error => setError(error instanceof Error ? error.message : t("未能选择服务，请重试。"))).finally(() => setOperation(undefined)); }}><option value="">{draft.endpoint && draft.model ? t("自定义模型服务") : t("请选择模型服务")}</option>{available.map(service => <option key={`${service.scope}:${service.id}`} value={service.id}>{service.name && service.name !== service.model ? `${service.name} · ` : ''}{service.model} · {t("思考强度：{0}", modelEffortLabel(service.effort ?? 'high'))} · {service.hasKey ? t("已配置") : t("需要配置")}</option>)}</select></label>
      <p>{t("保存后用于接下来的书籍整理。聊天模型在各自的伙伴页设置。")}</p>
      <details className="custom-service"><summary>{t("高级服务设置")}</summary>{nativeService && <p>{t("本机 Luna 沿用现有认证，模型固定为 gpt-6-luna / high。")}<button className="text-action" onClick={() => setDraft(previous => ({ ...previous, serviceId: undefined, endpoint: '', model: '', apiKey: '' }))}>{t("改用自定义接口")}</button></p>}<label className="form-field"><span>{t("兼容 OpenAI 的接口地址")}</span><input type="url" disabled={!!nativeService} value={draft.endpoint} onChange={event => patch('endpoint', event.target.value)} placeholder="https://…/v1" autoComplete="off" /></label><label className="form-field"><span>{t("模型名称")}</span><input disabled={!!nativeService} value={draft.model} onChange={event => patch('model', event.target.value)} placeholder="gpt-6-luna" autoComplete="off" /></label><label className="form-field"><span>{t("模型接口协议")}</span><select disabled={!!nativeService||saving} value={draft.api??selectedService?.api??"chat-completions"} onChange={event=>patch('api',event.target.value as Service['api'])}><option value="chat-completions">Chat Completions</option><option value="responses">Responses</option></select></label><label className="form-field"><span>{t("API 密钥")}{keyPresent && t("· 本机已配置")}</span><input disabled={!!nativeService} type={showKey ? 'text' : 'password'} value={draft.apiKey} onChange={event => patch('apiKey', event.target.value)} placeholder={keyPresent ? t("留空沿用现有认证") : t("按服务商要求填写")} autoComplete="new-password" /></label><label className="check-choice"><input type="checkbox" checked={showKey} onChange={event => setShowKey(event.target.checked)} />{t("显示本次输入的密钥")}</label></details>
      <details className="custom-service"><summary>{t("模型参数")}</summary><ModelParameterFields service={parameterService} values={draft} disabled={saving} onChange={values => setDraft(previous => ({ ...previous, ...values }))} /></details>
      <div className="selected-model"><span>{t("当前后台模型")}</span><strong>{initial.mode === 'offline' ? t("界面演示") : modelReady ? initial.model + ' · ' + t("思考强度：{0}", modelEffortLabel(initial.effort)) : t("尚未配置")}</strong></div>
    </section>
    <section className="form-section"><h3 ref={budgetHeading} tabIndex={-1}>{t("用量上限")}</h3><label className="check-choice"><input type="checkbox" checked={draft.tokenLimit===Number.MAX_SAFE_INTEGER} onChange={event=>patch('tokenLimit',event.target.checked?Number.MAX_SAFE_INTEGER:0)}/>{t("不设上限")}</label><label className="form-field"><span>{t("当前存档用量上限（万 token）")}</span><input type="number" disabled={draft.tokenLimit===Number.MAX_SAFE_INTEGER} min={0} step={0.1} value={draft.tokenLimit===Number.MAX_SAFE_INTEGER?'':Number.isFinite(draft.tokenLimit)?draft.tokenLimit/10000:''} onChange={event => patch('tokenLimit', tokensFromWan(event.target.value))} /></label><p>{t("token 是模型读写文字的计量单位。聊天和整理共用额度，已用和暂占的部分都算在上限内。")}</p></section>
    <section className="form-section"><h3>{t("数据与隐私")}</h3><p>{t("书籍、聊天和整理资料保存在本机。使用模型时会将获准的正文和所需的交流资料发送给对应服务，费用按服务商规则结算。")}</p><p>{t("备份含阅读资料。密钥仅保存在本机。")}</p></section>
    </>}
    {!showSettings && <>{!modelReady && <div className="callout amber">{t("开始自动伴读前，请先设置后台整理使用的模型。")}<button className="text-action" onClick={()=>setTab('model')}>{t("前往模型设置")}</button></div>}{developerContent}</>}
    {error && <div className="callout amber" role="alert">{workbenchErrorLabel(error)}</div>}
  </Drawer>;
}
