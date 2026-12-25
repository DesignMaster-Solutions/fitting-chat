// Public judge demo on Cloudflare Workers: one Durable Object keeps chat sessions and the
// try-on budget, so a shopper's consent and photo survive between requests.
// The same object also answers the WhatsApp Cloud API webhook when WA_* secrets are set.
import { Clothsy } from 'clothsy-ai';
import { createShop } from './flow.js';
import { reply, run } from './api.js';
import { verifyHandshake, validSignature, incoming, createWhatsApp } from './whatsapp.js';

const MAX_BODY = 8 * 1024 * 1024;
const MAX_CATALOG_PHOTO = 1_500_000;
const SIGNATURES = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47],
};
const json = (code, body) => Response.json(body, { status: code });

function decodeBase64(image) {
  if (typeof image !== 'string' || image.length === 0) return null;
  let bin;
  try { bin = atob(image); } catch { return null; }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// A boutique catalog is photos, not a product page. A bad upload must not replace the pieces already stored.
export function addCatalogPhoto(items, { title, contentType, image } = {}) {
  const name = typeof title === 'string' ? title.trim() : '';
  if (!name || name.length > 80) return { error: 'title required' };
  const sig = SIGNATURES[contentType];
  if (!sig) return { error: 'jpeg or png only' };
  const bytes = decodeBase64(image);
  if (!bytes || bytes.length === 0 || bytes.length > MAX_CATALOG_PHOTO) return { error: 'photo empty or too large' };
  if (!sig.every((b, i) => bytes[i] === b)) return { error: 'jpeg or png only' };
  return { items: [...items, { sku: `U${items.length + 1}`, title: name, contentType, image }] };
}

export function removeCatalogPhoto(items, sku) {
  if (typeof sku !== 'string' || !/^U\d+$/.test(sku)) return { error: 'unknown piece' };
  const next = items.filter((item) => item.sku !== sku);
  if (next.length === items.length) return { error: 'unknown piece' };
  return { items: next };
}

export class Demo {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path === '/owner') return json(200, ownerView((await this.ctx.storage.get('log')) ?? []));
    if (path === '/order' && req.method === 'POST') return this.recordOrder(req);
    if (path === '/catalog' && req.method === 'POST') return this.addCatalog(req, url.origin);
    if (path === '/catalog/remove' && req.method === 'POST') return this.removeCatalog(req);
    if (path.startsWith('/catalog/')) return this.catalogPhoto(path.slice('/catalog/'.length));
    await this.ensureShop(url.origin);
    // the budget is stored, so an evicted object does not hand out a fresh set of paid try-ons
    const budget = { spent: (await this.ctx.storage.get('spent')) ?? 0, max: Number(this.env.MAX_TRYONS ?? 15) };
    let body;
    try { body = await req.json(); } catch { return json(400, { error: 'bad json' }); }
    if (new URL(req.url).pathname === '/wa') return this.whatsapp(body, budget);
    try {
      const [code, out] = await reply(this.shop, budget, body);
      await this.ctx.storage.put('spent', budget.spent);
      await this.saveLog();
      return json(code, out);
    } catch {
      return json(400, { error: 'request failed' });
    }
  }

  async ensureShop(origin) {
    if (this.shop) return;
    const stored = (await this.ctx.storage.get('catalog')) ?? [];
    const catalog = [
      { sku: 'G1', title: 'Terracotta linen midi dress', imageUrl: `${origin}/img/dress.jpg`, exampleUrl: `${origin}/img/recorded-result.jpg` },
      ...stored.map((item) => ({ sku: item.sku, title: item.title, imageUrl: `${origin}/catalog/${item.sku}` })),
    ];
    this.shop = createShop({ catalog, clothsy: new Clothsy({ apiKey: this.env.CLOTHSY_API_KEY }) });
  }

  async addCatalog(req, origin) {
    let body;
    try { body = await req.json(); } catch { return json(400, { error: 'bad json' }); }
    const stored = (await this.ctx.storage.get('catalog')) ?? [];
    const added = addCatalogPhoto(stored, body);
    if (added.error) return json(400, { error: added.error });
    await this.ctx.storage.put('catalog', added.items);
    const last = added.items.at(-1);
    if (this.shop) this.shop.catalog.push({ sku: last.sku, title: last.title, imageUrl: `${origin}/catalog/${last.sku}` });
    return json(200, { sku: last.sku, title: last.title, count: added.items.length });
  }

  async removeCatalog(req) {
    let body;
    try { body = await req.json(); } catch { return json(400, { error: 'bad json' }); }
    const stored = (await this.ctx.storage.get('catalog')) ?? [];
    const removed = removeCatalogPhoto(stored, body?.sku);
    if (removed.error) return json(404, { error: removed.error });
    await this.ctx.storage.put('catalog', removed.items);
    if (this.shop) {
      const index = this.shop.catalog.findIndex((item) => item.sku === body.sku);
      if (index >= 0) this.shop.catalog.splice(index, 1);
    }
    return json(200, { removed: body.sku, count: removed.items.length });
  }

  async catalogPhoto(sku) {
    if (!/^U\d+$/.test(sku)) return json(404, { error: 'not found' });
    const items = (await this.ctx.storage.get('catalog')) ?? [];
    const item = items.find((entry) => entry.sku === sku);
    if (!item) return json(404, { error: 'not found' });
    const bytes = decodeBase64(item.image);
    if (!bytes) return json(500, { error: 'stored photo is unreadable' });
    return new Response(bytes, { headers: { 'content-type': item.contentType, 'cache-control': 'public, max-age=3600' } });
  }

  async recordOrder(req) {
    let body;
    try { body = await req.json(); } catch { return json(400, { error: 'bad json' }); }
    const log = (await this.ctx.storage.get('log')) ?? [];
    const marked = markOrder(log, body?.at);
    if (marked.error) return json(marked.error === 'try-on not found' ? 404 : 409, { error: marked.error });
    await this.ctx.storage.put('log', marked.log);
    return json(200, ownerView(marked.log));
  }

  // the shop keeps try-ons in memory; move them to storage so the owner view survives eviction
  async saveLog() {
    const fresh = this.shop.log?.splice(0) ?? [];
    if (fresh.length) await this.ctx.storage.put('log', [...((await this.ctx.storage.get('log')) ?? []), ...fresh].slice(-200));
  }

  async whatsapp(messages, budget) {
    const wa = this.wa ?? createWhatsApp({ token: this.env.WA_TOKEN });
    for (const m of messages) {
      // Meta redelivers webhooks; a repeated message id must not run (and pay for) a second try-on
      if (await this.ctx.storage.get(`wa:${m.id}`)) continue;
      await this.ctx.storage.put(`wa:${m.id}`, 1);
      let out;
      try {
        const msg = m.type === 'image'
          ? { type: 'image', ...(await wa.downloadImage(m.mediaId)) }
          : { type: 'text', text: m.type === 'text' ? m.text : '' };
        out = await run(this.shop, budget, `wa:${m.from}`, msg);
        await this.ctx.storage.put('spent', budget.spent);
        await this.saveLog();
      } catch (err) {
        console.error('whatsapp message failed', m.id, err.message);
        out = { text: "I couldn't read that photo. Please send it again as a photo (not a document)." };
      }
      try { await wa.send(m.phoneNumberId, m.from, out); } catch (err) { console.error('whatsapp send failed', m.id, err.message); }
    }
    return json(200, { ok: true });
  }
}

