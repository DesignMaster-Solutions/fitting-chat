// Real end-to-end run of the chat flow against the Clothsy API.
// Usage: CLOTHSY_API_KEY=... node scripts/measure.mjs <person.png> <garment.png> "<garment title>" [runs]
// Appends one JSON line per run to demo/measurements.jsonl (status, latency, resultUrl) and prints a summary.
import { readFile, appendFile, writeFile } from 'node:fs/promises';
import { Clothsy } from 'clothsy-ai';
import { createShop } from '../src/flow.js';

const [personPath, garmentPath, title, runsArg] = process.argv.slice(2);
if (!personPath || !garmentPath || !title) {
  console.error('usage: node scripts/measure.mjs <person.png> <garment.png> "<title>" [runs]');
  process.exit(2);
}
const runs = Number(runsArg ?? 1);
const type = (p) => (p.endsWith('.png') ? 'image/png' : 'image/jpeg');
const clothsy = new Clothsy();

const garment = await clothsy.images.upload(await readFile(garmentPath), { contentType: type(garmentPath) });
const shop = createShop({ catalog: [{ sku: 'G1', title, imageId: garment.id }], clothsy });
const person = { type: 'image', bytes: await readFile(personPath), contentType: type(personPath) };

let ok = 0;
for (let i = 0; i < runs; i++) {
  const who = `measure-${Date.now()}-${i}`;
  await shop.handle(who, { type: 'text', text: 'YES' });
  await shop.handle(who, person);
  const t0 = Date.now();
  const out = await shop.handle(who, { type: 'text', text: '1' });
  const row = { at: new Date().toISOString(), title, ms: Date.now() - t0, status: out.imageUrl ? 'success' : 'failed', resultUrl: out.imageUrl ?? null, log: shop.log.at(-1) };
  if (out.imageUrl) {
    ok++;
    const res = await fetch(out.imageUrl);
    if (res.ok) await writeFile(`demo/result-${i}.jpg`, Buffer.from(await res.arrayBuffer()));
  }
  await appendFile('demo/measurements.jsonl', JSON.stringify(row) + '\n');
  console.log(JSON.stringify(row));
}
console.log(`success ${ok}/${runs}`);
process.exit(ok === runs ? 0 : 1);
