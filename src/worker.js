// Public judge demo on Cloudflare Workers: one Durable Object keeps chat sessions and the
// try-on budget, so a shopper's consent and photo survive between requests.
import { Clothsy } from 'clothsy-ai';
import { createShop } from './flow.js';
import { reply } from './api.js';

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
    try {
      const [code, out] = await reply(this.shop, budget, body);
      await this.ctx.storage.put('spent', budget.spent);
      return json(code, out);
    } catch {
      return json(400, { error: 'request failed' });
    }
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/api/message') return env.ASSETS.fetch(req);
    if (req.method !== 'POST') return json(404, { error: 'not found' });
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return json(413, { error: 'photo too large' });
    return env.DEMO.get(env.DEMO.idFromName('demo')).fetch(req);
  },
};
