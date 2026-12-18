// Public judge demo on Cloudflare Workers: one Durable Object keeps chat sessions and the
// try-on budget, so a shopper's consent and photo survive between requests.
// The same object also answers the WhatsApp Cloud API webhook when WA_* secrets are set.
import { Clothsy } from 'clothsy-ai';
import { createShop } from './flow.js';
import { reply, run } from './api.js';
import { verifyHandshake, validSignature, incoming, createWhatsApp } from './whatsapp.js';

const MAX_BODY = 8 * 1024 * 1024;
const json = (code, body) => Response.json(body, { status: code });

export class Demo {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(req) {
    if (!this.shop) {
      const garment = `${new URL(req.url).origin}/img/dress.jpg`;
      this.shop = createShop({
        catalog: [{ sku: 'G1', title: 'Terracotta linen midi dress', imageUrl: garment }],
        clothsy: new Clothsy({ apiKey: this.env.CLOTHSY_API_KEY }),
      });
    }
    // the budget is stored, so an evicted object does not hand out a fresh set of paid try-ons
    const path = new URL(req.url).pathname;
    if (path === '/owner') return json(200, ownerView((await this.ctx.storage.get('log')) ?? []));
    if (path === '/order' && req.method === 'POST') return this.recordOrder(req);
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
    if (url.pathname !== '/api/message') return env.ASSETS.fetch(req);
    if (req.method !== 'POST') return json(404, { error: 'not found' });
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return json(413, { error: 'photo too large' });
    return env.DEMO.get(env.DEMO.idFromName('demo')).fetch(req);
  },
};
