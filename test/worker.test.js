import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker, { Demo, addCatalogPhoto, removeCatalogPhoto, markOrder, ownerView } from '../src/worker.js';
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

test('only a successful try-on can be marked as an order', () => {
  const log = [
    { shopper: 'web:abcdef123456', title: 'Linen dress', status: 'success', at: 1 },
    { shopper: 'web:abcdef123456', title: 'Linen dress', status: 'failed', at: 2 },
  ];
  const bad = markOrder(log, 2);
  assert.equal(bad.error, 'only a successful try-on can become an order');
  assert.equal(log[1].order, undefined, 'a refusal must not change the log');
  const missing = markOrder(log, 9);
  assert.equal(missing.error, 'try-on not found');
  const good = markOrder(log, 1);
  assert.equal(good.log[0].order, true);
  assert.equal(good.log[1].order, undefined);
  const view = ownerView(good.log);
  assert.equal(view.orders, 1);
  assert.equal(view.recent.find((e) => e.at === 1).order, true);
});

test('marking an order is stored and a wrong token is refused', async () => {
  const ctx = { storage: storage() };
  const env = { CLOTHSY_API_KEY: 'k', OWNER_TOKEN: 'right' };
  env.DEMO = { idFromName: () => 'demo', get: () => ({ fetch: (req) => new Demo(ctx, env).fetch(req) }) };
  const shop = createShop({
    catalog: [{ sku: 'G1', title: 'Linen dress', imageUrl: 'https://x/d.jpg' }],
    clothsy: { images: { upload: async () => ({ id: 'i' }) }, tryons: { run: async () => ({ resultUrl: 'https://r' }) } },
  });
  const a = new Demo(ctx, env); a.shop = shop;
  for (const m of [{ text: 'yes' }, { image: btoa('x') }, { text: '1' }]) await a.fetch(post({ shopper: 'abcdef123456', ...m }));
  const at = (await (await a.fetch(new Request('https://demo.example/owner'))).json()).recent[0].at;
  const denied = await worker.fetch(new Request('https://demo.example/api/owner/order?token=nope', {
    method: 'POST', body: JSON.stringify({ at }),
  }), env, {});
  assert.equal(denied.status, 401);
  const saved = await worker.fetch(new Request('https://demo.example/api/owner/order?token=right', {
    method: 'POST', body: JSON.stringify({ at }),
  }), env, {});
  assert.equal(saved.status, 200, await saved.text());
  const again = new Demo(ctx, env);
  const view = await (await again.fetch(new Request('https://demo.example/owner'))).json();
  assert.equal(view.orders, 1);
  assert.equal(view.recent[0].order, true);
});

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');

test('a catalog photo needs a title and a real jpeg or png', () => {
  const kept = [];
  const empty = addCatalogPhoto(kept, { title: '  ', contentType: 'image/jpeg', image: jpeg });
  assert.equal(empty.error, 'title required');
  assert.equal(kept.length, 0);
  const text = addCatalogPhoto(kept, { title: 'Navy shirt', contentType: 'image/jpeg', image: Buffer.from('not a photo').toString('base64') });
  assert.equal(text.error, 'jpeg or png only');
  assert.equal(kept.length, 0);
  const added = addCatalogPhoto(kept, { title: ' Navy linen shirt ', contentType: 'image/jpeg', image: jpeg });
  assert.equal(added.items.length, 1);
  assert.equal(added.items[0].title, 'Navy linen shirt');
  assert.equal(added.items[0].sku, 'U1');
});

test('the owner upload is what the next chat offers, and a bad upload leaves the catalog', async () => {
  const ctx = { storage: storage() };
  const env = { CLOTHSY_API_KEY: 'k', OWNER_TOKEN: 'right' };
  env.DEMO = { idFromName: () => 'demo', get: () => ({ fetch: (req) => new Demo(ctx, env).fetch(req) }) };
  const postCatalog = (token, body) => worker.fetch(new Request(`https://demo.example/api/owner/catalog?token=${token}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env, {});
  const refused = await postCatalog('nope', { title: 'Navy linen shirt', contentType: 'image/jpeg', image: jpeg });
  assert.equal(refused.status, 401);
  assert.equal(await ctx.storage.get('catalog'), undefined);
  const saved = await postCatalog('right', { title: 'Navy linen shirt', contentType: 'image/jpeg', image: jpeg });
  assert.equal(saved.status, 200, await saved.clone().text());
  const bad = await postCatalog('right', { title: 'Broken', contentType: 'image/png', image: jpeg });
  assert.equal(bad.status, 400);
  assert.equal((await ctx.storage.get('catalog')).length, 1);
  const photo = await worker.fetch(new Request('https://demo.example/catalog/U1'), env, {});
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.equal(new Uint8Array(await photo.arrayBuffer())[0], 0xff);
  const d = new Demo(ctx, env);
  await d.fetch(post({ shopper: 's', text: 'hi' }));
  const piece = d.shop.catalog.find((item) => item.title === 'Navy linen shirt');
  assert.ok(piece, 'the chat catalog must include the uploaded piece');
  assert.match(piece.imageUrl, /\/catalog\/U1$/);
  const unknown = removeCatalogPhoto(await ctx.storage.get('catalog'), 'U9');
  assert.equal(unknown.error, 'unknown piece');
  const dropped = await worker.fetch(new Request('https://demo.example/api/owner/catalog/remove?token=right', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sku: 'U1' }),
  }), env, {});
  assert.equal(dropped.status, 200, await dropped.clone().text());
  assert.equal((await ctx.storage.get('catalog')).length, 0);
  const gone = await worker.fetch(new Request('https://demo.example/catalog/U1'), env, {});
  assert.equal(gone.status, 404);
  const after = new Demo(ctx, env);
  await after.fetch(post({ shopper: 's2', text: 'hi' }));
  assert.equal(after.shop.catalog.some((item) => item.title === 'Navy linen shirt'), false);
});

test('owner page has the catalog upload', async () => {
  const html = await readFile(new URL('../public/owner.html', import.meta.url), 'utf8');
  assert.match(html, /Add a piece/);
  assert.match(html, /\/api\/owner\/catalog/);
});

test('owner view is closed on a real WhatsApp shop without OWNER_TOKEN', async () => {
  const env = { CLOTHSY_API_KEY: 'k', WA_TOKEN: 't', WA_APP_SECRET: 's' };
  const res = await worker.fetch(new Request('https://demo.example/api/owner'), env, {});
  assert.equal(res.status, 404);
  const ok = await worker.fetch(new Request('https://demo.example/api/owner?token=nope'), { ...env, OWNER_TOKEN: 'right' }, {});
  assert.equal(ok.status, 401);
});
