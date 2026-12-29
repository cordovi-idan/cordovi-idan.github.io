/** The life of an order: new, paid, sending, sent, production, shipped. "hold" means a person has to look at it. */
import { catalog, settings, saveSettings, order, orderNo, orderByNo, photos, forSale, sells, supplierOf } from './store.js';
import { sign, fileUrl, id, Refuse } from './util.js';
import { MARKETS, STATES, marketOf, zip, phone, street } from '../common.js';
import { createPayment, capturePayment, paymentOf } from './pay.js';
import { trySend, confirmation, shipped, cancelled, alert } from './mail.js';
import { issue } from './receipts.js';
import * as studio from './suppliers/studio.js';
import * as prodigi from './suppliers/prodigi.js';

export const suppliers = { studio, prodigi };
const MIN = 60000, DAY = 86400000;

const field = (v, he, en, re, max = 100) => {
  const x = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!re.test(x) || x.length > max) throw new Refuse([`צריך לבדוק את השדה "${he}"`, `Please check the field "${en}"`]);
  return x;
};
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i;
/** Name and address, by the rules of the country. `latin`: the parcel is addressed abroad, where nobody reads Hebrew. */
function customer(c, latin) {
  const { country } = c, us = country === 'US', like = (pattern) => new RegExp(`^(?:${pattern})$`);
  const out = {
    country,
    name: field(c.name, 'שם מלא', 'Full name', /^.{2,}$/),
    email: field(c.email, 'מייל', 'E-mail', EMAIL),
    phone: field(c.phone, 'טלפון', 'Phone', like(phone(country)), 22),
    street: field(c.street, 'רחוב ומספר', 'Street and number', like(street(country))),
    unit: field(c.unit, 'דירה, קומה, כניסה', 'Apartment, floor', /^.*$/),
    city: field(c.city, 'יישוב', 'City', /^.{2,}$/, 60),
    ...(us && { state: field(c.state, 'מדינה', 'State', like(Object.keys(STATES).join('|'))) }),
    zip: field(c.zip, 'מיקוד', us ? 'ZIP code' : 'Postcode', like(zip(country))).toUpperCase(),
    note: field(c.note, 'הערה לשליח', 'Note for the courier', /^.*$/, 200),
  };
  if (latin && /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(out.name + out.street + out.unit + out.city)) throw new Refuse(['ההזמנה נשלחת מחו״ל, ולכן צריך למלא שם וכתובת באותיות באנגלית', 'Please write the name and address in Latin letters']);
  return out;
}

export async function checkout(env, s, body, origin) {
  const all = await photos(env), c = body.customer ?? {}, market = marketOf(c.country), lang = body.lang === 'en' ? 'en' : 'he';
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 10) throw new Refuse(['הסל ריק', 'The bag is empty']);
  if (body.terms !== true) throw new Refuse(['צריך לאשר את תנאי הרכישה', 'Please accept the terms of sale']);
  if (!market || !s.markets[market]) throw new Refuse(['אנחנו עדיין לא שולחים למדינה הזאת', 'We do not deliver to this country yet'], 409);
  const items = body.items.map((i) => {
    const p = all.find((x) => x.id === i.photo);
    const z = catalog.sizes.find((x) => x.id === i.size);
    if (!p || !z || !catalog.frames.some((f) => f.id === i.frame) || !forSale(p, s, market).includes(z.id)) throw new Refuse(['אחד הפריטים בסל כבר לא זמין. צריך להסיר אותו ולנסות שוב', 'One of the items in your bag is no longer available. Please remove it and try again'], 409);
    if (!Number.isInteger(i.qty) || i.qty < 1 || i.qty > 5) throw new Refuse(['אפשר להזמין עד 5 יחידות מכל פריט', 'You can order up to 5 of each item']);
    return { photo: p.id, title: p.title, en: p.en?.title, shape: p.shape, size: z.id, frame: i.frame, qty: i.qty, price: s.prices[market][z.id], file: p.file.key, turned: p.file.turned };
  });
  const supplier = supplierOf(s, market), data = { items, customer: customer(c, supplier === 'prodigi'), origin, market, currency: MARKETS[market].currency, lang };
  const o = { id: id(), mode: s.mode, total: items.reduce((n, i) => n + i.qty * i.price, 0), data };
  if (body.total !== o.total) throw new Refuse(['המחיר התעדכן מאז שהדף נטען. צריך לרענן את הדף ולבדוק את הסכום', 'The price has changed since the page was loaded. Please refresh the page and check the total'], 409);
  const paypal = await createPayment(env, s, o);
  await env.DB.prepare('INSERT INTO orders (id, status, mode, supplier, total, data, paypal, receipt, created) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(o.id, 'new', o.mode, supplier, o.total, JSON.stringify(data), paypal, s.receipts.on ? 'pending' : null, Date.now()).run();
  return { order: o.id, paypal };
}

