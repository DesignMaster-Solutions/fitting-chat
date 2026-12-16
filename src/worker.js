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
    const budget = { spent: (await this.ctx.storage.get('spent')) ?? 0, max: Number(this.env.MAX_TRYONS ?? 15) };
    let body;
    try { body = await req.json(); } catch { return json(400, { error: 'bad json' }); }
    if (new URL(req.url).pathname === '/wa') return this.whatsapp(body, budget);
    try {
      const [code, out] = await reply(this.shop, budget, body);
      await this.ctx.storage.put('spent', budget.spent);
      return json(code, out);
    } catch {
      return json(400, { error: 'request failed' });
    }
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
      } catch (err) {
        console.error('whatsapp message failed', m.id, err.message);
        out = { text: "I couldn't read that photo. Please send it again as a photo (not a document)." };
      }
      try { await wa.send(m.phoneNumberId, m.from, out); } catch (err) { console.error('whatsapp send failed', m.id, err.message); }
    }
    return json(200, { ok: true });
  }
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
    if (url.pathname !== '/api/message') return env.ASSETS.fetch(req);
    if (req.method !== 'POST') return json(404, { error: 'not found' });
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return json(413, { error: 'photo too large' });
    return env.DEMO.get(env.DEMO.idFromName('demo')).fetch(req);
  },
};
