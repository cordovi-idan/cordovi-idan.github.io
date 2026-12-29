import catalog from '../catalog.json';
import { MARKETS, kept } from '../common.js';
import { seal, unseal, Refuse } from './util.js';
import { dpi } from '../image.js';

export { catalog };

const everywhere = (fn) => Object.fromEntries(Object.keys(MARKETS).map((m) => [m, fn(m)]));
const DEFAULTS = {
  open: false,
  mode: 'test',                 // test = PayPal sandbox and Prodigi sandbox; live = real money and real prints
  supplier: 'studio',           // for orders in Israel: studio | prodigi. Abroad it is always Prodigi
  markets: everywhere((m) => m === 'il'), // where the shop sells
  prices: catalog.prices,       // in the currency of each market; 0 = this size is not sold there
  costs: everywhere(() => Object.fromEntries(catalog.sizes.map((s) => [s.id, 0]))), // what the supplier takes, for the owner's eyes only
  checked: everywhere(() => 0), // when Prodigi was last asked for its price
  days: catalog.days,           // working days until the parcel arrives
  business: { name: '', nameEn: '', number: '', vat: false, address: '', addressEn: '', phone: '', email: '', euVat: '', ukVat: '', euPerson: 'Prodigi B.V., Jan van Riebeeckweg 15, 5928 LG Venlo, Netherlands' },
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

/** Copies what fits the shape of the settings, and nothing else. */
function lay(now, patch, shape) {
  for (const k in patch) {
    if (!Object.hasOwn(shape, k) || typeof patch[k] !== typeof shape[k]) continue;
    if (typeof shape[k] === 'object') lay(now[k], patch[k], shape[k]);
    else now[k] = typeof patch[k] === 'string' ? patch[k].trim().slice(0, 500) : patch[k];
  }
  return now;
}
export async function settings(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key='shop'").first();
  return lay(structuredClone(DEFAULTS), row ? JSON.parse(row.value) : {}, DEFAULTS);
}
/** The settings with a change in them, checked but not saved. */
export function change(s, patch) {
  const now = lay(structuredClone(s), patch, DEFAULTS), numbers = (x) => Object.values(x).flatMap((v) => Object.values(v));
  if (!['test', 'live'].includes(now.mode)) throw new Refuse('מצב לא מוכר');
  if (!['studio', 'prodigi'].includes(now.supplier)) throw new Refuse('ספק לא מוכר');
  if (!numbers(now.prices).every((v) => Number.isInteger(v) && v >= 0 && v <= 100000)) throw new Refuse('מחיר חייב להיות מספר שלם. אפס פירושו שהמידה לא נמכרת');
  if (!numbers(now.costs).every((v) => v >= 0 && v <= 100000)) throw new Refuse('עלות חייבת להיות מספר חיובי');
  if (!Object.values(now.days).every((v) => Number.isInteger(v) && v >= 1 && v <= 60)) throw new Refuse('זמן האספקה צריך להיות בין 1 ל-60 ימי עסקים');
  return now;
}
const put = (env, key, value) => env.DB.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, value).run();
export const saveSettings = (env, s) => put(env, 'shop', JSON.stringify(s));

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
  if (row.n > max) throw new Refuse(['יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות', 'Too many attempts. Please try again in a few minutes'], 429);
}

export async function photos(env) {
  const { results } = await env.DB.prepare('SELECT * FROM photos ORDER BY sort, id').all();
  return results.map((r) => ({ ...JSON.parse(r.data), id: r.id, sort: r.sort }));
}
export async function savePhoto(env, p) {
  const { id, sort, ...data } = p;
  await env.DB.prepare('INSERT INTO photos (id, sort, data) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET sort=excluded.sort, data=excluded.data').bind(id, sort ?? 0, JSON.stringify({ ...data, rights: catalog.rights.notice })).run();
}
/** The sizes a photo is good enough for: right shape, and enough pixels in the uploaded print file. */
export const sizesFor = (p) => (!p.file ? [] : catalog.sizes.filter((s) => s.square === (p.shape === 'square') && dpi(s, p.file.px) >= catalog.minDpi).map((s) => s.id));
export const supplierOf = (s, market) => (market === 'il' ? s.supplier : 'prodigi');
/** Abroad a size is sold only after Prodigi's price for it was checked, and only while something is left of the sale. */
export const sells = (s, market, z) => s.prices[market][z] > 0 && (market === 'il' || (s.costs[market][z] > 0 && kept(s.prices[market][z], s.costs[market][z], market) > 0));
/** The sizes a photo is sold in right now, in one market. Prodigi has upright products only, so there a landscape photo also needs its copy that lies on its side. */
export const forSale = (p, s, market) => (p.hidden || (supplierOf(s, market) === 'prodigi' && p.shape === 'landscape' && !p.file?.turned) ? [] : sizesFor(p).filter((z) => sells(s, market, z)));

/** What is still missing before the shop may sell in a market. Trying it out in test mode does not need a VAT number. */
export function lacks(s, have, market) {
  const b = s.business, out = [];
  if (supplierOf(s, market) === 'prodigi') { if (!have['prodigiKey:' + s.mode]) out.push('מפתח API של Prodigi'); }
  else if (!(s.studio.channel === 'webhook' ? s.studio.webhook : s.studio.email)) out.push('ספק הדפסה ומסגור');
  if (market === 'il') return out;
  if (!b.nameEn || !b.addressEn) out.push('שם וכתובת העסק באנגלית');
  if (s.mode === 'live' && market === 'eu' && !b.euVat) out.push('מספר מע״מ באיחוד האירופי');
  if (s.mode === 'live' && market === 'uk' && !b.ukVat) out.push('מספר מע״מ בבריטניה');
  if (!Object.values(s.costs[market]).some((c) => c > 0)) out.push('בדיקת עלויות מול Prodigi');
  else if (!catalog.sizes.some((z) => sells(s, market, z.id))) out.push('מחירים שמשאירים רווח');
  return out;
}

const read = (r) => r && { ...r, data: JSON.parse(r.data) };
export const order = async (env, id) => read(await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(id).first());
export const orderNo = (o) => 'C' + String(1000 + o.no);
/** The order behind the number that customers see. */
export async function orderByNo(env, text) {
  const no = Number(/^\s*c?(\d{4,9})\s*$/i.exec(text)?.[1]) - 1000;
  return no > 0 ? read(await env.DB.prepare("SELECT * FROM orders WHERE no=? AND status!='new'").bind(no).first()) : null;
}