// What the owner follows up on: which pieces get tried and who tried them (last 4 characters only).
// `at` is the try-on timestamp already stored with the row. A failed try-on never becomes an order.
export function markOrder(log, at) {
  const i = log.findIndex((e) => e.at === at);
  if (i < 0) return { error: 'try-on not found' };
  if (log[i].status !== 'success') return { error: 'only a successful try-on can become an order' };
  const next = log.slice();
  next[i] = { ...log[i], order: true };
  return { log: next };
}

export function ownerView(log) {
  const byItem = {};
  for (const e of log) if (e.status === 'success') byItem[e.title] = (byItem[e.title] ?? 0) + 1;
  return {
    total: log.filter((e) => e.status === 'success').length,
    failed: log.filter((e) => e.status !== 'success').length,
    orders: log.filter((e) => e.order === true).length,
    byItem: Object.entries(byItem).map(([title, tries]) => ({ title, tries })).sort((a, b) => b.tries - a.tries),
    recent: log.slice(-10).reverse().map((e) => ({
      shopper: `${e.shopper.split(':')[0]} …${e.shopper.slice(-4)}`, title: e.title, status: e.status, at: e.at,
      ...(e.order === true && { order: true }),
    })),
  };
}

function ownerAllowed(req, env) {
  // a real shop has phone numbers in the log: no OWNER_TOKEN, no view. The public demo has neither.
  if (env.WA_TOKEN && !env.OWNER_TOKEN) return json(404, { error: 'not found' });
  if (env.OWNER_TOKEN && new URL(req.url).searchParams.get('token') !== env.OWNER_TOKEN) return json(401, { error: 'token required' });
  return null;
}

