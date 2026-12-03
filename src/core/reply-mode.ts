import type {ModelMessage} from './types.ts';

export type ReplyMode = 'casual' | 'deep-review';
export type ReplyModeDecision = {turnId: string; mode: ReplyMode};

export function isReplyMode(value: unknown): value is ReplyMode {
  return value === 'casual' || value === 'deep-review';
}

export const replyModeSchema = {
  type: 'string', enum: ['casual', 'deep-review'],
  description: '本轮采用的交流方式，与本次表达一起提交。',
};

// The choice belongs to the current response. Structured carriers retain it in
// the original receipt; free prose needs no public label or separate checkpoint.
export function withReplyMode(messages: ModelMessage[], format: 'native' | 'json'): ModelMessage[] {
  const carrier = format === 'json'
    ? '将选择写在本次 JSON 的首个字段 replyMode，然后写原任务的结果。'
    : '直接说话时只写要说的正文。通过工具发表时，若有 replyMode 字段，把选择和正文放在同一份结果里。';
  const instruction = '开口前，结合当下的阅读和读者这句话，先在心里判断用日常闲聊还是深度分析书评。日常共读多是闲聊（casual），用自己的口吻简短接话。需要深入谈作品时（deep-review），按话题讲透。翻页时也可以安静。' + carrier;
  const [first,...rest] = messages;
  if (first?.role === 'system') return [{...first, content:first.content+'\n'+instruction}, ...rest];
  return [{role:'system',content:instruction}, ...messages];
}