/** Takes the money. Returns the work that may go on after the customer has their answer. */
export async function capture(env, s, orderId) {
  const o = await order(env, String(orderId));
  if (!o) throw new Refuse(['ההזמנה לא נמצאה', 'We could not find this order'], 404);
  if (o.status !== 'new') return null;
  const cap = await capturePayment(env, s, o);
  if (!cap) throw new Refuse(['התשלום עדיין בבדיקה ב-PayPal. נשלח מייל כשיאושר', 'PayPal is still checking the payment. We will e-mail you once it is approved'], 202);
  return paid(env, s, o.id, cap);
}
async function paid(env, s, orderId, cap) {
  const r = await env.DB.prepare("UPDATE orders SET status='paid', paid_at=?, capture=? WHERE id=? AND status='new'").bind(Date.now(), cap, orderId).run();
  if (!r.meta.changes) return null;
  return async () => {
    await trySend(env, s, confirmation(await order(env, orderId), s));
    await receipt(env, s, orderId);
    await fulfil(env, s, orderId);
  };
}

async function receipt(env, s, orderId) {
  const claim = await env.DB.prepare("UPDATE orders SET receipt='working' WHERE id=? AND receipt='pending'").bind(orderId).run();
  if (!claim.meta.changes) return;
  const set = (v) => env.DB.prepare('UPDATE orders SET receipt=? WHERE id=?').bind(v, orderId).run();
  const o = await order(env, orderId);
  try { await set('done:' + (await issue(env, s, o))); }
  catch (e) {
    // No automatic repeat: Morning has no repeat protection, and a second receipt is worse than a late one.
    console.error('receipt', orderId, e.message);
    await set('failed');
    if (s.alertEmail) await trySend(env, s, alert(o, s, `${e.message}. ההזמנה עצמה ממשיכה כרגיל. צריך להפיק קבלה ידנית.`, { key: 'receipt-' + orderId, title: `הקבלה להזמנה ${orderNo(o)} לא הופקה` }));
  }
}

/** The order in the words of a print studio. This is also the body of the webhook. */
export async function job(env, o) {
  const items = [];
  for (const [n, i] of o.data.items.entries()) {
    const z = catalog.sizes.find((x) => x.id === i.size);
    const turn = (a) => (i.shape === 'landscape' ? [a[1], a[0]] : a);
    items.push({ title: i.title, file: await fileUrl(env, o, n), quantity: i.qty, size: i.size, orientation: i.shape, frameColor: i.frame, frameCm: turn(z.frame), matColor: 'white', matCm: catalog.mat, openingCm: turn(z.image), bleedMm: 3, paper: 'נייר אמנות מט' });
  }
  const c = o.data.customer;
  return { order: orderNo(o), test: o.mode === 'test', sender: 'Cordovi Prints', items, shipTo: { name: c.name, phone: c.phone, email: c.email, street: c.street, unit: c.unit, city: c.city, zip: c.zip, country: c.country, note: c.note }, updateUrl: `${o.data.origin}/api/studio/${o.id}?t=${await sign(env, 'studio:' + o.id)}` };
}

export async function fulfil(env, s, orderId) {
  const now = Date.now();
  const claim = await env.DB.prepare("UPDATE orders SET status='sending', locked=?1 WHERE id=?2 AND json_extract(data,'$.cancel') IS NULL AND (status='paid' OR (status='sending' AND locked<?3))").bind(now, orderId, now - 10 * MIN).run();
  if (!claim.meta.changes) return;
  const o = await order(env, orderId);
  try {
    const ref = await suppliers[o.supplier].place(env, s, o, await job(env, o));
    await env.DB.prepare("UPDATE orders SET status='sent', ref=?, sent_at=?, error=NULL WHERE id=?").bind(ref, Date.now(), orderId).run();
  } catch (e) {
    const n = o.attempts + 1, stop = e.permanent || n >= 8;
    console.error('fulfil', orderId, e.message);
    await env.DB.prepare("UPDATE orders SET status=CASE WHEN json_extract(data,'$.cancel') IS NULL THEN ? ELSE 'cancelled' END, error=?, attempts=?, next_try=? WHERE id=?").bind(stop ? 'hold' : 'paid', e.message, n, Date.now() + Math.min(5 * 2 ** n, 360) * MIN, orderId).run();
    if (stop && s.alertEmail) await trySend(env, s, alert({ ...o, attempts: n }, s, e.message));
  }
}

