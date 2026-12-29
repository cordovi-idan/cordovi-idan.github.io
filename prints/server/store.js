import catalog from '../catalog.json';
import { seal, unseal, Refuse } from './util.js';
import { dpi } from '../image.js';

export { catalog };

const DEFAULTS = {
  open: false,
  mode: 'test',                 // test = PayPal sandbox and Prodigi sandbox; live = real money and real prints
  supplier: 'studio',           // studio | prodigi
  prices: Object.fromEntries(catalog.sizes.map((s) => [s.id, s.price])),
  costs: Object.fromEntries(catalog.sizes.map((s) => [s.id, 0])), // what the supplier takes, for the owner's eyes only
  deliveryText: catalog.deliveryText,
  business: { name: '', number: '', vat: false, address: '', phone: '', email: '' },
  alertEmail: '',
  mailFrom: '',
  paypalClientId: { test: '', live: '' },
  studio: { name: '', channel: 'email', email: '', webhook: '' },
  prodigi: { shipping: 'Standard' },
  receipts: { on: false },
};
export const SECRETS = ['paypalSecret:test', 'paypalSecret:live', 'prodigiKey:test', 'prodigiKey:live', 'resendKey', 'webhookSecret', 'morningId:test', 'morningId:live', 'morningSecret:test', 'morningSecret:live'];

let ready;
export function init(env) {
  return (ready ??= (async () => {
    await env.DB.batch([
      'CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, sort INTEGER, data TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS hits (key TEXT PRIMARY KEY, n INTEGER, until INTEGER)',
      `CREATE TABLE IF NOT EXISTS orders (
        no INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL, supplier TEXT NOT NULL,
        total INTEGER NOT NULL, data TEXT NOT NULL, paypal TEXT, capture TEXT, ref TEXT, tracking TEXT, carrier TEXT,
        receipt TEXT, error TEXT, attempts INTEGER DEFAULT 0, next_try INTEGER DEFAULT 0, locked INTEGER DEFAULT 0, reminded INTEGER DEFAULT 0,
        created INTEGER NOT NULL, paid_at INTEGER, sent_at INTEGER, shipped_at INTEGER, checked INTEGER DEFAULT 0)`,
      'CREATE INDEX IF NOT EXISTS orders_status ON orders (status, next_try)',
    ].map((q) => env.DB.prepare(q)));
    const seeded = await env.DB.prepare("SELECT value FROM settings WHERE key='seeded'").first();
    if (!seeded) {
      await env.DB.batch([
        ...catalog.photos.map((p, i) => env.DB.prepare('INSERT OR IGNORE INTO photos (id, sort, data) VALUES (?,?,?)').bind(p.id, i, JSON.stringify({ ...p, seeded: true, rights: catalog.rights.notice }))),
        env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('seeded','1')"),
      ]);
    }
  })().catch((e) => { ready = undefined; throw e; }));
}

export async function settings(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key='shop'").first();
  const s = row ? JSON.parse(row.value) : {};
  const out = structuredClone(DEFAULTS);
  for (const k in out) if (k in s) out[k] = typeof out[k] === 'object' ? { ...out[k], ...s[k] } : s[k];
  return out;
}
const put = (env, key, value) => env.DB.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, value).run();
export async function saveSettings(env, patch) {
  const now = await settings(env);
  for (const k in patch) {
    if (!(k in DEFAULTS)) continue;
    const d = DEFAULTS[k];
    if (typeof d === 'object') { for (const j in patch[k]) if (j in d && typeof patch[k][j] === typeof d[j]) now[k][j] = clean(patch[k][j]); }
    else if (typeof patch[k] === typeof d) now[k] = clean(patch[k]);
  }
  if (!['test', 'live'].includes(now.mode)) throw new Refuse('מצב לא מוכר');
  if (!['studio', 'prodigi'].includes(now.supplier)) throw new Refuse('ספק לא מוכר');
  for (const v of Object.values(now.prices)) if (!Number.isInteger(v) || v < 1 || v > 100000) throw new Refuse('מחיר חייב להיות מספר שלם וחיובי');
  for (const v of Object.values(now.costs)) if (!(v >= 0 && v <= 100000)) throw new Refuse('עלות חייבת להיות מספר חיובי');
  await put(env, 'shop', JSON.stringify(now));
  return now;
}
const clean = (v) => (typeof v === 'string' ? v.trim().slice(0, 500) : v);

export async function secret(env, key) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind('secret:' + key).first();
  if (!row) return '';
  try { return await unseal(env, row.value); } catch { return ''; } // the password changed: the key has to be entered again
}
export async function saveSecret(env, key, value) {
  if (!SECRETS.includes(key)) throw new Refuse('מפתח לא מוכר');
  if (!value) return env.DB.prepare('DELETE FROM settings WHERE key=?').bind('secret:' + key).run();
  return put(env, 'secret:' + key, await seal(env, String(value).trim()));
}
export async function haveSecrets(env) {
  const out = {};
  for (const k of SECRETS) out[k] = !!(await secret(env, k));
  return out;
}

/** Counts a use of `key` and refuses past `max` within `minutes`. */
export async function limit(env, key, max, minutes) {
  const now = Date.now();
  const row = await env.DB.prepare(`INSERT INTO hits (key, n, until) VALUES (?1, 1, ?2) ON CONFLICT(key) DO UPDATE SET
    n = CASE WHEN until < ?3 THEN 1 ELSE n + 1 END, until = CASE WHEN until < ?3 THEN ?2 ELSE until END RETURNING n`).bind(key, now + minutes * 60000, now).first();
  if (row.n > max) throw new Refuse('יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות', 429);
}

export async function photos(env) {
  const { results } = await env.DB.prepare('SELECT * FROM photos ORDER BY sort, id').all();
  return results.map((r) => ({ ...JSON.parse(r.data), id: r.id, sort: r.sort }));
}
export async function savePhoto(env, p) {
  const { id, sort, ...data } = p;
  await env.DB.prepare('INSERT INTO photos (id, sort, data) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET sort=excluded.sort, data=excluded.data').bind(id, sort ?? 0, JSON.stringify({ ...data, rights: catalog.rights.notice })).run();
}
/** The sizes a photo may be sold in: right shape, and enough pixels in the uploaded print file. */
export const sizesFor = (p) => (!p.file ? [] : catalog.sizes.filter((s) => s.square === (p.shape === 'square') && dpi(s, p.file.px) >= catalog.minDpi).map((s) => s.id));
/** The sizes a photo is sold in right now. Prodigi has upright products only, so there a landscape photo also needs its copy that lies on its side. */
export const forSale = (p, s) => (p.hidden || (s.supplier === 'prodigi' && p.shape === 'landscape' && !p.file?.turned) ? [] : sizesFor(p));

export async function order(env, id) {
  const r = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(id).first();
  return r && { ...r, data: JSON.parse(r.data) };
}
export const orderNo = (o) => 'C' + String(1000 + o.no);
