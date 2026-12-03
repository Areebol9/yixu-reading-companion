import { t, interfaceLanguage, isInterfaceMessage } from './i18n.ts';
import type { ReadingRecoveryCapability } from '../core/types.ts';
import {modelResultFailureLabel} from '../core/errors.ts';

/** Present transport evidence without conflating local parsing with a lost reply. */
export function modelResultErrorLabel(text:string,code?:string):string|undefined {
  const reason=code&&modelResultFailureLabel(code)||text;
  if(/RESPONSES_STREAM_INCOMPLETE|响应尚未完整收齐/.test(reason))return t("这次回答还没收完整，已收到的内容都还在。请查看详情。");
  if(/RESPONSES_STREAM_CONFLICT|完成结果互相冲突/.test(reason))return t("收到的回答前后对不上，已有内容已保留。请查看详情。");
  if(/PROVIDER_RECEIPT_INVALID_UTF8|响应的文字编码不完整或无效/.test(reason))return t("这次回答有些文字没能读出来，收到的内容已保留。请查看详情。");
  if(/PROVIDER_RECEIPT_USAGE_UNCONFIRMED|提供方实际用量尚待确认/.test(reason))return t("回答已保留，实际用量还在确认。核对用量不会重新生成回答。");
  if(/PROVIDER_RECEIPT_INTEGRITY|原请求与模型回执的身份或摘要不符/.test(reason))return t("这份回答暂时未能对应到原问题，内容和费用记录都已保留。请查看详情。");
  if(/RESPONSES_STREAM_INVALID|PROVIDER_RECEIPT_INVALID\b|本地协议解析未通过/.test(reason))return t("回答已经收到，但还没能整理并保存到对话里。已有内容已保留，请查看详情。");
}

/** User-facing wording only. Original diagnostic messages stay in process records. */
export function workbenchErrorLabel(text: string): string {
  const resultIssue=modelResultErrorLabel(text);if(resultIssue)return resultIssue;
  if(isInterfaceMessage(text)&&!/模型|执行者|派发|回执|候选|宿主|待核|补存/.test(text))return t(text);
  if(/本段交流已有执行者/.test(text))return t("前一条回应尚未处理完，这个问题已保留。请先查看前一条回应的状态。");
  if(/模型请求尚未发出，任务已停止|明确未派发/.test(text))return t("这项工作在发送前已停止，可以在处理详情查看下一步。");
  if(/回应仍在确认|结果或结算尚未确定|不知请求是否被受理|未定原调用|原调用回执/.test(text))return t("还无法确认这次结果。请先在处理详情检查已有内容。");
  if(/正文许可.*已撤回|形成范围的许可已撤回|正文许可或形成来源已撤回/.test(text))return t("这次需要使用的原文已经收回授权，无法继续。");
  if(/Dependency source version is not prepared/.test(text))return t("交流记录已保存，程序同步这条记录时未完成。请查看处理详情。");
  if(/需要实际联网|尚未取得联网来源/.test(text))return t("这条问题需要联网。请在设置里检查搜索，再继续原问题。");
  if(/问题材料.*原文|原文.*(?:尚未载入|读取失败|缺失)|所需原文.*(?:不一致|无法)/.test(text))return t("暂时无法读取这条问题所需的原文。请检查书籍后继续原问题。");
  if (/当前伙伴尚未绑定可用模型/.test(text)) return t("请先到伙伴页面连接回答服务。你仍可以阅读和查看已有记录。");
  if (/后台整理尚未设置可用模型/.test(text)) return t("请先到设置里连接后台整理服务。");
  if (/模型服务暂不可用。请在“模型设置”中检查服务并保存。/.test(text)) return t("回答服务暂时不可用。请到设置里检查连接并保存。");
  if (/尚未设置可用的模型|请先配置并启用模型/.test(text)) return t("开始伴读前，请先到设置里连接服务。你仍可以阅读和查看已有记录。");
  if (/保存.{0,12}(失败|未完成)|未.{0,4}保存|save-failed|save failed|persist.{0,8}fail/i.test(text)) return t("这次内容尚未保存成功。请保留正在编辑的内容，并查看处理详情。");
  if (/仍由当前执行者处理|请求.{0,8}(处理中|正在执行)|in.flight/i.test(text)) return t("这次请求仍在处理中，收到回复后会继续保存。");
  if (/结果|费用|用量/.test(text)&&/未知|未确定|待确认/.test(text)) return t("这次结果或用量尚未确认。请先在处理详情检查已有内容。");
  if (/上下文.*(?:过长|上限|超出)|context.length.exceeded/i.test(text)) return t("这次要处理的内容超过服务可接收的长度。请查看处理详情。");
  if (/用量上限|费用上限|用量预算|token 上限|额度不足|quota.exceeded/i.test(text)) return t("已达到当前的使用上限，请到设置里查看用量。");
  if (/密钥(?:无效|未设置)|认证失败|HTTP (?:401|403)/i.test(text)) return t("服务暂时无法验证连接，请在设置中检查服务配置。");
  if (/ECONN(?:REFUSED|RESET)|fetch failed|连接中断|网络不可用/i.test(text)) return t("连接暂时中断。可在处理详情查看这次操作的状态。");
  if (/JSON|schema|parse|载体|complete native response|final body/i.test(text)) return t("这次处理遇到格式问题，尚未确认可保存的结果。请查看处理详情。");
  if (/requestId|payload|\bhash\b|claim|回执|宿主|派发|候选|指针|调用身份|[a-f\d]{24,}|https?:\/\/|^[\x00-\x7f]+$/i.test(text)) return t("这次处理未完成，相关记录已保留。请查看处理详情。");
  if(interfaceLanguage()==='en')return t('这次处理未完成，相关记录已保留。请查看处理详情。');
  if(/模型|执行者|分支|派发|回执|候选/.test(text))return t("这一步暂时没能完成，已有内容已保留。请查看详情。");
  return text.replace(/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/gi, t("本次请求")).replace(/[A-Z]:[\\/][^\s，。]+/g, t("本机资料")).slice(0, 180);
}

