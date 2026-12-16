import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyHandshake, validSignature, incoming, createWhatsApp } from '../src/whatsapp.js';
import worker, { Demo } from '../src/worker.js';

const SECRET = 'app-secret';
const sign = (raw) => 'sha256=' + createHmac('sha256', SECRET).update(raw).digest('hex');
const delivery = (...messages) => ({
  object: 'whatsapp_business_account',
  entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PN1' }, messages } }] }],
});
const text = (id, body) => ({ id, from: '5511999', type: 'text', text: { body } });
const image = (id) => ({ id, from: '5511999', type: 'image', image: { id: 'MEDIA1', mime_type: 'image/jpeg' } });

test('handshake echoes the challenge only for the right verify token', () => {
  const q = (t) => new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': t, 'hub.challenge': '42' });
  assert.deepEqual(verifyHandshake(q('vt'), 'vt'), [200, '42']);
  assert.equal(verifyHandshake(q('nope'), 'vt')[0], 403);
  assert.equal(verifyHandshake(q(''), '')[0], 403);
});

test('signature is checked against the raw body', async () => {
  const raw = JSON.stringify(delivery(text('m1', 'hi')));
  assert.equal(await validSignature(raw, sign(raw), SECRET), true);
  assert.equal(await validSignature(raw + ' ', sign(raw), SECRET), false);
  assert.equal(await validSignature(raw, sign(raw), ''), false);
  assert.equal(await validSignature(raw, undefined, SECRET), false);
});

test('incoming keeps text and image, marks the rest', () => {
  const got = incoming(delivery(text('m1', 'YES'), image('m2'), { id: 'm3', from: '1', type: 'audio' }));
  assert.deepEqual(got.map((m) => m.type), ['text', 'image', 'other']);
  assert.equal(got[1].mediaId, 'MEDIA1');
  assert.equal(got[0].phoneNumberId, 'PN1');
  assert.deepEqual(incoming({ entry: [{ changes: [{ value: { statuses: [{}] } }] }] }), []);
});

function fakeGraph() {
  const sent = [];
  const f = async (url, init = {}) => {
    assert.equal(init.headers.Authorization, 'Bearer tok');
    if (url.endsWith('/MEDIA1')) return Response.json({ url: 'https://lookaside.example/blob', mime_type: 'image/jpeg' });
    if (url === 'https://lookaside.example/blob') return new Response(new Uint8Array([9, 9, 9]));
    if (url.endsWith('/PN1/messages')) { sent.push(JSON.parse(init.body)); return Response.json({ messages: [{ id: 'out' }] }); }
    return new Response('no', { status: 404 });
  };
  return { sent, wa: createWhatsApp({ token: 'tok', fetch: f }) };
}

function storage() {
  const m = new Map();
  return { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); } };
}
const toDo = (msgs) => new Request('https://do/wa', { method: 'POST', body: JSON.stringify(msgs) });

test('whatsapp chat end to end: consent, photo download, pick, try-on image sent back', async () => {
  const { sent, wa } = fakeGraph();
  const uploads = [];
  const d = new Demo({ storage: storage() }, { CLOTHSY_API_KEY: 'k', WA_TOKEN: 'tok', MAX_TRYONS: '5' });
  d.wa = wa;
  const { createShop } = await import('../src/flow.js');
  d.shop = createShop({
    catalog: [{ sku: 'G1', title: 'Linen dress', imageUrl: 'https://x/d.jpg' }],
    clothsy: {
      images: { upload: async (bytes) => { uploads.push(bytes.length); return { id: 'img' }; } },
      tryons: { run: async () => ({ resultUrl: 'https://cdn.example/r.jpg' }) },
    },
  });
  const msgs = incoming(delivery(text('a', 'hi'), text('b', 'YES'), image('c'), text('d', '1')));
  await d.fetch(toDo(msgs));
  assert.deepEqual(uploads, [3], 'the photo bytes from Meta reach Clothsy');
  assert.equal(sent.length, 4);
  assert.match(sent[0].text.body, /YES or NO/);
  assert.equal(sent[3].type, 'image');
  assert.equal(sent[3].image.link, 'https://cdn.example/r.jpg');
  assert.match(sent[3].image.caption, /AI-generated/);
});

test('a redelivered message does not run a second try-on', async () => {
  const { sent, wa } = fakeGraph();
  let runs = 0;
  const { createShop } = await import('../src/flow.js');
  const d = new Demo({ storage: storage() }, { CLOTHSY_API_KEY: 'k', WA_TOKEN: 'tok' });
  d.wa = wa;
  d.shop = createShop({
    catalog: [{ sku: 'G1', title: 'Linen dress', imageUrl: 'https://x/d.jpg' }],
    clothsy: { images: { upload: async () => ({ id: 'img' }) }, tryons: { run: async () => { runs++; return { resultUrl: 'https://r' }; } } },
  });
  await d.fetch(toDo(incoming(delivery(text('a', 'yes'), image('b'), text('c', '1')))));
  await d.fetch(toDo(incoming(delivery(text('c', '1'))))); // Meta retries the same id
  assert.equal(runs, 1);
  assert.equal(sent.length, 3);
});

test('webhook route: 404 unconfigured, 401 bad signature, 200 and background work when signed', async () => {
  const raw = JSON.stringify(delivery(text('m1', 'hi')));
  const req = (sig) => new Request('https://w/whatsapp', { method: 'POST', body: raw, headers: sig ? { 'x-hub-signature-256': sig } : {} });
  const background = [];
  const ctx = { waitUntil: (p) => background.push(p) };
  const forwarded = [];
  const env = {
    WA_TOKEN: 'tok', WA_APP_SECRET: SECRET,
    DEMO: { idFromName: () => 'id', get: () => ({ fetch: async (r) => { forwarded.push(await r.json()); return new Response('ok'); } }) },
  };
  assert.equal((await worker.fetch(req(sign(raw)), {}, ctx)).status, 404);
  assert.equal((await worker.fetch(req('sha256=00'), env, ctx)).status, 401);
  assert.equal((await worker.fetch(req(sign(raw)), env, ctx)).status, 200);
  await Promise.all(background);
  assert.equal(forwarded[0][0].text, 'hi');
});
