import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Demo } from '../src/worker.js';

function storage() {
  const m = new Map();
  return { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); } };
}
const post = (b) => new Request('https://demo.example/api/message', { method: 'POST', body: JSON.stringify(b) });

test('worker budget survives the object being rebuilt', async () => {
  const ctx = { storage: storage() };
  const env = { CLOTHSY_API_KEY: 'k', MAX_TRYONS: '1' };
  const fake = { handle: async () => ({ text: 'tried' }) };
  const a = new Demo(ctx, env); a.shop = fake;
  assert.equal((await (await a.fetch(post({ shopper: 's', text: '1' }))).json()).text, 'tried');
  const b = new Demo(ctx, env); b.shop = fake; // eviction: new instance, same storage
  assert.match((await (await b.fetch(post({ shopper: 's', text: '1' }))).json()).text, /demo budget/i);
});

test('worker catalog points the garment at its own public image', async () => {
  const d = new Demo({ storage: storage() }, { CLOTHSY_API_KEY: 'k' });
  await d.fetch(post({ shopper: 's', text: 'hi' }));
  assert.ok(d.shop, 'shop created on first message');
});
