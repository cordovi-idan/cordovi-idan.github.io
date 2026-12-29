import { init, catalog, settings, saveSettings, saveSecret, haveSecrets, secret, limit, photos, savePhoto, sizesFor, forSale, order, orderNo } from './store.js';
import { json, esc, id, same, sign, Refuse } from './util.js';
import { readImage, fit, dpi, cm, stamp, PUBLIC } from '../image.js';
import { checkout, capture, fulfil, progress, sweep, suppliers } from './orders.js';
import { checkPaypal } from './pay.js';
import { checkReceipts } from './receipts.js';
import { send } from './mail.js';

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const cors = {};
    const from = req.headers.get('origin');
    if (from && (env.SITE_ORIGINS ?? '').split(/[\s,]+/).includes(from)) {
      Object.assign(cors, { 'access-control-allow-origin': from, vary: 'origin', 'access-control-allow-headers': 'content-type, authorization', 'access-control-allow-methods': 'GET, POST, PUT, DELETE' });
    }
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try {
      await init(env);
      res = await route(req, env, ctx, url);
    } catch (e) {
      if (!(e instanceof Refuse)) console.error(req.method, url.pathname, e.stack);
      res = e instanceof Refuse ? json({ error: e.message, ...e.extra }, e.status) : json({ error: 'משהו השתבש בשרת. אפשר לנסות שוב' }, 500);
    }
    res = new Response(res.body, res);
    for (const k in cors) res.headers.set(k, cors[k]);
    res.headers.set('x-content-type-options', 'nosniff');
    return res;
  },
  async scheduled(event, env) { await init(env); await sweep(env); },
};

const body = async (req) => { try { return (await req.json()) ?? {}; } catch { throw new Refuse('בקשה לא תקינה'); } };
const ip = (req) => req.headers.get('cf-connecting-ip') ?? 'local';

async function route(req, env, ctx, url) {
  const [, area, what, a, b, c] = url.pathname.split('/');
  const is = (method, name) => req.method === method && what === name;
  if (area === 's') return share(env, url, what);
  if (area !== 'api') return env.ASSETS.fetch(req);

  if (is('GET', 'shop')) return json(await shop(env, url.origin));
  if (is('POST', 'checkout')) {
    await limit(env, 'checkout:' + ip(req), 20, 10);
    const s = await settings(env);
    if (!s.open) throw new Refuse('החנות עדיין לא נפתחה להזמנות', 503);
    return json(await checkout(env, s, await body(req), url.origin));
  }
  if (is('POST', 'capture')) {
    const after = await capture(env, await settings(env), (await body(req)).order);
    if (after) ctx.waitUntil(after());
    return json({ ok: true });
  }
  if (is('GET', 'order')) return json(await status(env, a));
  if (is('GET', 'img')) return preview(env, a, b);
  if ((req.method === 'GET' || req.method === 'HEAD') && what === 'file') return printFile(req, env, url, a, b);
  if (what === 'studio') return studioPage(req, env, url, a);
  if (what === 'admin') return admin(req, env, ctx, url, a, b, c);
  throw new Refuse('לא נמצא', 404);
}

const img = (p, base) => (p.v ? Object.fromEntries([720, 1000].map((w) => [w, `${base}/api/img/${p.id}/${p.v}-${w}`])) : { 720: `img/${p.id}-720.webp`, 1000: `img/${p.id}-1000.webp` });

async function shop(env, origin) {
  const s = await settings(env);
  const all = (await photos(env)).map((p) => ({ ...p, sizes: forSale(p, s) })).filter((p) => p.sizes.length);
  return {
    open: s.open, mode: s.mode, rights: catalog.rights, mat: catalog.mat, frames: catalog.frames, deliveryText: s.deliveryText, business: s.business,
    abroad: s.supplier === 'prodigi', paypal: s.open ? s.paypalClientId[s.mode] : '',
    sizes: catalog.sizes.map((z) => ({ ...z, price: s.prices[z.id] })),
    photos: all.map((p) => ({ id: p.id, title: p.title, place: p.place, shape: p.shape, tone: p.tone, alt: p.alt || p.title, sizes: p.sizes, img: img(p, origin) })),
  };
}

