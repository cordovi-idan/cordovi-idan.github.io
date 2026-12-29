const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const id = (n = 16) => b64(crypto.getRandomValues(new Uint8Array(n)));
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/** An error that is safe to show to the person who caused it. What a customer may meet comes as [Hebrew, English]; the admin screen is in Hebrew only. */
export class Refuse extends Error {
  constructor(words, status = 400, extra = {}) { const [he, en] = [words].flat(); super(he); this.en = en; this.status = status; this.extra = extra; }
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
export async function hmac(secret, text) {
  return b64(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(text)));
}
/** Compares in constant time, whatever the lengths. */
export async function same(a, b) {
  const k = id();
  const [x, y] = await Promise.all([hmac(k, String(a)), hmac(k, String(b))]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}

const root = (env) => {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) throw new Refuse('צריך להגדיר בשרת סיסמת ניהול (ADMIN_PASSWORD) באורך 12 תווים לפחות', 503);
  return env.ADMIN_PASSWORD;
};
export const sign = async (env, text) => hmac(await hmac(root(env), 'sign'), text);

async function boxKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(await hmac(root(env), 'box')));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return b64(iv) + '.' + b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await boxKey(env), enc.encode(text)));
}
export async function unseal(env, sealed) {
  const [iv, body] = sealed.split('.');
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await boxKey(env), unb64(body)));
}

/** A link to one print file of one order, for the printer only. It depends on nothing but the order, so that a repeated send is word for word the same and gets recognised as a repeat. */
export async function fileUrl(env, o, n) {
  const exp = Math.floor(o.paid_at / 1000) + 90 * 86400;
  return `${o.data.origin}/api/file/${o.id}/${n}?e=${exp}&s=${await sign(env, `file:${o.id}:${n}:${exp}`)}`;
}

/** fetch with a time limit. Anything without an HTTP answer throws with `unknown: true`: it may or may not have happened. */
export async function call(url, init = {}) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw Object.assign(new Error(`אין תשובה מ-${new URL(url).hostname}`), { unknown: true });
  }
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 400) }; }
  return { ok: res.ok, status: res.status, body };
}
