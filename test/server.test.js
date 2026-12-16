import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.js';

function fakeShop() {
  const seen = [];
  return {
    seen,
    handle: async (shopper, msg) => {
      seen.push([shopper, msg.type, msg.type === 'image' ? msg.bytes.length : msg.text, msg.contentType]);
      return msg.type === 'image' ? { text: 'menu' } : { text: 'ok', imageUrl: msg.text === '1' ? 'https://cdn.example/r.jpg' : undefined };
    },
  };
}

async function start(opts) {
  const server = createServer(opts);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

test('text and photo messages reach the same handle() the chat uses', async () => {
  const shop = fakeShop();
  const { server, base } = await start({ shop, maxTryons: 5 });
  try {
    const post = (b) => fetch(`${base}/api/message`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
    assert.deepEqual(await post({ shopper: 'judge-1', text: 'YES' }), { text: 'ok' });
    const img = Buffer.from([9, 8, 7, 6]).toString('base64');
    assert.deepEqual(await post({ shopper: 'judge-1', image: img, contentType: 'image/png' }), { text: 'menu' });
    const out = await post({ shopper: 'judge-1', text: '1' });
    assert.equal(out.imageUrl, 'https://cdn.example/r.jpg');
    assert.deepEqual(shop.seen[1], ['web:judge-1', 'image', 4, 'image/png']);
  } finally { server.close(); }
});

test('try-on budget stops paid calls once spent', async () => {
  const shop = fakeShop();
  const { server, base } = await start({ shop, maxTryons: 1 });
  try {
    const post = (b) => fetch(`${base}/api/message`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
    await post({ shopper: 'a', text: '1' });
    const out = await post({ shopper: 'a', text: '1' });
    assert.match(out.text, /demo budget/i);
    assert.equal(shop.seen.length, 1);
  } finally { server.close(); }
});

test('serves the chat page and rejects oversized bodies', async () => {
  const { server, base } = await start({ shop: fakeShop(), maxTryons: 1 });
  try {
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Fitting Chat/);
    const big = await fetch(`${base}/api/message`, { method: 'POST', body: 'x'.repeat(9 * 1024 * 1024) });
    assert.equal(big.status, 413);
  } finally { server.close(); }
});
