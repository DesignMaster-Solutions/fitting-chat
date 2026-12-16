// Web chat simulator for judges: same handle() as the WhatsApp adapter, no phone needed.
// Usage: CLOTHSY_API_KEY=... node src/server.js   (PORT, MAX_TRYONS optional)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const MAX_BODY = 8 * 1024 * 1024; // a phone photo in base64 fits; anything larger is refused
const page = fileURLToPath(new URL('../public/index.html', import.meta.url));

export function createServer({ shop, maxTryons }) {
  let spent = 0;
  return http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) return send(200, await readFile(page, 'utf8'), 'text/html; charset=utf-8');
      if (req.method !== 'POST' || req.url !== '/api/message') return send(404, { error: 'not found' });

      let size = 0;
      const chunks = [];
      for await (const c of req) {
        size += c.length;
        if (size <= MAX_BODY) chunks.push(c); // keep draining so the client is not cut mid-upload
      }
      if (size > MAX_BODY) return send(413, { error: 'photo too large' });
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const shopper = String(body.shopper ?? '').slice(0, 64);
      if (!shopper) return send(400, { error: 'shopper required' });

      const msg = body.image
        ? { type: 'image', bytes: Buffer.from(String(body.image), 'base64'), contentType: body.contentType === 'image/png' ? 'image/png' : 'image/jpeg' }
        : { type: 'text', text: String(body.text ?? '').slice(0, 500) };

      // shortcut: any numeric reply counts against the budget (even without a photo yet); fine for a judge demo.
      if (msg.type === 'text' && /^\s*\d+\s*$/.test(msg.text)) {
        if (spent >= maxTryons) return send(200, { text: 'This public demo budget of try-ons is used up. The recorded results are in the README and the video.' });
        spent++;
      }
      return send(200, await shop.handle(`web:${shopper}`, msg));
    } catch (err) {
      return send(400, { error: err instanceof SyntaxError ? 'bad json' : 'request failed' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { Clothsy } = await import('clothsy-ai');
  const { createShop } = await import('./flow.js');
  const clothsy = new Clothsy();
  const dress = new URL('../demo/img/dress.png', import.meta.url);
  const garment = await clothsy.images.upload(await readFile(dress), { contentType: 'image/png' });
  const shop = createShop({ catalog: [{ sku: 'G1', title: 'Terracotta linen midi dress', imageId: garment.id }], clothsy });
  const port = Number(process.env.PORT ?? 8080);
  createServer({ shop, maxTryons: Number(process.env.MAX_TRYONS ?? 5) }).listen(port, () => console.log(`fitting-chat simulator on :${port}`));
}
