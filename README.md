# Fitting Chat

**A boutique owner who sells through WhatsApp gets the same question all day: "will this look good on me?", and all she can do is describe it.** Fitting Chat lets the shopper send a selfie in that same chat, pick a piece by number, and get back a photo of herself wearing it before she asks for the price.

Built for [HackTheFashion Global'26](https://hackthefashion-global-26.devpost.com/) on the [Clothsy AI try-on API](https://clothsyai.fabricvton.com/docs/api). Track: E-Commerce Integration. New project, started 15 Dec 2026, inside the submission period.

![Shopper photo and the AI try-on returned in the chat](demo/before-after.jpg)

## Why chat, not a store plugin

Clothsy already ships a Shopify app and a WooCommerce plugin: if the shop has a product page, the try-on button goes there. A large share of small fashion sellers in Brazil and India never had a product page. The catalog is a set of photos, the checkout is a conversation, and payment is a Pix or UPI transfer. Fitting Chat takes the try-on to that conversation.

## How it works

1. The shopper writes to the shop's number.
2. Before any photo is accepted, the bot asks for a YES: she is 18 or older and agrees that her photo is processed by an AI try-on service. A photo sent before that YES is dropped, never uploaded.
3. She sends a full-body photo. The server uploads it with `images.upload` and replies with the numbered catalog.
4. She replies with a number. The server calls `tryons.run` with the photo id, the garment URL, the **product title** (the docs say the title improves placement) and `consent: true`.
5. The result comes back in the chat, labelled as an AI-generated preview. A failed try-on is told to the shopper (Clothsy refunds the credit, and the demo budget is given back too) and logged for the owner. It is never swallowed. While the try-on service is down, the public demo shows a result recorded earlier with the sample shopper, labelled as such.

The API key lives only on the server. Neither the chat client nor this repo ever sees it.

## Status

- [x] Chat flow with consent gate, catalog menu, try-on call and failure path: `src/flow.js`, 5 tests in `test/flow.test.js` (`npm test`).
- [x] Clothsy API key (account created 15 Dec 2026, server-side only).
- [x] First real try-ons through the same `handle()` the chat uses: **3/3 succeeded, 17.3 to 19.0 s each** from the shopper picking a number to the photo coming back (`node scripts/measure.mjs`, rows in `demo/measurements.jsonl`). Before and after: `demo/before-after.jpg`.
- [x] Web chat simulator for judges: `src/server.js` + `public/index.html`, same `handle()`, no phone needed. The key stays on the server and a try-on budget (`MAX_TRYONS`) caps paid calls; 3 tests in `test/server.test.js`. Run end to end on 15 Dec 2026 from a browser on another machine: consent, photo, pick, try-on back in the chat (`demo/simulator.png`).
- [x] Public demo for judges: **https://fitting-chat.designmaster.workers.dev** (Cloudflare Worker + one Durable Object that keeps chat sessions and a stored try-on budget, `MAX_TRYONS=15`; key as a Worker secret). Tap **Sample** to send the AI-generated demo shopper instead of your own photo. `src/worker.js`, 2 tests in `test/worker.test.js`.
- [x] WhatsApp Cloud API webhook on the same Worker (`/whatsapp`, `src/whatsapp.js`): GET verify handshake, `X-Hub-Signature-256` checked on the raw body (401 otherwise), photo pulled from the Graph media endpoint and handed to the same `handle()`, try-on sent back as an image with the AI caption. Meta's ~20 s try-on runs after the 200 (`waitUntil`), and a redelivered message id never pays for a second try-on. 6 tests in `test/whatsapp.test.js`, with the dedupe and signature checks each seen failing when removed. Turned on by the `WA_TOKEN`, `WA_APP_SECRET` and `WA_VERIFY_TOKEN` secrets of the shop's own Meta app; the public demo has none, so the route answers 404 there.
- [x] Owner view: **https://fitting-chat.designmaster.workers.dev/owner.html** (link in the chat header). Try-ons done and failed, most tried pieces, and the latest shoppers to follow up, with only the last 4 characters of their id. Stored in the Durable Object (last 200), so it survives restarts. On a real WhatsApp shop it stays closed unless `OWNER_TOKEN` is set and passed as `?token=`. 2 tests in `test/worker.test.js`, both seen failing first.
- [x] Owner marks which successful try-on became an order (`POST /api/owner/order`, same token as the view). A failed try-on stays unmarked. The count is on the owner page. 2 tests in `test/worker.test.js`.
- [x] Owner adds a catalog photo (`POST /api/owner/catalog`, same token as the view). A jpeg or png with a title is stored and the next chat lists it; an empty title, a non-image or a wrong token does not change the catalog. The photo is public at `/catalog/<sku>` so Clothsy can fetch the garment. The demo dress stays. 3 tests in `test/worker.test.js`.
- [x] Demo video (1:42): **https://youtu.be/p68xGxmWPeY**. The before/after opens the video; the middle is a real run recorded on 16 Dec 2026 on a Redmi phone against the public demo (consent, Sample photo, pick 1, Clothsy try-on back in about 23 s). Source: `video/demo.json` + `video/raw.mp4`.

## Run

```sh
npm test                                              # 24 tests, no API key needed
CLOTHSY_API_KEY=... MAX_TRYONS=5 node src/server.js   # web chat simulator on :8080
```

## People's images

Only adults who said YES in the chat. The demo shopper in `demo/img/person.png` is a fictional, AI-generated adult, not a real person; the dress is an AI-generated product photo. No minors, no public figures.

## License

MIT
