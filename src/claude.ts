import { gateway } from './box.ts';

const MODEL = 'claude-haiku-5-5';
const PRICE = { input: 0.1e-6, output: 0.5e-6 }; // USD per token, for prompts of up to 100,000 tokens
const ATTEMPTS = 4;
const AT_ONCE = 8; // the connector answers 502 when too many requests are open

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
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: 16_000,
    system,
    messages: [{ role: 'user', content: prompt }],
    tools,
    output_config: { effort, format: schema && { type: 'json_schema', schema } },
  });
  const message = await takeTurn(() => post(body));
  const cost = message.usage.input_tokens * PRICE.input + message.usage.output_tokens * PRICE.output;
  // A refusal or a cut answer says nothing about the Document, so it must not pass for an answer. It is still paid for.
  if (!['end_turn', 'tool_use'].includes(message.stop_reason)) throw Object.assign(new Error(`the AI stopped early (${message.stop_reason})`), { cost });
  return {
    text: message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''),
    toolCalls: message.content.flatMap((b) => (b.type === 'tool_use' ? [{ name: b.name, input: b.input }] : [])),
    cost,
  };
};

let open = 0;
const waiting: (() => void)[] = [];
/** Runs a task when fewer than AT_ONCE others are running. */
export async function takeTurn<T>(task: () => Promise<T>): Promise<T> {
  if (open >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else open++;
  try {
    return await task();
  } finally {
    // The next in line inherits this place, so nobody can slip in between.
    const next = waiting.shift();
    if (next) next();
    else open--;
  }
}

async function post(body: string): Promise<Message> {
  for (let attempt = 1; ; attempt++) {
    let failure: Error;
    let retry = true;
    let wait = 2 ** attempt * (0.5 + Math.random()); // seconds
    try {
      const response = await fetch(`${await gateway('anthropic')}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
        body,
        signal: AbortSignal.timeout(120_000),
      });
      if (response.ok) return (await response.json()) as Message;
      // The limit is per minute, so the API may ask for a longer wait than ours.
      wait = Math.max(wait, Math.min(Number(response.headers.get('retry-after')) || 0, 60));
      retry = response.status === 429 || response.status >= 500;
      failure = new Error(`${response.status} from the AI: ${(await response.text()).slice(0, 200)}`);
    } catch (error) {
      failure = error as Error;
    }
    if (!retry || attempt === ATTEMPTS) throw failure;
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
}
