import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShop } from '../src/flow.js';
import { run } from '../src/api.js';

const catalog = [
  { sku: 'J1', title: 'Cropped denim jacket', imageUrl: 'https://shop.example/j1.jpg' },
  { sku: 'D2', title: 'Linen midi dress', imageUrl: 'https://shop.example/d2.jpg' },
];

function fakeClothsy({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    images: { upload: async (bytes) => { calls.push(['upload', bytes.length]); return { id: 'img_1' }; } },
    tryons: {
      run: async (req) => {
        calls.push(['run', req]);
        if (fail) throw Object.assign(new Error('engine busy'), { code: 'tryon_failed' });
        return { id: 'tr_1', status: 'success', resultUrl: 'https://cdn.example/r.jpg' };
      },
    },
  };
}

const photo = { type: 'image', bytes: new Uint8Array([1, 2, 3]) };

test('photo sent before consent is never uploaded', async () => {
  const api = fakeClothsy();
  const shop = createShop({ catalog, clothsy: api });
  const out = await shop.handle('+5511', photo);
  assert.equal(api.calls.length, 0);
  assert.match(out.text, /18|adult/i);
  assert.match(out.text, /YES/);
});

test('NO keeps the shopper out and nothing is processed', async () => {
  const api = fakeClothsy();
  const shop = createShop({ catalog, clothsy: api });
  await shop.handle('+5511', { type: 'text', text: 'hi' });
  const out = await shop.handle('+5511', { type: 'text', text: 'no' });
  await shop.handle('+5511', photo);
  assert.equal(api.calls.length, 0);
  assert.match(out.text, /won't|not/i);
});

test('consent, photo, item number -> try-on with title, consent and AI label', async () => {
  const api = fakeClothsy();
  const shop = createShop({ catalog, clothsy: api });
  await shop.handle('+5511', { type: 'text', text: 'hi' });
  await shop.handle('+5511', { type: 'text', text: 'YES' });
  const menu = await shop.handle('+5511', photo);
  assert.match(menu.text, /1\. Cropped denim jacket/);
  const out = await shop.handle('+5511', { type: 'text', text: '2' });
  const run = api.calls.find((c) => c[0] === 'run')[1];
  assert.deepEqual(run, {
    person: { imageId: 'img_1' },
    garment: { url: 'https://shop.example/d2.jpg' },
    title: 'Linen midi dress',
    consent: true,
  });
  assert.equal(out.imageUrl, 'https://cdn.example/r.jpg');
  assert.match(out.text, /AI-generated/);
  const { at, ...entry } = shop.log.at(-1);
  assert.equal(typeof at, 'number');
  assert.deepEqual(entry, { shopper: '+5511', sku: 'D2', title: 'Linen midi dress', status: 'success' });
});

test('engine failure is told to the shopper and logged, not swallowed', async () => {
  const api = fakeClothsy({ fail: true });
  const shop = createShop({ catalog, clothsy: api });
  await shop.handle('+5511', { type: 'text', text: 'hi' });
  await shop.handle('+5511', { type: 'text', text: 'yes' });
  await shop.handle('+5511', photo);
  const out = await shop.handle('+5511', { type: 'text', text: '1' });
  assert.equal(out.imageUrl, undefined);
  assert.match(out.text, /didn't work/i);
  const { at, ...entry } = shop.log.at(-1);
  assert.equal(typeof at, 'number');
  assert.deepEqual(entry, { shopper: '+5511', sku: 'J1', title: 'Cropped denim jacket', status: 'failed', code: 'tryon_failed' });
});

test('unknown item number re-sends the menu', async () => {
  const shop = createShop({ catalog, clothsy: fakeClothsy() });
  await shop.handle('+5511', { type: 'text', text: 'yes' });
  await shop.handle('+5511', photo);
  const out = await shop.handle('+5511', { type: 'text', text: '9' });
  assert.match(out.text, /2\. Linen midi dress/);
});

test('catalog item uploaded to Clothsy is sent by imageId, not url', async () => {
  const api = fakeClothsy();
  const shop = createShop({ catalog: [{ sku: 'D3', title: 'Linen midi dress', imageId: 'img_g' }], clothsy: api });
  await shop.handle('+5513', { type: 'text', text: 'YES' });
  await shop.handle('+5513', photo);
  await shop.handle('+5513', { type: 'text', text: '1' });
  const run = api.calls.find(([k]) => k === 'run')[1];
  assert.deepEqual(run.garment, { imageId: 'img_g' });
});

test('engine outage: the recorded example is shown and never passed off as the shopper', async () => {
  const withExample = [{ ...catalog[0], exampleUrl: 'https://shop.example/recorded.jpg' }];
  const shop = createShop({ catalog: withExample, clothsy: fakeClothsy({ fail: true }) });
  const budget = { spent: 0, max: 1 };
  for (const msg of [{ type: 'text', text: 'yes' }, photo]) await run(shop, budget, '+5511', msg);
  for (let i = 0; i < 3; i++) {
    const out = await run(shop, budget, '+5511', { type: 'text', text: '1' });
    assert.equal(out.imageUrl, 'https://shop.example/recorded.jpg');
    assert.match(out.text, /didn't work/i);
    assert.match(out.text, /recorded earlier.*not your photo/i);
    assert.equal(out.failed, undefined);
    assert.equal(budget.spent, 0, 'a failed try-on is refunded by Clothsy, so it must not use up the demo');
  }
});
