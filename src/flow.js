// Chat flow for one shop: consent -> photo -> pick item -> Clothsy try-on -> reply.
// Transport-agnostic: the WhatsApp webhook and the web simulator both call handle().

const CONSENT =
  'Hi! I can show you wearing any piece from our catalog. Before you send a photo: ' +
  'are you 18 or older, and do you agree that your photo is processed by an AI try-on service ' +
  '(deleted by the service within 24 h)? Reply YES or NO.';

export function createShop({ catalog, clothsy }) {
  const sessions = new Map(); // shopper -> { consent, imageId }
  const log = [];
  const menu = () =>
    'Which piece do you want to try? Reply with the number:\n' +
    catalog.map((item, i) => `${i + 1}. ${item.title}`).join('\n');

  async function handle(shopper, msg) {
    const s = sessions.get(shopper) ?? { consent: null, imageId: null };
    sessions.set(shopper, s);
    const text = msg.type === 'text' ? msg.text.trim().toLowerCase() : '';

    if (s.consent !== true) {
      if (text === 'yes') { s.consent = true; return { text: 'Thanks! Now send a full-body photo of yourself.' }; }
      if (text === 'no') { s.consent = false; return { text: "No problem, I won't process any photo. You can still ask about sizes and prices here." }; }
      if (s.consent === false) return { text: "I won't process photos without your YES." };
      return { text: CONSENT }; // photo before consent is dropped, never uploaded
    }

    if (msg.type === 'image') {
      const { id } = await clothsy.images.upload(msg.bytes, { contentType: msg.contentType ?? 'image/jpeg' });
      s.imageId = id;
      return { text: menu() };
    }
    if (!s.imageId) return { text: 'Send a full-body photo first.' };

    const item = catalog[Number(text) - 1];
    if (!item) return { text: menu() };

    try {
      const tryon = await clothsy.tryons.run({
        person: { imageId: s.imageId },
        garment: item.imageId ? { imageId: item.imageId } : { url: item.imageUrl },
        title: item.title,
        consent: true,
      });
      log.push({ shopper, sku: item.sku, title: item.title, status: 'success', at: Date.now() });
      return {
        imageUrl: tryon.resultUrl,
        text: `Here you are in the ${item.title} (AI-generated preview). Reply with another number to try more, or ask for your size.`,
      };
    } catch (err) {
      log.push({ shopper, sku: item.sku, title: item.title, status: 'failed', code: err.code ?? 'unknown', at: Date.now() });
      const text = "That try-on didn't work this time (no credit was used). Reply with the number again or pick another piece.";
      if (!item.exampleUrl) return { failed: true, text };
      return { failed: true, imageUrl: item.exampleUrl, text: `${text} Meanwhile, this is a result recorded earlier with our AI-generated sample shopper, not your photo.` };
    }
  }

  return { handle, log, catalog };
}
