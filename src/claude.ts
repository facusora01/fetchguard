import { charge } from './budget.ts';
import { requestJson } from './gateway.ts';

const MODEL = 'claude-haiku-5-5';
const PRICE = { input: 0.1e-6, output: 0.5e-6 }; // USD per token, for prompts of up to 100,000 tokens

export type Tool = { name: string; description: string; input_schema: object };
export type Question = { system: string; prompt: string; effort?: 'low' | 'medium' | 'high'; tools?: Tool[]; schema?: object };
export type Reply = { text: string; toolCalls: { name: string; input: unknown }[]; cost: number };
export type Ask = (question: Question) => Promise<Reply>;

type Message = {
  content: ({ type: 'text'; text: string } | { type: 'tool_use'; name: string; input: unknown } | { type: 'thinking' })[];
  stop_reason: string;
  usage: { input_tokens: number; output_tokens: number };
};

/** Asks Claude one question. Tools are only offered: nothing here ever runs them. */
export const askClaude: Ask = async ({ system, prompt, effort = 'low', tools, schema }) => {
  const body = {
    model: MODEL,
    max_tokens: 16_000,
    system,
    messages: [{ role: 'user', content: prompt }],
    tools,
    output_config: { effort, format: schema && { type: 'json_schema', schema } },
  };
  const message = await requestJson<Message>('anthropic', '/v1/messages', { body, headers: { 'anthropic-version': '2023-06-01' } });
  const cost = message.usage.input_tokens * PRICE.input + message.usage.output_tokens * PRICE.output;
  charge(cost);
  // A refusal or a cut answer says nothing about the Document, so it must not pass for an answer. It is still paid for.
  if (!['end_turn', 'tool_use'].includes(message.stop_reason)) throw Object.assign(new Error(`the AI stopped early (${message.stop_reason})`), { cost });
  return {
    text: message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''),
    toolCalls: message.content.flatMap((b) => (b.type === 'tool_use' ? [{ name: b.name, input: b.input }] : [])),
    cost,
  };
};
