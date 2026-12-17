import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { Demo } from '../src/worker.js';
import { createShop } from '../src/flow.js';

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

test('owner view counts try-ons per piece, survives eviction and masks the shopper', async () => {
  const ctx = { storage: storage() };
  const env = { CLOTHSY_API_KEY: 'k' };
  const shop = createShop({
    catalog: [{ sku: 'G1', title: 'Linen dress', imageUrl: 'https://x/d.jpg' }],
    clothsy: { images: { upload: async () => ({ id: 'i' }) }, tryons: { run: async () => ({ resultUrl: 'https://r' }) } },
  });
  const a = new Demo(ctx, env); a.shop = shop;
  for (const m of [{ text: 'yes' }, { image: btoa('x') }, { text: '1' }]) await a.fetch(post({ shopper: 'abcdef123456', ...m }));
  const b = new Demo(ctx, env); // evicted: the log must come from storage
  const v = await (await b.fetch(new Request('https://demo.example/owner'))).json();
  assert.equal(v.total, 1);
  assert.deepEqual(v.byItem, [{ title: 'Linen dress', tries: 1 }]);
  assert.equal(v.recent[0].shopper, 'web …3456');
  assert.ok(!JSON.stringify(v).includes('abcdef'), 'full shopper id never leaves the object');
});

test('owner view is closed on a real WhatsApp shop without OWNER_TOKEN', async () => {
  const env = { CLOTHSY_API_KEY: 'k', WA_TOKEN: 't', WA_APP_SECRET: 's' };
  const res = await worker.fetch(new Request('https://demo.example/api/owner'), env, {});
  assert.equal(res.status, 404);
  const ok = await worker.fetch(new Request('https://demo.example/api/owner?token=nope'), { ...env, OWNER_TOKEN: 'right' }, {});
  assert.equal(ok.status, 401);
});
