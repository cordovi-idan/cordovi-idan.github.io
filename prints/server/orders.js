/** The life of an order: new, paid, sending, sent, production, shipped. "hold" means a person has to look at it. */
import { catalog, settings, order, orderNo, photos, forSale } from './store.js';
import { sign, fileUrl, id, Refuse } from './util.js';
import { createPayment, capturePayment, paymentOf } from './pay.js';
import { trySend, confirmation, shipped, alert } from './mail.js';
import { issue } from './receipts.js';
import * as studio from './suppliers/studio.js';
import * as prodigi from './suppliers/prodigi.js';

export const suppliers = { studio, prodigi };
const MIN = 60000, DAY = 86400000;

const field = (v, name, re, max = 100) => {
  const x = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!re.test(x) || x.length > max) throw new Refuse(`צריך לבדוק את השדה "${name}"`, 400, { field: name });
  return x;
};
function customer(c = {}, latin) {
  const out = {
    name: field(c.name, 'שם מלא', /^.{2,}$/),
    email: field(c.email, 'מייל', /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i),
    phone: field(c.phone, 'טלפון', /^\+?[\d\s-]{9,16}$/),
    street: field(c.street, 'רחוב ומספר', /^(?=.*\d).{3,}$/),
    unit: field(c.unit, 'דירה, קומה, כניסה', /^.*$/),
    city: field(c.city, 'יישוב', /^.{2,}$/, 60),
    zip: field(c.zip, 'מיקוד', /^\d{7}$/),
    note: field(c.note, 'הערה לשליח', /^.*$/, 200),
  };
  if (latin && /[\u0590-\u05ff]/.test(out.name + out.street + out.unit + out.city)) throw new Refuse('ההזמנה נשלחת מחו״ל, ולכן צריך למלא שם וכתובת באותיות באנגלית');
  return out;
}

export async function checkout(env, s, body, origin) {
  const all = await photos(env);
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 10) throw new Refuse('הסל ריק');
  if (body.terms !== true) throw new Refuse('צריך לאשר את תנאי הרכישה');
  const items = body.items.map((i) => {
    const p = all.find((x) => x.id === i.photo);
    const z = catalog.sizes.find((x) => x.id === i.size);
    if (!p || !z || !catalog.frames.some((f) => f.id === i.frame) || !forSale(p, s).includes(z.id)) throw new Refuse('אחד הפריטים בסל כבר לא זמין. צריך להסיר אותו ולנסות שוב', 409);
    if (!Number.isInteger(i.qty) || i.qty < 1 || i.qty > 5) throw new Refuse('אפשר להזמין עד 5 יחידות מכל פריט');
    return { photo: p.id, title: p.title, shape: p.shape, size: z.id, frame: i.frame, qty: i.qty, price: s.prices[z.id], file: p.file.key, turned: p.file.turned };
  });
  const o = { id: id(), mode: s.mode, total: items.reduce((n, i) => n + i.qty * i.price, 0), items, customer: customer(body.customer, s.supplier === 'prodigi') };
  if (body.total !== o.total) throw new Refuse('המחיר התעדכן מאז שהדף נטען. צריך לרענן את הדף ולבדוק את הסכום', 409);
  const paypal = await createPayment(env, s, o);
  await env.DB.prepare('INSERT INTO orders (id, status, mode, supplier, total, data, paypal, receipt, created) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(o.id, 'new', o.mode, s.supplier, o.total, JSON.stringify({ items, customer: o.customer, origin }), paypal, s.receipts.on ? 'pending' : null, Date.now()).run();
  return { order: o.id, paypal };
}

/** Takes the money. Returns the work that may go on after the customer has their answer. */
export async function capture(env, s, orderId) {
  const o = await order(env, String(orderId));
  if (!o) throw new Refuse('ההזמנה לא נמצאה', 404);
  if (o.status !== 'new') return null;
  const cap = await capturePayment(env, s, { ...o, ...o.data });
  if (!cap) throw new Refuse('התשלום עדיין בבדיקה ב-PayPal. נשלח מייל כשיאושר', 202);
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
  return { order: orderNo(o), test: o.mode === 'test', sender: 'Cordovi Prints', items, shipTo: { name: c.name, phone: c.phone, email: c.email, street: c.street, unit: c.unit, city: c.city, zip: c.zip, country: 'IL', note: c.note }, updateUrl: `${o.data.origin}/api/studio/${o.id}?t=${await sign(env, 'studio:' + o.id)}` };
}

export async function fulfil(env, s, orderId) {
  const now = Date.now();
  const claim = await env.DB.prepare("UPDATE orders SET status='sending', locked=?1 WHERE id=?2 AND (status='paid' OR (status='sending' AND locked<?3))").bind(now, orderId, now - 10 * MIN).run();
  if (!claim.meta.changes) return;
  const o = await order(env, orderId);
  try {
    const ref = await suppliers[o.supplier].place(env, s, o, await job(env, o));
    await env.DB.prepare("UPDATE orders SET status='sent', ref=?, sent_at=?, error=NULL WHERE id=?").bind(ref, Date.now(), orderId).run();
  } catch (e) {
    const n = o.attempts + 1, stop = e.permanent || n >= 8;
    console.error('fulfil', orderId, e.message);
    await env.DB.prepare('UPDATE orders SET status=?, error=?, attempts=?, next_try=? WHERE id=?').bind(stop ? 'hold' : 'paid', e.message, n, Date.now() + Math.min(5 * 2 ** n, 360) * MIN, orderId).run();
    if (stop && s.alertEmail) await trySend(env, s, alert({ ...o, attempts: n }, s, e.message));
  }
}

export async function progress(env, s, o, to) {
  if (to.status === 'shipped') {
    const url = /^https:\/\//.test(to.trackingUrl ?? '') ? to.trackingUrl : undefined;
    const r = await env.DB.prepare("UPDATE orders SET status='shipped', shipped_at=?, tracking=?, carrier=?, data=?, error=NULL WHERE id=? AND status IN ('sent','production','hold')")
      .bind(Date.now(), to.tracking || null, to.carrier || null, JSON.stringify({ ...o.data, trackingUrl: url }), o.id).run();
    if (r.meta.changes) await trySend(env, s, shipped(await order(env, o.id)));
  } else if (to.status === 'production') {
    await env.DB.prepare("UPDATE orders SET status='production' WHERE id=? AND status='sent'").bind(o.id).run();
  }
  if (to.problem && to.problem !== o.error) {
    await env.DB.prepare('UPDATE orders SET error=?, status=CASE WHEN ? THEN \'hold\' ELSE status END WHERE id=?').bind(to.problem, to.status === 'hold' ? 1 : 0, o.id).run();
    if (s.alertEmail) await trySend(env, s, alert(o, s, to.problem, { key: `problem-${o.id}-${o.checked}`, title: `בעיה בהזמנה ${orderNo(o)} אצל הספק` }));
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
  await each(await rows("(status='paid' AND next_try<?) OR (status='sending' AND locked<?) LIMIT 5", now, now - 10 * MIN), (o) => fulfil(env, s, o.id));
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
  // Abandoned checkouts hold personal details for nothing.
  await env.DB.prepare("DELETE FROM orders WHERE status='new' AND created<?").bind(now - 30 * DAY).run();
  await env.DB.prepare('DELETE FROM hits WHERE until<?').bind(now).run();
}
