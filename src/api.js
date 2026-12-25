// Shared POST /api/message logic for the Node simulator and the Cloudflare Worker.
// budget = { spent, max } is mutated in place so each host keeps its own counter.

export async function reply(shop, budget, body) {
  if (!body || typeof body !== 'object') return [400, { error: 'bad json' }];
  const shopper = String(body.shopper ?? '').slice(0, 64);
  if (!shopper) return [400, { error: 'shopper required' }];

  const msg = body.image
    ? { type: 'image', bytes: Uint8Array.from(atob(String(body.image)), (c) => c.charCodeAt(0)), contentType: body.contentType === 'image/png' ? 'image/png' : 'image/jpeg' }
    : { type: 'text', text: String(body.text ?? '').slice(0, 500) };

  return [200, await run(shop, budget, `web:${shopper}`, msg)];
}

// Budget gate shared by the web demo and the WhatsApp webhook.
export async function run(shop, budget, shopper, msg) {
  // shortcut: any numeric reply counts against the budget (even without a photo yet); fine for a judge demo.
  if (msg.type === 'text' && /^\s*\d+\s*$/.test(msg.text)) {
    if (budget.spent >= budget.max) return { text: 'This public demo budget of try-ons is used up. The recorded results are in the README and the video.' };
    budget.spent++;
  }
  const { failed, ...out } = await shop.handle(shopper, msg);
  if (failed) budget.spent--; // Clothsy refunds failed try-ons; an outage must not use up the demo
  return out;
}