export async function progress(env, s, o, to) {
  if (to.status === 'shipped') {
    const url = /^https:\/\//.test(to.trackingUrl ?? '') ? to.trackingUrl : null;
    const r = await env.DB.prepare("UPDATE orders SET status='shipped', shipped_at=?, tracking=?, carrier=?, data=json_set(data,'$.trackingUrl',?), error=NULL WHERE id=? AND status IN ('sent','production','hold')")
      .bind(Date.now(), to.tracking || null, to.carrier || null, url, o.id).run();
    if (r.meta.changes) await trySend(env, s, shipped(await order(env, o.id)));
  } else if (to.status === 'production') {
    await env.DB.prepare("UPDATE orders SET status='production' WHERE id=? AND status='sent'").bind(o.id).run();
  }
  if (to.problem && to.problem !== o.error) {
    await env.DB.prepare('UPDATE orders SET error=?, status=CASE WHEN ? THEN \'hold\' ELSE status END WHERE id=?').bind(to.problem, to.status === 'hold' ? 1 : 0, o.id).run();
    if (s.alertEmail) await trySend(env, s, alert(o, s, to.problem, { key: `problem-${o.id}-${o.checked}`, title: `בעיה בהזמנה ${orderNo(o)} אצל הספק` }));
  }
}

/**
 * A customer cancels on the site, which the law gives them in Israel and in Europe. The notice is written down with its
 * time and answered by e-mail. An order that nobody has started to print stops here. The refund itself is up to a person.
 */
export async function withdraw(env, s, body) {
  const text = (v) => String(v ?? '').trim().slice(0, 100);
  const name = field(body.name, 'שם מלא', 'Full name', /^.{2,}$/), email = field(body.email, 'מייל', 'E-mail', EMAIL).toLowerCase();
  let o = await orderByNo(env, text(body.no));
  if (o?.data.customer.email.toLowerCase() !== email) throw new Refuse(['לא מצאנו הזמנה עם המספר והמייל האלה. שניהם מופיעים במייל האישור', 'We could not find an order with this number and e-mail. Both are in the confirmation e-mail'], 404);
  const r = await env.DB.prepare("UPDATE orders SET data=json_set(data,'$.cancel',json(?)), status=CASE WHEN status IN ('paid','hold') AND COALESCE(ref,'')='' THEN 'cancelled' ELSE status END WHERE id=? AND json_extract(data,'$.cancel') IS NULL")
    .bind(JSON.stringify({ at: Date.now(), name }), o.id).run();
  o = await order(env, o.id);
  const { at } = o.data.cancel;
  return {
    no: orderNo(o), at,
    after: r.meta.changes ? async () => {
      await trySend(env, s, cancelled(o));
      const by = new Date(at + 14 * DAY).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' });
      if (s.alertEmail) await trySend(env, s, alert(o, s, `${o.status === 'cancelled' ? 'ההזמנה עוד לא עברה לספק, ונעצרה.' : o.status === 'shipped' ? 'התמונה כבר נשלחה. צריך לתאם עם הלקוח את ההחזרה.' : 'ההזמנה כבר אצל הספק. כדאי לבדוק מולו מיד אם עוד אפשר לעצור.'} את ההחזר צריך לבצע ב-PayPal עד ${by}, בעסקה ${o.capture}.`, { key: 'withdraw-' + o.id, title: `הלקוח ביטל את הזמנה ${orderNo(o)}` }));
    } : null,
  };
}

