import { init, catalog, settings, change, saveSettings, saveSecret, haveSecrets, limit, photos, savePhoto, sizesFor, forSale, lacks, order, orderNo } from './store.js';
import { json, esc, id, same, sign, Refuse } from './util.js';
import { readImage, fit, dpi, stamp, PUBLIC } from '../image.js';
import { MARKETS, dims } from '../common.js';
import { checkout, capture, fulfil, progress, sweep, withdraw, askCosts } from './orders.js';
import * as studio from './suppliers/studio.js';
import { checkPaypal } from './pay.js';
import { checkReceipts } from './receipts.js';
import { send } from './mail.js';

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    let res;
    try {
      if (!/^\/(api|s)\//.test(url.pathname)) return await page(req, env, url);
      await init(env);
      res = await route(req, env, ctx, url);
    } catch (e) {
      if (!(e instanceof Refuse)) console.error(req.method, url.pathname, e.stack);
      res = e instanceof Refuse ? json({ error: e.message, en: e.en, ...e.extra }, e.status) : json({ error: 'משהו השתבש בשרת. אפשר לנסות שוב', en: 'Something went wrong on our side. Please try again' }, 500);
    }
    res = new Response(res.body, res);
    res.headers.set('x-content-type-options', 'nosniff');
    return res;
  },
  async scheduled(event, env) { await init(env); await sweep(env); },
};

/** A page of the shop. Other sites need full addresses for its picture and its other language, and only the request knows which domain the shop is on. */
async function page(req, env, url) {
  const full = (name) => ({ element: (el) => { el.setAttribute(name, new URL(el.getAttribute(name), url.origin).href); } });
  return new HTMLRewriter().on('meta[property="og:image"], meta[property="og:url"]', full('content')).on('link[rel="canonical"], link[rel="alternate"]', full('href')).transform(await env.ASSETS.fetch(req));
}

const body = async (req) => { try { return (await req.json()) ?? {}; } catch { throw new Refuse('בקשה לא תקינה'); } };
const ip = (req) => req.headers.get('cf-connecting-ip') ?? 'local';

