import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestJson } from '../src/gateway.ts';

test('waits for more than a minute when a limit per minute is reached', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let seconds = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/gateway/list')) return Response.json({ connections: [{ provider: 'anthropic', gateway_base_url: 'http://gateway.test' }] });
    return seconds < 60 ? new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }) : Response.json({ fine: true });
  });
  let answer: unknown;
  const asked = requestJson('anthropic', '/v1/messages', { body: {} }).then((value) => (answer = value));
  for (; !answer && seconds < 300; seconds++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1000);
  }
  await asked;
  assert.deepEqual(answer, { fine: true });
});