/** Asks Prodigi what every size costs now in one market, and keeps the answers. A size that is not made inside the market gets no cost, and so is not sold there. */
export async function askCosts(env, s, market) {
  const asked = await prodigi.check(env, s, market);
  const now = await settings(env); // the owner may have changed something meanwhile
  if (market !== 'il') now.costs[market] = Object.fromEntries(asked.sizes.map((z) => [z.size, z.cost ?? 0]));
  now.checked[market] = Date.now();
  await saveSettings(env, now);
  return { ...asked, settings: now };
}
/** Suppliers change their prices. Once a week the shop asks again by itself, and stops selling what no longer pays. */
async function weekly(env, s, now) {
  const market = Object.keys(MARKETS).find((m) => m !== 'il' && s.open && s.markets[m] && s.checked[m] < now - 7 * DAY);
  if (!market) return;
  const ids = (x) => catalog.sizes.map((z) => z.id).filter((z) => sells(x, market, z));
  try {
    const { settings: after } = await askCosts(env, s, market), lost = ids(s).filter((z) => !ids(after).includes(z));
    if (lost.length && s.alertEmail) await trySend(env, s, alert(null, s, `לפי המחיר החדש של Prodigi, המידות האלה כבר לא משאירות רווח או לא מיוצרות באזור, והן הוסרו מהמכירה: ${lost.join(', ')}. אפשר לעדכן מחירים במסך הניהול.`, { key: `costs-${market}-${now}`, title: `מידות שירדו מהמכירה ${MARKETS[market].to}` }));
  } catch (e) {
    console.error('costs', market, e.message);
    const again = await settings(env);
    again.checked[market] = now - 6 * DAY; // tomorrow
    await saveSettings(env, again);
  }
}

/** Runs every 15 minutes: finishes whatever was interrupted and asks the supplier for news. */
export async function sweep(env) {
  const s = await settings(env), now = Date.now();
  const rows = async (q, ...b) => (await env.DB.prepare('SELECT id FROM orders WHERE ' + q).bind(...b).all()).results.map((r) => r.id);
  const each = async (ids, fn) => { for (const x of ids) try { await fn(await order(env, x)); } catch (e) { console.error('sweep', x, e.message); } };

  await each(await rows("status='new' AND created<? AND created>? AND checked<? ORDER BY checked LIMIT 5", now - 10 * MIN, now - 3 * DAY, now - 60 * MIN), async (o) => {
    await env.DB.prepare('UPDATE orders SET checked=? WHERE id=?').bind(now, o.id).run();
    const cap = await paymentOf(env, s, o);
    if (cap) await (await paid(env, s, o.id, cap))?.();
  });
  await each(await rows("json_extract(data,'$.cancel') IS NULL AND ((status='paid' AND next_try<?) OR (status='sending' AND locked<?)) LIMIT 5", now, now - 10 * MIN), (o) => fulfil(env, s, o.id));
  await each(await rows("supplier='prodigi' AND status IN ('sent','production') AND checked<? ORDER BY checked LIMIT 8", now - 60 * MIN), async (o) => {
    await env.DB.prepare('UPDATE orders SET checked=? WHERE id=?').bind(now, o.id).run();
    await progress(env, s, { ...o, checked: now }, await prodigi.status(env, o));
  });
  await each(await rows("supplier='studio' AND mode='live' AND status IN ('sent','production') AND reminded=0 AND sent_at<? LIMIT 3", now - 10 * DAY), async (o) => {
    if (s.studio.channel === 'email') await studio.remind(env, s, o, await job(env, o));
    await env.DB.prepare('UPDATE orders SET reminded=1 WHERE id=?').bind(o.id).run();
  });
  // A supplier that has gone quiet: the owner hears it from us, not from the customer.
  await each(await rows("mode='live' AND status IN ('sent','production') AND reminded<2 AND sent_at<? LIMIT 3", now - 16 * DAY), async (o) => {
    await env.DB.prepare('UPDATE orders SET reminded=2 WHERE id=?').bind(o.id).run();
    if (s.alertEmail) await trySend(env, s, alert(o, s, 'עברו 16 ימים מאז שההזמנה עברה לספק, ועדיין אין עדכון שנשלחה. כדאי לבדוק מולו.', { key: 'late-' + o.id, title: `הזמנה ${orderNo(o)} מתעכבת` }));
  });
  await weekly(env, s, now);
  // Abandoned checkouts hold personal details for nothing.
  await env.DB.prepare("DELETE FROM orders WHERE status='new' AND created<?").bind(now - 30 * DAY).run();
  await env.DB.prepare('DELETE FROM hits WHERE until<?').bind(now).run();
}