async function status(env, orderId) {
  const o = await order(env, String(orderId));
  if (!o || o.status === 'new') throw new Refuse('ההזמנה לא נמצאה', 404);
  const step = { paid: 'paid', sending: 'paid', hold: 'paid', sent: 'paid', production: 'production', shipped: 'shipped', cancelled: 'cancelled' }[o.status];
  return { no: orderNo(o), step, total: o.total, tracking: o.tracking, carrier: o.carrier, trackingUrl: o.data.trackingUrl, items: o.data.items.map(({ title, shape, size, frame, qty }) => ({ title, shape, size, frame, qty })) };
}

async function preview(env, photo, name) {
  const f = await env.FILES.get(`preview/${photo}/${name}`);
  if (!f) throw new Refuse('לא נמצא', 404);
  return new Response(f.body, { headers: { 'content-type': f.httpMetadata?.contentType ?? 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } });
}

/** The full-size print file, only through a signed link that is made for one order and runs out. */
async function printFile(req, env, url, orderId, n) {
  const e = url.searchParams.get('e') ?? '';
  if (!(Number(e) > Date.now() / 1000) || !(await same(url.searchParams.get('s') ?? '', await sign(env, `file:${orderId}:${n}:${e}`)))) throw new Refuse('הקישור לא תקין או שפג תוקפו', 403);
  const o = await order(env, orderId), i = o?.data.items[parseInt(n)], key = n.endsWith('t') ? i?.turned : i?.file;
  if (o?.status === 'cancelled' || (o?.shipped_at && o.shipped_at < Date.now() - 14 * 86400000)) throw new Refuse('ההזמנה הסתיימה, והקובץ כבר לא זמין להורדה', 403);
  const f = key && (req.method === 'HEAD' ? await env.FILES.head(key) : await env.FILES.get(key));
  if (!f) throw new Refuse('הקובץ לא נמצא', 404);
  const ext = key.split('.').pop();
  return new Response(f.body ?? null, { headers: { 'content-type': ext === 'png' ? 'image/png' : 'image/jpeg', 'content-length': String(f.size), 'content-disposition': `attachment; filename="${orderNo(o)}-${parseInt(n) + 1}-${i.size}cm.${ext}"`, 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' } });
}

async function studioPage(req, env, url, orderId) {
  const t = url.searchParams.get('t') ?? '';
  if (!(await same(t, await sign(env, 'studio:' + orderId)))) throw new Refuse('הקישור לא תקין', 403);
  const s = await settings(env);
  let o = await order(env, orderId), saved = '';
  if (!o || o.status === 'new') throw new Refuse('ההזמנה לא נמצאה', 404);
  if (req.method === 'POST') {
    const f = await req.formData();
    const get = (k) => String(f.get(k) ?? '').trim().slice(0, 200);
    if (!['production', 'shipped'].includes(get('status'))) throw new Refuse('צריך לבחור סטטוס');
    await progress(env, s, o, { status: get('status'), carrier: get('carrier'), tracking: get('tracking'), trackingUrl: get('url') });
    o = await order(env, orderId);
    saved = '<p class="ok" role="status">העדכון נשמר. הלקוח רואה אותו בדף ההזמנה.</p>';
  }
  const done = o.status === 'shipped';
  return new Response(`<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>הזמנה ${orderNo(o)}</title>
<style>*{box-sizing:border-box}body{margin:0;font:17px/1.6 Arial,sans-serif;color:#111;background:#fff}main{max-width:520px;margin:auto;padding:32px 20px}h1{font-size:28px;margin:0 0 8px}label{display:block;margin:16px 0 4px}input,select,button{width:100%;font:inherit;padding:11px 12px;border:1px solid #111;background:#fff;border-radius:0;color:#111}button{margin-top:22px;background:#111;color:#fff;cursor:pointer}.ok{border:2px solid #111;padding:12px}</style></head>
<body><main><h1>הזמנה ${orderNo(o)}</h1><ul>${o.data.items.map((i) => `<li>${esc(i.title)}, ${esc(cm(i.size, i.shape))} ס״מ, ${i.qty} יח׳</li>`).join('')}</ul>${saved}
${done ? '<p>ההזמנה סומנה כנשלחה. תודה.</p>' : `<form method="post"><label for="st">סטטוס</label><select id="st" name="status"><option value="production">בהדפסה ומסגור</option><option value="shipped">נשלחה ללקוח</option></select>
<label for="ca">חברת משלוחים</label><input id="ca" name="carrier" autocomplete="off"><label for="tr">מספר מעקב</label><input id="tr" name="tracking" dir="ltr" autocomplete="off"><label for="ur">קישור למעקב, אם יש</label><input id="ur" name="url" type="url" dir="ltr" autocomplete="off"><button>שמירה</button></form>`}</main></body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

/** A link with a picture for WhatsApp and social media. People land in the shop itself. */
async function share(env, url, photo) {
  const p = (await photos(env)).find((x) => x.id === photo && !x.hidden);
  if (!p) return Response.redirect(url.origin + '/', 302);
  const src = img(p, url.origin)[1000];
  const to = `/#p-${p.id}`;
  return new Response(`<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>${esc(p.title)}</title><meta property="og:title" content="${esc(p.title)}"><meta property="og:description" content="צילום ממוסגר עם פספרטו לבן. Cordovi Prints"><meta property="og:image" content="${esc(new URL(src, url.origin).href)}"><meta name="twitter:card" content="summary_large_image"><meta http-equiv="refresh" content="0;url=${esc(to)}"></head><body><a href="${esc(to)}">${esc(p.title)}</a></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/* ---- admin ---- */
async function readiness(env, s, have, list) {
  const m = s.mode;
  return [
    { id: 'photos', ok: list.some((p) => forSale(p, s).length), text: 'לפחות תמונה אחת עם קובץ הדפסה' },
    { id: 'business', ok: !!(s.business.name && s.business.number && s.business.address && s.business.phone && s.business.email), text: 'פרטי העסק, שחייבים להופיע באתר' },
    { id: 'paypal', ok: !!(s.paypalClientId[m] && have['paypalSecret:' + m]), text: 'חיבור PayPal' },
    { id: 'mail', ok: !!(have.resendKey && s.mailFrom && s.alertEmail), text: 'שליחת מיילים ללקוחות ולספק' },
    { id: 'supplier', ok: s.supplier === 'prodigi' ? have['prodigiKey:' + m] : !!(s.studio.channel === 'webhook' ? s.studio.webhook : s.studio.email), text: 'ספק הדפסה ומסגור' },
  ];
}

async function admin(req, env, ctx, url, what, a, b) {
  const is = (method, name) => req.method === method && what === name;
  if (is('POST', 'login')) {
    await limit(env, 'login:' + ip(req), 10, 15);
    const exp = Date.now() + 12 * 3600000, good = await sign(env, 'admin:' + exp); // also checks that a password is set
    if (!(await same((await body(req)).password ?? '', env.ADMIN_PASSWORD))) throw new Refuse('הסיסמה לא נכונה', 401);
    return json({ token: exp + '.' + good });
  }
  const [exp, sig] = (req.headers.get('authorization') ?? '').replace(/^Bearer /, '').split('.');
  if (!(Number(exp) > Date.now()) || !(await same(sig ?? '', await sign(env, 'admin:' + exp)))) throw new Refuse('צריך להתחבר מחדש', 401);

  const s = await settings(env);
  if (is('GET', 'state')) {
    const [list, have] = [await photos(env), await haveSecrets(env)];
    const { results } = await env.DB.prepare("SELECT * FROM orders WHERE status!='new' ORDER BY no DESC LIMIT 200").all();
    return json({
      settings: s, secrets: have, ready: await readiness(env, s, have, list), sizes: catalog.sizes, frames: catalog.frames, minDpi: catalog.minDpi, rights: catalog.rights,
      photos: list.map(({ file, next, ...p }) => ({ ...p, img: img(p, url.origin), sizes: sizesFor({ ...p, file }), file: file && { w: file.w, h: file.h, bytes: file.bytes, turned: !!file.turned, dpi: Object.fromEntries(catalog.sizes.filter((z) => z.square === (p.shape === 'square')).map((z) => [z.id, dpi(z, file.px)])) } })),
      orders: results.map((r) => ({ no: orderNo(r), id: r.id, status: r.status, mode: r.mode, supplier: r.supplier, total: r.total, ref: r.ref, tracking: r.tracking, carrier: r.carrier, error: r.error, receipt: r.receipt, attempts: r.attempts, created: r.created, ...JSON.parse(r.data) })),
    });
  }
  if (is('PUT', 'settings')) {
    const p = await body(req);
    if (p.mode && p.mode !== s.mode) p.open = false; // a change between test and live always closes the shop first
    if (p.open) {
      const missing = (await readiness(env, { ...s, ...p }, await haveSecrets(env), await photos(env))).filter((r) => !r.ok);
      if (missing.length) throw new Refuse('אי אפשר לפתוח עדיין. חסר: ' + missing.map((r) => r.text).join(', '), 409);
    }
    return json(await saveSettings(env, p));
  }
  if (is('PUT', 'secret')) { const p = await body(req); await saveSecret(env, p.key, p.value); return json({ ok: true }); }
  if (is('POST', 'check')) {
    if (a === 'paypal') { await checkPaypal(env, s); return json({ note: 'החיבור ל-PayPal תקין' }); }
    if (a === 'mail') { await send(env, s, { to: s.alertEmail, subject: 'בדיקת מייל', html: '<h1 style="font-size:24px">המיילים מחוברים</h1><p>כך ייראו ההודעות ללקוחות.</p>', key: 'check-' + Date.now() }); return json({ note: 'נשלח מייל בדיקה אל ' + s.alertEmail }); }
    if (a === 'receipts') return json(await checkReceipts(env, s));
    if (suppliers[a]) return json(await suppliers[a].check(env, s));
  }
  if (what === 'photos') return adminPhotos(req, env, a, b, url);
  if (what === 'orders' && req.method === 'POST') {
    const o = await order(env, a);
    if (!o) throw new Refuse('ההזמנה לא נמצאה', 404);
    if (b === 'retry') {
      const r = await env.DB.prepare("UPDATE orders SET status='paid', attempts=0, next_try=0, error=NULL WHERE id=? AND status IN ('hold','paid') AND (ref IS NULL OR ref='')").bind(a).run();
      if (!r.meta.changes) throw new Refuse('ההזמנה כבר אצל הספק', 409);
      await fulfil(env, s, a);
    } else if (b === 'shipped') {
      const p = await body(req);
      await progress(env, s, o, { status: 'shipped', tracking: String(p.tracking ?? '').slice(0, 200), carrier: String(p.carrier ?? '').slice(0, 200) });
    } else if (b === 'cancel') {
      const r = await env.DB.prepare("UPDATE orders SET status='cancelled' WHERE id=? AND status IN ('hold','paid')").bind(a).run();
      if (!r.meta.changes) throw new Refuse('ההזמנה כבר אצל הספק. צריך לבטל מולו', 409);
    } else throw new Refuse('פעולה לא מוכרת', 404);
    return json({ ok: true });
  }
  throw new Refuse('לא נמצא', 404);
}

async function adminPhotos(req, env, photo, part, url) {
  const list = await photos(env);
  if (req.method === 'POST') {
    const p = await body(req);
    const old = photo ? list.find((x) => x.id === photo) : null;
    if (photo && !old) throw new Refuse('התמונה לא נמצאה', 404);
    const t = (v, d, n) => (typeof v === 'string' ? v.trim().slice(0, n) : d ?? '');
    const next = {
      ...(old ?? { id: 'p-' + id(6).toLowerCase().replace(/[^a-z0-9]/g, '0'), sort: Math.min(0, ...list.map((x) => x.sort)) - 1, shape: 'portrait', tone: 'color' }),
      title: t(p.title, old?.title, 80), place: t(p.place, old?.place, 80), alt: t(p.alt, old?.alt, 200), source: t(p.source, old?.source, 120),
    };
    if (!next.title) throw new Refuse('צריך שם לתמונה');
    if (typeof p.hidden === 'boolean') next.hidden = p.hidden;
    if (Number.isInteger(p.sort)) next.sort = p.sort;
    if (['bw', 'color'].includes(p.tone)) next.tone = p.tone;
    await savePhoto(env, next);
    return json({ id: next.id });
  }
  const p = list.find((x) => x.id === photo);
  if (!p) throw new Refuse('התמונה לא נמצאה', 404);

  /* A new file arrives in parts: the print file, for a landscape photo a copy that lies on its side, and the two small pictures.
     Nothing changes in the shop until the last one is in. */
  if (req.method === 'PUT' && !(Number(req.headers.get('content-length')) > 0)) throw new Refuse('הקובץ ריק');
  const measure = async (key) => readImage(new Uint8Array(await (await env.FILES.get(key, { range: { offset: 0, length: 524288 } })).arrayBuffer()));
  if (req.method === 'PUT' && part === 'file') {
    const v = id(9), tmp = `print/${p.id}/${v}.part`;
    await env.FILES.put(tmp, req.body);
    const info = await measure(tmp);
    const px = info && fit(info.w, info.h);
    const drop = async (m) => { await env.FILES.delete(tmp); throw new Refuse(m); };
    if (!info) await drop('צריך קובץ JPG או PNG');
    if (info.turned || px.cropped > 1) await drop('הקובץ צריך להיות ישר וביחס 2:3 או ריבוע. העלאה דרך מסך הניהול מסדרת את זה לבד');
    const key = `print/${p.id}/${v}.${info.type === 'image/png' ? 'png' : 'jpg'}`;
    const whole = await env.FILES.get(tmp);
    await env.FILES.put(key, whole.body, { httpMetadata: { contentType: info.type } });
    await env.FILES.delete(tmp);
    const next = { v, shape: px.shape, file: { key, w: info.w, h: info.h, px: { w: px.w, h: px.h }, bytes: whole.size } };
    await savePhoto(env, { ...p, next });
    if (p.next) await env.FILES.delete([...prints(p.next), ...previews(p.id, p.next.v)]);
    return json({ v, sizes: sizesFor(next), shape: px.shape });
  }
  if (req.method === 'PUT' && ['turned', '720', '1000'].includes(part)) {
    const v = url.searchParams.get('v');
    if (!p.next || p.next.v !== v) throw new Refuse('הקובץ הוחלף בינתיים. צריך להעלות אותו שוב', 409);
    if (part === 'turned') {
      const key = `print/${p.id}/${v}-turned.jpg`, { px } = p.next.file;
      await env.FILES.put(key, req.body, { httpMetadata: { contentType: 'image/jpeg' } });
      const info = await measure(key);
      if (info?.type !== 'image/jpeg' || info.w !== px.h || info.h !== px.w) { await env.FILES.delete(key); throw new Refuse('העותק המסובב לא תקין'); }
      await savePhoto(env, { ...p, next: { ...p.next, file: { ...p.next.file, turned: key } } });
      return json({ ok: true });
    }
    const buf = new Uint8Array(await req.arrayBuffer()), info = readImage(buf);
    if (info?.type !== 'image/jpeg' || Math.max(info.w, info.h) > PUBLIC) throw new Refuse('תמונת התצוגה לא תקינה או גדולה מדי');
    await env.FILES.put(`preview/${p.id}/${v}-${part}`, new Blob(stamp(buf, catalog.rights)), { httpMetadata: { contentType: info.type } });
    if (part === '1000') {
      if (!(await env.FILES.head(`preview/${p.id}/${v}-720`))) throw new Refuse('חסרה תמונת תצוגה קטנה');
      const { next, ...now } = p;
      await savePhoto(env, { ...now, ...next });
      await dropPrints(env, p);
      if (p.v) await env.FILES.delete(previews(p.id, p.v));
    }
    return json({ ok: true });
  }
  if (req.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM photos WHERE id=?').bind(p.id).run();
    for (const x of [p, p.next]) if (x?.file) { await dropPrints(env, x); await env.FILES.delete(previews(p.id, x.v)); }
    return json({ ok: true });
  }
  throw new Refuse('לא נמצא', 404);
}
const previews = (photo, v) => ['720', '1000'].map((w) => `preview/${photo}/${v}-${w}`);
const prints = (p) => [p.file?.key, p.file?.turned].filter(Boolean);
/** Deletes the print files of a photo, unless an order that is not finished still needs them. */
async function dropPrints(env, p) {
  for (const key of prints(p)) {
    const used = await env.DB.prepare("SELECT 1 FROM orders WHERE status NOT IN ('shipped','cancelled') AND instr(data, ?)>0 LIMIT 1").bind(key).first();
    if (!used) await env.FILES.delete(key);
  }
}
