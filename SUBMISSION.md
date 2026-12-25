# Devpost submission: Fitting Chat (HackTheFashion Global'26)

SUBMITTED 17 Dec 2026: https://devpost.com/software/fitting-chat (deadline extended by the organizers: editable until 21 Jan 2027 23:45 UTC; judging 22-29 Jan, winners 31 Jan).

Field by field, ready to paste. Rules: https://hackthefashion-global-26.devpost.com/rules
Required materials (rules, "Required materials"): repo URL, text description, screenshots, a 1 to 3 minute public video, testing access. Each one is mapped below.

## Project name
Fitting Chat

## Elevator pitch (200 chars)
A boutique that sells through WhatsApp can't show a shopper how a dress fits. Fitting Chat brings the Clothsy try-on into that chat: send a selfie, pick a number, get yourself wearing it back.

## Track
E-Commerce Integration

## Video (1:42, public)
https://youtu.be/p68xGxmWPeY

## Try it out (testing access, free until judging ends)
- Live demo: https://fitting-chat.designmaster.workers.dev (tap **Sample** to use the AI-generated demo shopper instead of your own photo; capped at 15 try-ons so the key can't be drained)
- Code: https://github.com/DesignMaster-Solutions/fitting-chat

## Screenshots (upload in this order)
1. `demo/before-after.jpg`: shopper photo and the try-on returned in the chat
2. `demo/public-page.png`: the public demo, consent step
3. `demo/simulator.png`: full run in the web chat
4. `demo/result-public.jpg`: the Clothsy result as the shopper receives it

## Built with
clothsy-ai, javascript, node.js, cloudflare-workers, durable-objects, whatsapp-cloud-api

## About the project

### Inspiration
A boutique owner who sells through WhatsApp gets the same question all day: "will this look good on me?", and all she can do is describe it. Clothsy already ships a Shopify app and a WooCommerce plugin, so a shop with a product page is covered. A large share of small fashion sellers in Brazil and India never had a product page: the catalog is a set of photos, the checkout is a conversation and payment is a Pix or UPI transfer. Nobody brings the try-on to them.

### What it does
The shopper writes to the shop's number. Before any photo is accepted, the bot asks for a YES (18 or older, agrees that the photo is processed by an AI try-on service); a photo sent before that is dropped, never uploaded. She sends a full-body photo, gets the numbered catalog, replies with a number and receives a photo of herself wearing that piece, labelled as an AI preview, in the same chat. If a try-on fails she is told, and the owner sees it in the log.

### How we built it
One `handle()` function runs the whole conversation, and three front doors call it: a local web simulator (`src/server.js`), the public Cloudflare Worker for judges (`src/worker.js`, one Durable Object keeps chat sessions and a stored try-on budget) and a WhatsApp Cloud API webhook (`src/whatsapp.js`). The photo goes up with `images.upload`; the pick calls `tryons.run` with the photo id, the garment, the product title (the Clothsy docs say the title improves placement) and `consent: true`. The API key lives only on the server.

### Challenges we ran into
- WhatsApp expects a 200 within seconds, and a try-on takes about 20 s. The webhook answers first and runs the try-on after (`waitUntil`), and a redelivered message id never pays for a second try-on.
- A public demo with a paid API key can be drained by one script. The budget is stored in the Durable Object, not in memory, so restarts don't reset it.
- Consent had to come before the upload, not after: the flow drops any photo that arrives before the YES.

### Accomplishments that we're proud of
- 3 of 3 real Clothsy try-ons succeeded, 17.3 to 19.0 s from picking a number to the photo coming back (`node scripts/measure.mjs`, rows in `demo/measurements.jsonl`). A run recorded on a real phone against the public demo came back in about 23 s.
- 24 automated tests, no API key needed; the WhatsApp signature check and the dedupe were each seen failing when removed.

### What we learned
The try-on is the easy part to show and the hard part to place: the chat has to carry consent, a catalog without product pages, a 20 s wait and a failure the shopper can understand, or the result never reaches her.

### What's next for Fitting Chat
The owner page (https://fitting-chat.designmaster.workers.dev/owner) already shows the most tried pieces and the shoppers to follow up. From the same page the owner adds a catalog photo with a title, and the next chat offers that piece for try-on; she can remove it, and she can mark a successful try-on as an order (a failed one cannot be marked). Next: one real boutique on its own WhatsApp number, to measure how many try-ons turn into orders.

### New project
Started on 15 Dec 2026, inside the submission period (first commit in the repo history).

### People's images
The demo shopper is a fictional, AI-generated adult and the dress is an AI-generated product photo. No real people, minors or public figures appear in the demo or the video.

- Fórum do evento (R1205): aba Discussions de volta em 19/12/2026 00:2x; formulário preenchido no MiniPC, parado no reCAPTCHA de imagens (lembrete 55D117DB). Post não feito.
- 21/12 10:0x: tópico de feedback publicado (reCAPTCHA passou sem desafio): https://hackthefashion-global-26.devpost.com/forum_topics/46275-feedback-wanted-clothsy-try-on-inside-a-shop-s-whatsapp-chat-public-demo-no-sign-up