function owner(req, env) {
  return ownerAllowed(req, env) ?? env.DEMO.get(env.DEMO.idFromName('demo')).fetch(new Request('https://do/owner'));
}

async function saveCatalog(req, env) {
  const denied = ownerAllowed(req, env);
  if (denied) return denied;
  const body = await req.text();
  if (body.length > MAX_BODY) return json(413, { error: 'photo too large' });
  return env.DEMO.get(env.DEMO.idFromName('demo')).fetch(new Request('https://do/catalog', {
    method: 'POST', body, headers: { 'content-type': 'application/json' },
  }));
}

async function dropCatalog(req, env) {
  const denied = ownerAllowed(req, env);
  if (denied) return denied;
  const body = await req.text();
  return env.DEMO.get(env.DEMO.idFromName('demo')).fetch(new Request('https://do/catalog/remove', {
    method: 'POST', body, headers: { 'content-type': 'application/json' },
  }));
}

function catalogFile(req, env) {
  const sku = new URL(req.url).pathname.slice('/catalog/'.length);
  return env.DEMO.get(env.DEMO.idFromName('demo')).fetch(new Request(`https://do/catalog/${sku}`));
}

async function recordOrder(req, env) {
  const denied = ownerAllowed(req, env);
  if (denied) return denied;
  const body = await req.text();
  return env.DEMO.get(env.DEMO.idFromName('demo')).fetch(new Request('https://do/order', {
    method: 'POST', body, headers: { 'content-type': 'application/json' },
  }));
}

async function webhook(req, env, ctx) {
  if (!env.WA_TOKEN || !env.WA_APP_SECRET) return json(404, { error: 'whatsapp not configured' });
  if (req.method === 'GET') {
    const [code, text] = verifyHandshake(new URL(req.url).searchParams, env.WA_VERIFY_TOKEN);
    return new Response(text, { status: code });
  }
  if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await validSignature(raw, req.headers.get('x-hub-signature-256'), env.WA_APP_SECRET))) return json(401, { error: 'bad signature' });
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { return json(200, { ok: true }); } // signed but malformed: do not make Meta retry
  const messages = incoming(payload);
  if (messages.length) {
    const stub = env.DEMO.get(env.DEMO.idFromName('demo'));
    // a try-on takes ~20 s: answer Meta now and finish in the background
    ctx.waitUntil(stub.fetch(new Request('https://do/wa', { method: 'POST', body: JSON.stringify(messages) })));
  }
  return json(200, { ok: true });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/whatsapp') return webhook(req, env, ctx);
    if (url.pathname === '/api/owner' && req.method === 'GET') return owner(req, env);
    if (url.pathname === '/api/owner/order' && req.method === 'POST') return recordOrder(req, env);
    if (url.pathname === '/api/owner/catalog' && req.method === 'POST') return saveCatalog(req, env);
    if (url.pathname === '/api/owner/catalog/remove' && req.method === 'POST') return dropCatalog(req, env);
    if (url.pathname.startsWith('/catalog/')) return catalogFile(req, env);
    if (url.pathname !== '/api/message') return env.ASSETS.fetch(req);
    if (req.method !== 'POST') return json(404, { error: 'not found' });
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return json(413, { error: 'photo too large' });
    return env.DEMO.get(env.DEMO.idFromName('demo')).fetch(req);
  },
};