export function preparationStatusLabel(text:string):string{
  const labels:Record<string,string>={
    '正在按原任务处理，已形成的内容会逐项保存。':'正在整理已读内容，完成的部分会陆续保存。',
    '所选范围已复用现有工程，本次未发起模型调用。':'这部分已有整理记录，直接沿用，没有新增生成费用。',
    '暂时无法连接原执行服务；原任务与费用保留，请检查连接。':'连接暂时中断，已有进度和费用记录都保留。',
    '有原请求的结果或结算尚未确定；请检查原回执，再沿原任务继续，避免重发。':'还需要确认先前收到的内容和用量，请先检查进度。',
    '原执行者已不在处理这项任务；已存进度保留，请检查后继续原任务。':'这项整理已经停下，已有进度保留，可以检查后继续。',
    '已暂停新派发，已收结果和剩余范围保留，可继续原任务。':'已暂停继续整理，收到的内容会保存，之后可以接着完成。',
    '本地保存或检索准备较长时间没有新进展；可检查当前任务，程序仍保留原工作。':'保存整理内容比平时久，可以检查进度，已有内容会保留。',
    '较长时间没有收到新的传输或保存进展；可检查当前请求，原任务仍在继续。':'这一步等待得有些久，可以检查进度，当前工作仍在继续。',
    '服务仍在返回数据，正在等待完整原答；当前请求继续处理。':'内容仍在陆续收到，正在接着整理。',
    '完整结果已到达，正在核对并保存原答。':'内容已经收到，正在整理并保存。',
    '已停止新派发，正在收好已发出的结果。':'正在暂停，先把已经收到的内容保存好。',
  };
  return labels[text]?t(labels[text]):/模型|执行者|派发|回执|原答/.test(text)?workbenchErrorLabel(text):t(text);
}

