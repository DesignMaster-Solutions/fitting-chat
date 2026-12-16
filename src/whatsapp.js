// WhatsApp Cloud API transport for the same handle() the web demo uses.
// Web Crypto + fetch only, so it runs on Workers and Node 18+ without an SDK.

const enc = new TextEncoder();

// GET handshake Meta sends when the webhook URL is registered.
export function verifyHandshake(params, verifyToken) {
  const ok = verifyToken && params.get('hub.mode') === 'subscribe' && params.get('hub.verify_token') === verifyToken;
  return ok ? [200, params.get('hub.challenge') ?? ''] : [403, 'forbidden'];
}

// X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(raw body, app secret). Must be the raw bytes, never re-serialized JSON.
export async function validSignature(rawBody, header, appSecret) {
  if (!appSecret || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, typeof rawBody === 'string' ? enc.encode(rawBody) : rawBody));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  const got = header.slice(7).toLowerCase();
  if (got.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i); // constant time
  return diff === 0;
}

// Flatten a delivery into the messages we act on. Other types (audio, sticker, status updates) are skipped.
export function incoming(payload) {
  const out = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      for (const m of v.messages ?? []) {
        const base = { id: m.id, from: m.from, phoneNumberId: v.metadata?.phone_number_id };
        if (m.type === 'text') out.push({ ...base, type: 'text', text: String(m.text?.body ?? '').slice(0, 500) });
        else if (m.type === 'image' && m.image?.id) out.push({ ...base, type: 'image', mediaId: m.image.id, contentType: m.image.mime_type });
        else out.push({ ...base, type: 'other' });
      }
    }
  }
  return out;
}

export function createWhatsApp({ token, graph = 'https://graph.facebook.com/v21.0', fetch: f = fetch, maxPhoto = 8 * 1024 * 1024 }) {
  const auth = { Authorization: `Bearer ${token}` };
  const must = async (res, what) => {
    if (!res.ok) throw Object.assign(new Error(`${what} failed: HTTP ${res.status}`), { status: res.status });
    return res;
  };

  // GET /{media-id} returns a short-lived URL that also needs the bearer token.
  async function downloadImage(mediaId) {
    const info = await (await must(await f(`${graph}/${mediaId}`, { headers: auth }), 'media lookup')).json();
    const res = await must(await f(info.url, { headers: auth }), 'media download');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > maxPhoto) throw Object.assign(new Error('photo too large'), { code: 'too_large' });
    return { bytes, contentType: info.mime_type === 'image/png' ? 'image/png' : 'image/jpeg' };
  }

  async function send(phoneNumberId, to, out) {
    const body = out.imageUrl
      ? { messaging_product: 'whatsapp', to, type: 'image', image: { link: out.imageUrl, caption: out.text } }
      : { messaging_product: 'whatsapp', to, type: 'text', text: { body: out.text } };
    await must(await f(`${graph}/${phoneNumberId}/messages`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), 'send');
  }

  return { downloadImage, send };
}