async function route(req, env, ctx, url) {
  const [, area, what, a, b, c] = url.pathname.split('/');
  const is = (method, name) => req.method === method && what === name;
  if (area === 's') return share(env, url, what, a === 'en');

  if (is('GET', 'shop')) return json({ ...(await shop(env, url.origin)), country: req.cf?.country });
  if (is('POST', 'checkout')) {
    await limit(env, 'checkout:' + ip(req), 20, 10);
    const s = await settings(env);
    if (!s.open) throw new Refuse(['החנות עדיין לא נפתחה להזמנות', 'The shop is not open for orders yet'], 503);
    return json(await checkout(env, s, await body(req), url.origin));
  }
  if (is('POST', 'capture')) {
    const after = await capture(env, await settings(env), (await body(req)).order);
    if (after) ctx.waitUntil(after());
    return json({ ok: true });
  }
  if (is('POST', 'cancel')) {
    await limit(env, 'cancel:' + ip(req), 10, 15);
    const { after, ...out } = await withdraw(env, await settings(env), await body(req));
    if (after) ctx.waitUntil(after());
    return json(out);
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
  const s = await settings(env), list = await photos(env), open = Object.keys(MARKETS).filter((m) => s.markets[m]), on = open.length ? open : ['il'];
  return {
    open: s.open, mode: s.mode, rights: catalog.rights, mat: catalog.mat, frames: catalog.frames, sizes: catalog.sizes, business: s.business,
    paypal: s.open ? s.paypalClientId[s.mode] : '', madeAbroad: s.supplier === 'prodigi',
    prices: Object.fromEntries(on.map((m) => [m, s.prices[m]])), days: s.days,
    photos: list.map((p) => ({ id: p.id, title: p.title, place: p.place, alt: p.alt || p.title, en: p.en, shape: p.shape, tone: p.tone, img: img(p, origin), sizes: Object.fromEntries(on.map((m) => [m, forSale(p, s, m)])) }))
      .filter((p) => Object.values(p.sizes).some((z) => z.length)),
  };
}

async function status(env, orderId) {
  const o = await order(env, String(orderId));
  if (!o || o.status === 'new') throw new Refuse(['ההזמנה לא נמצאה', 'We could not find this order'], 404);
  const { items, market, currency, trackingUrl, cancel } = o.data;
  const step = { paid: 'paid', sending: 'paid', hold: 'paid', sent: 'paid', production: 'production', shipped: 'shipped', cancelled: 'cancelled' }[o.status];
  return { no: orderNo(o), step, total: o.total, market, currency, tracking: o.tracking, carrier: o.carrier, trackingUrl, cancel: cancel?.at, items: items.map(({ title, en, shape, size, frame, qty }) => ({ title, en, shape, size, frame, qty })) };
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
<body><main><h1>הזמנה ${orderNo(o)}</h1><ul>${o.data.items.map((i) => `<li>${esc(i.title)}, ${dims(catalog.sizes.find((z) => z.id === i.size), i.shape)} ס״מ, ${i.qty} יח׳</li>`).join('')}</ul>${saved}
${done ? '<p>ההזמנה סומנה כנשלחה. תודה.</p>' : `<form method="post"><label for="st">סטטוס</label><select id="st" name="status"><option value="production">בהדפסה ומסגור</option><option value="shipped">נשלחה ללקוח</option></select>
<label for="ca">חברת משלוחים</label><input id="ca" name="carrier" autocomplete="off"><label for="tr">מספר מעקב</label><input id="tr" name="tracking" dir="ltr" autocomplete="off"><label for="ur">קישור למעקב, אם יש</label><input id="ur" name="url" type="url" dir="ltr" autocomplete="off"><button>שמירה</button></form>`}</main></body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

/** A link with a picture for WhatsApp and social media. People land in the shop itself. */
async function share(env, url, photo, en) {
  const p = (await photos(env)).find((x) => x.id === photo && !x.hidden), home = en ? '/en' : '/';
  if (!p) return Response.redirect(url.origin + home, 302);
  const src = img(p, url.origin)[1000], to = `${home}#p-${p.id}`, title = esc((en && p.en?.title) || p.title);
  return new Response(`<!doctype html><html ${en ? 'lang="en"' : 'lang="he" dir="rtl"'}><head><meta charset="utf-8"><title>${title}</title><meta property="og:title" content="${title}"><meta property="og:description" content="${en ? 'Framed photograph with a white mat.' : 'צילום ממוסגר עם פספרטו לבן.'} Cordovi Prints"><meta property="og:image" content="${esc(new URL(src, url.origin).href)}"><meta name="twitter:card" content="summary_large_image"><meta http-equiv="refresh" content="0;url=${esc(to)}"></head><body><a href="${esc(to)}">${title}</a></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/* ---- admin ---- */
function readiness(s, have, list) {
  const m = s.mode, on = Object.keys(MARKETS).filter((x) => s.markets[x]);
  return [
    { id: 'photos', ok: list.some((p) => !p.hidden && sizesFor(p).length), text: 'לפחות תמונה אחת עם קובץ הדפסה' },
    { id: 'business', ok: !!(s.business.name && s.business.number && s.business.address && s.business.phone && s.business.email), text: 'פרטי העסק, שחייבים להופיע באתר' },
    { id: 'paypal', ok: !!(s.paypalClientId[m] && have['paypalSecret:' + m]), text: 'חיבור PayPal' },
    { id: 'mail', ok: !!(have.resendKey && s.mailFrom && s.alertEmail), text: 'שליחת מיילים ללקוחות ולספק' },
    ...(on.length ? on : ['none']).map((x) => {
      const miss = x === 'none' ? ['לבחור לאן מוכרים'] : lacks(s, have, x);
      return { id: 'markets', ok: !miss.length, text: `מכירה ${MARKETS[x]?.to ?? 'ללקוחות'}${miss.length ? ': ' + miss.join(', ') : ''}` };
    }),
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
      settings: s, secrets: have, ready: readiness(s, have, list), sizes: catalog.sizes, frames: catalog.frames, minDpi: catalog.minDpi, rights: catalog.rights,
      photos: list.map(({ file, next, ...p }) => ({ ...p, img: img(p, url.origin), sizes: sizesFor({ ...p, file }), sold: Object.fromEntries(Object.keys(MARKETS).map((m) => [m, forSale({ ...p, file }, s, m)])), file: file && { w: file.w, h: file.h, bytes: file.bytes, turned: !!file.turned, dpi: Object.fromEntries(catalog.sizes.filter((z) => z.square === (p.shape === 'square')).map((z) => [z.id, dpi(z, file.px)])) } })),
      orders: results.map((r) => ({ no: orderNo(r), id: r.id, status: r.status, mode: r.mode, supplier: r.supplier, total: r.total, ref: r.ref, tracking: r.tracking, carrier: r.carrier, error: r.error, receipt: r.receipt, capture: r.capture, created: r.created, ...JSON.parse(r.data) })),
    });
  }
  if (is('PUT', 'settings')) {
    const now = change(s, await body(req));
    if (now.mode !== s.mode) { // a change between test and live always closes the shop first, and Prodigi has to be asked for its prices again
      now.open = false;
      for (const m in MARKETS) if (m !== 'il') { now.checked[m] = 0; for (const z in now.costs[m]) now.costs[m][z] = 0; }
    }
    if (now.open) {
      // To open the shop everything has to be there. Once it is open, a change may not take away something it needs.
      const [have, list] = [await haveSecrets(env), await photos(env)], miss = (x) => readiness(x, have, list).filter((r) => !r.ok).map((r) => r.text);
      const before = s.open ? miss(s) : [], gone = miss(now).filter((t) => !before.includes(t));
      if (gone.length) throw new Refuse('אי אפשר עדיין. חסר: ' + gone.join(', '), 409);
    }
    await saveSettings(env, now);
    return json(now);
  }
  if (is('PUT', 'secret')) { const p = await body(req); await saveSecret(env, p.key, p.value); return json({ ok: true }); }
  if (is('POST', 'check')) {
    if (a === 'paypal') { await checkPaypal(env, s); return json({ note: 'החיבור ל-PayPal תקין' }); }
    if (a === 'mail') { await send(env, s, { to: s.alertEmail, subject: 'בדיקת מייל', html: '<h1 style="font-size:24px">המיילים מחוברים</h1><p>כך ייראו ההודעות ללקוחות.</p>', key: 'check-' + Date.now() }); return json({ note: 'נשלח מייל בדיקה אל ' + s.alertEmail }); }
    if (a === 'receipts') return json(await checkReceipts(env, s));
    if (a === 'studio') return json(await studio.check(env, s));
    if (a === 'prodigi' && Object.hasOwn(MARKETS, b)) { const { settings: now, ...out } = await askCosts(env, s, b); return json(out); }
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
    } else if (b === 'refunded') { // closes an order that the customer cancelled, wherever it was
      const r = await env.DB.prepare("UPDATE orders SET status='cancelled', data=json_set(data,'$.cancel.refunded',?) WHERE id=? AND json_extract(data,'$.cancel') IS NOT NULL").bind(Date.now(), a).run();
      if (!r.meta.changes) throw new Refuse('הלקוח לא ביטל את ההזמנה הזאת', 409);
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
    const t = (v, d, n) => (typeof v === 'string' ? v.trim().slice(0, n) : d ?? ''), en = (k, n) => t(p.en?.[k], old?.en?.[k], n);
    const next = {
      ...(old ?? { id: 'p-' + id(6).toLowerCase().replace(/[^a-z0-9]/g, '0'), sort: Math.min(0, ...list.map((x) => x.sort)) - 1, shape: 'portrait', tone: 'color' }),
      title: t(p.title, old?.title, 80), place: t(p.place, old?.place, 80), alt: t(p.alt, old?.alt, 200), source: t(p.source, old?.source, 120),
      en: { title: en('title', 80), place: en('place', 80), alt: en('alt', 200) },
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