/** Explain the action and its effect; implementation reasons belong in diagnostics. */
export function recoveryReasonLabel(decision: ReadingRecoveryCapability): string {
  const reason = decision.reason ?? '';
  if (decision.availability === 'running') return t("这次请求仍在处理中，收到回复后会继续保存。");
  if (decision.responsibility === 'settlement') return t("这项工作已结束，原请求的用量仍可核对；核对不会重新生成或发表内容。");
  if (decision.kind === 'history') {
    if (/已保存|已提交|已完成|消费/.test(reason) && !/错误|失败|未完整/.test(reason)) return t("这次处理已结束，已有内容和处理记录可在历史中查看。");
    return t("这次处理已结束，尚未完成的部分及已有回复保留在历史记录中。");
  }
  if (/前一条回应/.test(reason)) return reason.startsWith('正在等待')?t("你的问题已保存，上一条回答完成后会继续。"):t("你的问题已保存。请先查看上一条回答能否继续。");
  if (/等待同书正在进行的后台整理/.test(reason)) return t("同一本书的另一项整理完成后，这项才可开始。");
  if (/已撤回|许可.*变化/.test(reason)) return t("这次需要使用的原文已经收回授权，无法继续。");
  if (/正文版本|前缀范围/.test(reason)) return t("当前书的原文版本与这项工作的记录对不上，已有内容会保留。");
  if (/不属于当前伙伴/.test(reason)) return t("这项工作属于此前使用的伙伴。");
  if (/原请求不属于这个问题|原调用记录不存在|原答未绑定/.test(reason)) return t("这次未能找到与问题对应的已保存结果。");
  if (/正在收妥并结束|正在等待回复并保存阅读记录/.test(reason)) return t("正在等待已发出的回复并保存，完成后结束本次共读。");
  const resultIssue=modelResultErrorLabel(reason);if(resultIssue)return resultIssue;
  if (/另一笔未定调用|仍有未定调用/.test(reason)) return t("这项工作还有一次结果或用量未确认，请先检查已有内容。");
  if (decision.execution === 'receipt' || decision.kind === 'settlement') return t("需要确认这次收到的内容和用量。检查已有内容不会再次发送。");
  if (decision.execution === 'local-result') return t("内容已收到，保存尚未完成。保存会沿用已有内容，无需再次生成。");
  if (/等待实际读完/.test(reason)) return t("相关想法已经准备好，读完这一整段后再分享。");
  if (/等待.*发表条件/.test(reason)) return t("相关想法已经保存，正在等待合适的分享时机。");
  if (decision.execution === 'continue') return /重复失败/.test(reason)
    ? t("这次整理连续遇到问题，已经暂停。继续时会沿用已有进度，可能产生额外用量。")
    : t("会从已有进度继续，可能产生额外用量。");
  if (decision.availability === 'blocked') return t("这次处理暂时无法继续，已有内容和回复会保留。");
  return reason ? workbenchErrorLabel(reason) : t("请在处理详情中查看这次进度。");
}

export function readingStatusLabel(text: string): string {
  if (text === '正在读当前现场') return t("正在阅读当前内容");
  if (text === '正在跟随阅读页面') return t("正在跟读");
  if (/^正在定位当前阅读页/.test(text)) return t("正在确认阅读位置");
  if (/^现场任务未完成/.test(text)) return t("当前内容处理未完成，请查看处理详情");
  if (/^维护任务未完成|^维护未完成/.test(text)) return t("后台整理未完成，请查看处理详情");
  if (/^正在接续并行完成的/.test(text)) return t("正在汇总已完成的整理内容");
  if (/^并发理解接续已停止/.test(text)) return t("后台理解已暂停，请查看处理详情");
  if (/^准备前文/.test(text)) return t("正在整理已读前文");
  if(interfaceLanguage()==='en'&&/[\p{Script=Han}]/u.test(text)&&!isInterfaceMessage(text))return t('正在跟读');
  return t(text);
}
