/* Runs the real server in Cloudflare's local runtime against stand-ins for PayPal, Prodigi, Resend and Morning. No real money, mail or prints. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createTestHarness } from 'wrangler';
import { stamp, readImage } from '../image.js';

const root = new URL('..', import.meta.url).pathname, PASS = 'a-long-test-password', H = 3600000;
let shop, base, mock, db, bucket, token, seen, plan;

before(async () => {
  mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; }).on('end', async () => {
      let body; try { body = JSON.parse(raw); } catch { body = raw; }
      const [, svc, ...rest] = req.url.split('/'), path = rest.join('/');
      const call = { svc, path, method: req.method, body, headers: req.headers };
      seen.push(call);
      const [status, out] = (await plan[svc]?.(call)) || answer(call);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    });
  });
  await new Promise((ok) => mock.listen(0, '127.0.0.1', ok));
  const at = `http://127.0.0.1:${mock.address().port}/`;
  shop = createTestHarness({ root, workers: [{
    configPath: './wrangler.jsonc', secrets: { ADMIN_PASSWORD: PASS },
    vars: { PAYPAL_BASE: at + 'paypal', PRODIGI_BASE: at + 'prodigi', RESEND_BASE: at + 'resend', MORNING_AUTH: at + 'morning/token', MORNING_BASE: at + 'morning' },
  }] });
  ({ url: base } = await shop.listen());
  ({ DB: db, FILES: bucket } = await shop.getWorker().getEnv());
  seen = []; plan = {};
  assert.equal((await api('POST', 'admin/login', { password: 'wrong' })).status, 401);
  assert.equal((await api('GET', 'admin/state')).status, 401);
  token = (await ok('POST', 'admin/login', { password: PASS })).token;
});
after(async () => { await shop?.close(); mock?.close(); });

/* ---- the stand-ins ---- */
const paypal = new Map();
const quote = (body, from, items, shipping) => ({ outcome: 'Created', quotes: [{ costSummary: { items: { amount: items.toFixed(2), currency: body.currencyCode }, shipping: { amount: shipping.toFixed(2), currency: body.currencyCode } }, shipments: [{ fulfillmentLocation: { countryCode: from } }] }] });
/** Where Prodigi makes a parcel for each country, and what it takes for one. */
const made = { IL: 'GB', US: 'US', GB: 'GB', DE: 'DE', ES: 'DE', GR: 'NL' };
function answer({ svc, path, method, body }) {
  if (svc === 'paypal') {
    if (path === 'v1/oauth2/token') return [200, { access_token: 'T' }];
    if (path === 'v2/checkout/orders') { const id = 'PP' + (paypal.size + 1); paypal.set(id, body.purchase_units[0].amount); return [201, { id }]; }
    const id = path.split('/')[3];
    return [method === 'POST' ? 201 : 200, { id, purchase_units: [{ payments: { captures: [{ id: 'CAP-' + id, status: 'COMPLETED', amount: paypal.get(id) }] } }] }];
  }
  if (svc === 'resend') return [200, { id: 'm' }];
  if (svc === 'morning') return path === 'token' ? [200, { accessToken: 'M' }] : [200, { id: 'DOC1' }];
  if (svc === 'prodigi') {
    if (path.startsWith('products/')) return [200, { outcome: 'Ok', product: { sku: path.slice(9), attributes: { color: ['black', 'white', 'natural', 'gold'], mount: ['2.4mm'], mountColor: ['Black', 'Off White', 'Snow white'], glaze: ['Acrylic / Perspex'], paperType: ['EMA'] }, variants: [{ attributes: { color: 'black' }, shipsTo: Object.keys(made) }] } }];
    if (path === 'quotes') return [200, quote(body, made[body.destinationCountryCode], 40, body.destinationCountryCode === 'GR' ? 30 : 20)];
    if (path === 'orders') return [200, { outcome: 'Created', order: { id: 'ord_1' } }];
    return [200, { order: { id: 'ord_1', status: { stage: 'Complete', details: {} }, shipments: [{ status: 'Shipped', carrier: { name: 'DHL' }, tracking: { number: 'TR9', url: 'https://track.test/TR9' } }] } }];
  }
  return [404, {}];
}

/* ---- helpers ---- */
const api = (method, path, body, headers = {}) => shop.fetch('/api/' + path, {
  method, redirect: 'manual', headers: { ...(token && { authorization: 'Bearer ' + token }), ...headers },
  body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
});
const ok = async (...a) => { const r = await api(...a), j = await r.json(); assert.ok(r.ok, `${a[0]} ${a[1]}: ${r.status} ${j.error}`); return j; };
const no = async (status, ...a) => { const r = await api(...a), j = await r.json(); assert.equal(r.status, status, JSON.stringify(j)); return j.error; };
const row = (id) => db.prepare('SELECT * FROM orders WHERE id=?').bind(id).first();
const until = async (fn) => { for (let n = 0; n < 60; n++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('timed out: ' + fn); };
/** The same request many times at once, each on a connection of its own. (shop.fetch sends them one after the other.) */
const crowd = (n, path, body) => Promise.all(Array.from({ length: n }, () => new Promise((done, fail) => {
  const req = http.request(new URL('/api/' + path, base), { method: 'POST', agent: false, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token } }, (res) => { res.resume().on('end', () => done(res.statusCode)); });
  req.on('error', fail).end(JSON.stringify(body));
})));
const cron = async () => shop.getWorker().scheduled({ cron: '*/15 * * * *' });
const mails = (to) => seen.filter((c) => c.svc === 'resend' && c.body.to[0] === to);

/** A JPEG as far as its headers go, with a camera's metadata in it. */
const jpeg = (w, h) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, 18, ...Buffer.from('Exif\0\0GPS-SECRET'), 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);
/** The three parts of an upload, as the admin screen sends them. */
const small = (w, h, long) => jpeg(Math.round(w * long / Math.max(w, h)), Math.round(h * long / Math.max(w, h)));
const upload = async (id, w, h) => {
  const r = await ok('PUT', `admin/photos/${id}/file`, jpeg(w, h));
  if (r.shape === 'landscape') await ok('PUT', `admin/photos/${id}/turned?v=${r.v}`, jpeg(h, w));
  for (const n of [720, 1000]) await ok('PUT', `admin/photos/${id}/${n}?v=${r.v}`, small(w, h, n));
  return r;
};
const sale = async (id) => (await ok('GET', 'shop')).photos.find((p) => p.id === id);
const buyer = { country: 'IL', name: 'דנה כהן', email: 'dana@example.com', phone: '050-1234567', street: 'הרצל 10', unit: 'דירה 3', city: 'תל אביב', zip: '6688312', note: '' };
const bag = (o = {}) => ({ items: [{ photo: 'atrium', size: '50x70', frame: 'black', qty: 1 }], customer: buyer, terms: true, total: 690, ...o });
const buy = async (o) => { const r = await ok('POST', 'checkout', bag(o)); await ok('POST', 'capture', { order: r.order }); return r.order; };
const config = (o) => ok('PUT', 'admin/settings', o);

test('the shop stays closed until everything is in place', async () => {
  assert.equal((await ok('GET', 'shop')).photos.length, 0, 'no photo is for sale before its print file is in');
  await no(503, 'POST', 'checkout', bag());
  assert.match(await no(409, 'PUT', 'admin/settings', { open: true }), /PayPal/);
  assert.deepEqual((await upload('atrium', 4000, 6000)).sizes, ['30x40', '50x70', '70x100']);
  assert.deepEqual((await upload('boat', 1500, 1000)).sizes, [], 'too small to print');
  await no(400, 'PUT', 'admin/photos/wing/file', jpeg(4000, 3000));
  await config({ business: { name: 'Shop', number: '123', address: 'Road 1', phone: '03', email: 'shop@example.com' }, paypalClientId: { test: 'CID', live: 'LIVE' }, mailFrom: 'orders@example.com', alertEmail: 'owner@example.com', studio: { email: 'studio@example.com' } });
  for (const [key, value] of [['paypalSecret:test', 'PS'], ['paypalSecret:live', 'PL'], ['resendKey', 'RK'], ['prodigiKey:test', 'PK'], ['prodigiKey:live', 'PKL']]) await ok('PUT', 'admin/secret', { key, value });
  const { results } = await db.prepare("SELECT value FROM settings WHERE key LIKE 'secret:%'").all();
  assert.ok(results.length === 5 && results.every((r) => r.value.length > 25), 'keys are stored encrypted');
  assert.ok((await config({ open: true })).open);
  assert.equal((await config({ mode: 'live' })).open, false, 'switching to live closes the shop');
  await config({ open: true });
  const s = await ok('GET', 'shop');
  assert.deepEqual(s.photos.map((p) => p.id), ['atrium']);
  assert.equal(s.paypal, 'LIVE');
});

test('nobody can reach the full-size file, and small copies carry the owner’s name', async () => {
  const pub = JSON.stringify(await ok('GET', 'shop'));
  assert.doesNotMatch(pub, /print\//, 'the shop does not say where the print files are');
  const key = (await bucket.list({ prefix: 'print/' })).objects[0].key;
  const mine = token;
  token = '';
  for (const path of [`img/atrium/file`, `img/atrium/${encodeURIComponent('../../' + key)}`, `img/${encodeURIComponent('../print/atrium')}/${key.split('/').pop()}`, `file/x/0`, `file/x/0?e=99999999999&s=x`]) {
    const r = await api('GET', path);
    assert.ok([403, 404].includes(r.status), path + ' ' + r.status);
  }
  assert.equal((await api('PUT', 'admin/photos/atrium/1000?v=x', jpeg(600, 900))).status, 401);
  token = mine;
  const { v } = await ok('PUT', 'admin/photos/atrium/file', jpeg(4000, 6000));
  await ok('PUT', `admin/photos/atrium/720?v=${v}`, jpeg(480, 720));
  for (const n of [720, 1000]) assert.match(await no(400, 'PUT', `admin/photos/atrium/${n}?v=${v}`, jpeg(1001, 1500)), /גדולה מדי/);
  await upload('atrium', 4000, 6000);
  const p = await sale('atrium'), file = Buffer.from(await (await shop.fetch(p.img[1000])).arrayBuffer());
  const text = file.toString('latin1');
  assert.equal(text.split('Copyright Idan Cordovi. All rights reserved.').length - 1, 3, 'in EXIF, IPTC and XMP');
  assert.match(text, /without prior written permission/);
  assert.doesNotMatch(text, /GPS-SECRET/);
  assert.deepEqual({ ...readImage(file) }, { type: 'image/jpeg', w: 667, h: 1000, turned: false });
  const { results } = await db.prepare('SELECT data FROM photos').all();
  assert.ok(results.length === 15 && results.every((r) => JSON.parse(r.data).rights === 'Copyright Idan Cordovi. All rights reserved.'), 'in the database too');
});

test('an upload that breaks off in the middle changes nothing in the shop', async () => {
  const before = await sale('atrium');
  const half = await ok('PUT', 'admin/photos/atrium/file', jpeg(6000, 6000));
  await ok('PUT', `admin/photos/atrium/720?v=${half.v}`, jpeg(720, 720));
  assert.deepEqual(await sale('atrium'), before, 'the old picture is still sold, in its old shape');
  assert.equal((await shop.fetch(before.img[720])).status, 200);
  await upload('atrium', 4000, 6000);
  await no(409, 'PUT', `admin/photos/atrium/1000?v=${half.v}`, jpeg(1000, 1000));
  const now = await sale('atrium');
  assert.notEqual(now.img[720], before.img[720]);
  assert.equal((await shop.fetch(before.img[720])).status, 404, 'the replaced pictures are gone');
  assert.equal((await bucket.list({ prefix: 'print/atrium/' })).objects.length, 1, 'and so are the old and the broken-off files');
});

test('a new photo is born complete, with its name', async () => {
  const { id } = await ok('POST', 'admin/photos', { title: 'שקיעה ביפו', source: 'sunset', tone: 'color' });
  assert.equal(await sale(id), undefined);
  await upload(id, 6000, 4000);
  const p = await sale(id);
  assert.deepEqual([p.title, p.alt, p.shape], ['שקיעה ביפו', 'שקיעה ביפו', 'landscape']);
  assert.equal((await ok('GET', 'shop')).photos[0].id, id, 'the newest comes first');
  await ok('DELETE', `admin/photos/${id}`);
  assert.equal((await shop.fetch(p.img[1000])).status, 404);
});

test('the metadata keeps the colour profile and every pixel', () => {
  const rights = JSON.parse(readFileSync(root + 'catalog.json')).rights;
  const icc = [0xff, 0xe2, 0, 16, ...Buffer.from('ICC_PROFILE\0\x01\x01')], src = jpeg(10, 10);
  const out = Buffer.concat(stamp(Uint8Array.from([...src.slice(0, 2), ...icc, ...src.slice(2)]), rights));
  assert.ok(out.includes(Buffer.from(icc)));
  assert.ok(out.subarray(-Buffer.from(src).length + 22).equals(Buffer.from(src.slice(22))));
  const again = Buffer.concat(stamp(out, rights));
  assert.ok(again.equals(out), 'a second stamp changes nothing');
});

test('the server decides the price and checks the order', async () => {
  await config({ costs: { il: { '50x70': 7777.5 } } });
  assert.equal((await ok('GET', 'admin/state')).settings.costs.il['50x70'], 7777.5);
  assert.doesNotMatch(JSON.stringify(await ok('GET', 'shop')), /7777/, 'customers do not see what the supplier takes');
  await no(400, 'PUT', 'admin/settings', { costs: { il: { '50x70': -1 } } });
  await no(400, 'PUT', 'admin/settings', { prices: { us: { '50x70': 1.5 } } });
  await no(409, 'POST', 'checkout', bag({ total: 1 }));
  await no(400, 'POST', 'checkout', bag({ terms: false }));
  await no(400, 'POST', 'checkout', bag({ items: [{ photo: 'atrium', size: '50x70', frame: 'black', qty: 0.5 }] }));
  await no(409, 'POST', 'checkout', bag({ items: [{ photo: 'boat', size: '30x40', frame: 'black', qty: 1 }] }));
  assert.match(await no(400, 'POST', 'checkout', bag({ customer: { ...buyer, zip: '12' } })), /מיקוד/);
  seen = [];
  await ok('POST', 'checkout', bag({ items: [{ photo: 'atrium', size: '50x70', frame: 'black', qty: 2, price: 1 }], total: 1380 }));
  assert.equal(seen.find((c) => c.path === 'v2/checkout/orders').body.purchase_units[0].amount.value, '1380.00');
});

test('an Israeli studio gets a paid order by itself, and the customer hears about it', async () => {
  seen = [];
  const id = await buy();
  await until(async () => (await row(id)).status === 'sent');
  const [m] = mails('studio@example.com');
  assert.match(m.body.html, /מסגרת שחורה: רוחב 50 ס״מ, גובה 70 ס״מ/);
  assert.match(m.body.html, /פספרטו לבן: 5 ס״מ מכל צד<br>פתח בפספרטו: רוחב 40 ס״מ, גובה 60 ס״מ/);
  assert.match(m.body.html, /הרצל 10/);
  assert.doesNotMatch(m.body.html, /690/, 'the studio does not see the retail price');
  assert.equal(mails('dana@example.com').length, 1);
  assert.doesNotMatch(mails('dana@example.com')[0].body.html, /api\/file/, 'the customer does not get the file');
  const links = [...m.body.html.matchAll(/href="([^"]+)"/g)].map((x) => x[1].replace(/&#(\d+);/g, (_, c) => String.fromCharCode(c)));
  const file = links.find((l) => l.includes('/api/file/')), page = links.find((l) => l.includes('/api/studio/'));
  const r = await shop.fetch(file);
  assert.equal(r.status, 200);
  assert.equal(readImage(new Uint8Array(await r.arrayBuffer())).h, 6000, 'the printer gets the full file');
  for (const bad of [file.replace(/s=.{4}/, 's=AAAA'), file.replace('/0?', '/1?'), file.replace(/e=\d+/, 'e=99999999999'), page.replace(/t=.{4}/, 't=AAAA')]) assert.equal((await shop.fetch(bad)).status, 403);

  await ok('POST', 'capture', { order: id }); // a second click
  await cron();
  assert.equal(mails('studio@example.com').length, 1, 'never sent twice');
  await no(409, 'POST', `admin/orders/${id}/retry`, {});
  await no(409, 'POST', `admin/orders/${id}/cancel`, {});

  assert.equal((await shop.fetch(page)).status, 200);
  assert.equal((await ok('GET', 'order/' + id)).step, 'paid', 'looking at the page changes nothing');
  const form = (o) => shop.fetch(page, { method: 'POST', body: new URLSearchParams(o) });
  await form({ status: 'production' });
  assert.equal((await ok('GET', 'order/' + id)).step, 'production');
  await form({ status: 'shipped', carrier: 'שליח', tracking: 'IL55<b>', url: 'javascript:alert(1)' });
  const o = await ok('GET', 'order/' + id);
  assert.deepEqual([o.step, o.tracking, o.trackingUrl], ['shipped', 'IL55<b>', null]);
  assert.match(mails('dana@example.com')[1].body.html, /IL55&#60;b&#62;/);
  assert.equal((await shop.fetch(file)).status, 200);
  await db.prepare('UPDATE orders SET shipped_at=? WHERE id=?').bind(Date.now() - 15 * 24 * H, id).run();
  assert.equal((await shop.fetch(file)).status, 403, 'the link dies two weeks after shipping');
});

test('a landscape photo is framed lying down', async () => {
  await upload('wing', 6000, 4000);
  seen = [];
  const id = await buy({ items: [{ photo: 'wing', size: '30x40', frame: 'oak', qty: 2 }], total: 780 });
  await until(async () => (await row(id)).status === 'sent');
  assert.match(mails('studio@example.com')[0].body.html, /מסגרת מעץ טבעי: רוחב 40 ס״מ, גובה 30 ס״מ/);
  assert.match(mails('dana@example.com')[0].body.html, /40\u200e×\u200e30 ס״מ, מסגרת מעץ טבעי, 2 יחידות/);
  assert.equal((await ok('GET', 'order/' + id)).items[0].shape, 'landscape');
  await ok('POST', `admin/orders/${id}/shipped`, {});
});

test('a supplier that goes quiet is reminded, and then the owner is told, once each', async () => {
  seen = [];
  const id = await buy(), age = (d) => db.prepare('UPDATE orders SET sent_at=? WHERE id=?').bind(Date.now() - d * 24 * H, id).run();
  await until(async () => (await row(id)).status === 'sent');
  await age(11); await cron(); await cron();
  assert.deepEqual(mails('studio@example.com').map((m) => m.body.subject.startsWith('תזכורת')), [false, true]);
  assert.equal(mails('owner@example.com').length, 0);
  await age(17); await cron(); await cron();
  assert.equal(mails('studio@example.com').length, 2);
  assert.match(mails('owner@example.com').map((m) => m.body.subject).join('|'), /^הזמנה C\d+ מתעכבת$/);
  await ok('POST', `admin/orders/${id}/shipped`, {});
});

test('a customer who clicks many times pays once and gets one order', async () => {
  seen = [];
  const { order } = await ok('POST', 'checkout', bag());
  assert.deepEqual(await crowd(8, 'capture', { order }), Array(8).fill(200));
  await until(async () => (await row(order)).status === 'sent');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(mails('dana@example.com').length, 1, 'one confirmation');
  assert.equal(mails('studio@example.com').length, 1, 'one print');
  assert.deepEqual([...new Set(seen.filter((c) => c.path.endsWith('/capture')).map((c) => c.headers['paypal-request-id']))], ['cap-' + order], 'PayPal can tell that they are the same payment');
});

test('a declined card is not an order, and a lost answer does not charge twice', async () => {
  seen = [];
  const r = await ok('POST', 'checkout', bag());
  plan.paypal = (c) => c.path.endsWith('/capture') && [422, { details: [{ issue: 'INSTRUMENT_DECLINED' }] }];
  const d = await api('POST', 'capture', { order: r.order });
  assert.deepEqual([d.status, (await d.json()).restart], [402, true]);
  plan.paypal = (c) => c.path.endsWith('/capture') && [500, {}];
  assert.equal((await api('POST', 'capture', { order: r.order })).status, 402);
  plan = {};
  assert.equal((await row(r.order)).status, 'new');
  assert.equal((await api('GET', 'order/' + r.order)).status, 404);
  // The customer paid and closed the window: the timer finds it.
  await db.prepare('UPDATE orders SET created=? WHERE id=?').bind(Date.now() - H, r.order).run();
  await cron();
  assert.equal((await row(r.order)).status, 'sent');
  assert.equal(mails('studio@example.com').length, 1);
  // A payment that does not match the order never becomes one.
  const w = await ok('POST', 'checkout', bag());
  paypal.set(w.paypal, { currency_code: 'ILS', value: '1.00' });
  assert.equal((await api('POST', 'capture', { order: w.order })).status, 500);
  assert.equal((await row(w.order)).status, 'new');
  await db.prepare('DELETE FROM orders WHERE id=?').bind(w.order).run();
});

test('a supplier that is down gets the order later, word for word, and then the owner is told', async () => {
  seen = [];
  const down = (c) => c.body.to?.[0] === 'studio@example.com' && [500, {}];
  plan.resend = down;
  const id = await buy();
  await until(async () => (await row(id)).attempts === 1);
  assert.equal((await row(id)).status, 'paid');
  await cron();
  assert.equal((await row(id)).attempts, 1, 'waits before the next try');
  await db.prepare('UPDATE orders SET next_try=0 WHERE id=?').bind(id).run();
  await cron();
  const [a, b] = mails('studio@example.com');
  assert.deepEqual([a.body, a.headers['idempotency-key']], [b.body, b.headers['idempotency-key']]);
  assert.equal(mails('owner@example.com').length, 0);
  await db.prepare('UPDATE orders SET next_try=0, attempts=7 WHERE id=?').bind(id).run();
  await cron();
  assert.equal((await row(id)).status, 'hold');
  assert.equal(mails('owner@example.com').length, 1);
  plan = {};
  await ok('POST', `admin/orders/${id}/retry`, {});
  assert.equal((await row(id)).status, 'sent');

  // Many workers at the same moment, all with the same order.
  seen = [];
  await db.prepare("UPDATE orders SET status='paid', next_try=0 WHERE id=?").bind(id).run();
  await crowd(8, `admin/orders/${id}/retry`, {});
  assert.equal((await row(id)).status, 'sent');
  assert.equal(mails('studio@example.com').length, 1, 'only one of them sends it');
});

test('test orders never reach the studio', async () => {
  await config({ mode: 'test' }); await config({ open: true });
  seen = [];
  const id = await buy();
  await until(async () => (await row(id)).status === 'sent');
  assert.equal(mails('studio@example.com').length, 0);
  assert.match(mails('owner@example.com')[0].body.html, /בדיקה, לא להפיק/);
  await config({ mode: 'live' }); await config({ open: true });
});

test('Prodigi: check, order with a white mat, tracking', async () => {
  await db.prepare('DELETE FROM hits').run(); // these tests buy more than one visitor may in ten minutes
  const c = await ok('POST', 'admin/check/prodigi/il', {});
  assert.ok(c.sizes.length === 6 && c.sizes.every((s) => s.ok), JSON.stringify(c.sizes));
  await config({ supplier: 'prodigi' });
  assert.equal((await ok('GET', 'shop')).madeAbroad, true);
  await no(400, 'POST', 'checkout', bag());
  seen = [];
  const id = await buy({ customer: { ...buyer, name: 'Dana Cohen', street: 'Herzl 10', unit: '', city: 'Tel Aviv' }, items: [{ photo: 'atrium', size: '30x40', frame: 'oak', qty: 1 }], total: 390 });
  await until(async () => (await row(id)).status === 'sent');
  const { body, headers } = seen.find((x) => x.svc === 'prodigi' && x.path === 'orders');
  assert.equal(headers['x-api-key'], 'PKL');
  assert.equal(body.idempotencyKey, id);
  assert.deepEqual([body.items[0].sku, body.items[0].attributes.color, body.items[0].attributes.mountColor], ['GLOBAL-CFPM-12X16', 'natural', 'Snow white']);
  assert.equal((await shop.fetch(body.items[0].assets[0].url)).status, 200);
  await cron();
  assert.deepEqual([(await row(id)).status, (await row(id)).tracking], ['shipped', 'TR9']);
  assert.equal(mails('dana@example.com').length, 2);

  // Its products are all upright: a landscape photo goes there lying on its side, or it would be cut.
  seen = [];
  const latin = { ...buyer, name: 'Dana Cohen', street: 'Herzl 10', unit: '', city: 'Tel Aviv' };
  const wide = await buy({ customer: latin, items: [{ photo: 'atrium', size: '30x40', frame: 'black', qty: 1 }, { photo: 'wing', size: '50x70', frame: 'black', qty: 1 }], total: 1080 });
  await until(async () => (await row(wide)).status === 'sent');
  const sent = seen.find((x) => x.path === 'orders').body.items;
  assert.equal(sent[1].sku, 'GLOBAL-CFPM-20X28');
  const got = await Promise.all(sent.map(async (i) => readImage(new Uint8Array(await (await shop.fetch(i.assets[0].url)).arrayBuffer()))));
  assert.deepEqual(got.map((x) => [x.w, x.h]), [[4000, 6000], [4000, 6000]]);
  assert.equal((await shop.fetch(sent[0].assets[0].url.replace('/0?', '/0t?'))).status, 403);
  await cron();

  const { v } = await ok('PUT', 'admin/photos/wing/file', jpeg(6000, 4000));
  await no(400, 'PUT', `admin/photos/wing/turned?v=${v}`, jpeg(6000, 4000));
  for (const n of [720, 1000]) await ok('PUT', `admin/photos/wing/${n}?v=${v}`, small(6000, 4000, n));
  assert.equal(await sale('wing'), undefined, 'without the turned copy it is not sold through Prodigi');
  await no(409, 'POST', 'checkout', bag({ customer: latin, items: [{ photo: 'wing', size: '50x70', frame: 'black', qty: 1 }] }));
  await config({ supplier: 'studio' });
  assert.ok(await sale('wing'), 'a studio does not need it');
  await upload('wing', 6000, 4000);
  assert.equal((await bucket.list({ prefix: 'print/wing/' })).objects.length, 2, 'the replaced files are gone');
});

test('receipts go out once, and a failure does not stop the order', async () => {
  for (const [key, value] of [['morningId:live', 'A'], ['morningSecret:live', 'B']]) await ok('PUT', 'admin/secret', { key, value });
  await config({ receipts: { on: true } });
  seen = [];
  const id = await buy();
  await until(async () => (await row(id)).status === 'sent');
  assert.equal((await row(id)).receipt, 'done:DOC1');
  assert.deepEqual(seen.filter((c) => c.path === 'documents').map((c) => c.body.type), [400], 'a receipt');
  await config({ business: { vat: true } });
  plan.morning = (c) => c.path === 'documents' && [400, { errorMessage: 'no' }];
  const two = await buy();
  await until(async () => (await row(two)).status === 'sent');
  assert.equal((await row(two)).receipt, 'failed');
  assert.equal(seen.findLast((c) => c.path === 'documents').body.type, 320, 'a tax invoice, for a business that pays VAT');
  await until(() => mails('owner@example.com').length === 1);
  assert.match(mails('owner@example.com')[0].body.html, /הקבלה להזמנה C\d+ לא הופקה/);
  plan = {};
  await config({ receipts: { on: false }, business: { vat: false } });
});

const john = { country: 'US', name: 'John Smith', email: 'john@example.com', phone: '+1 (212) 555-0100', street: '10 Main Street', unit: 'Apt 4', city: 'New York', state: 'NY', zip: '10001', note: '' };
const abroad = (o = {}) => bag({ customer: john, lang: 'en', total: 320, ...o });
const english = async (...a) => (await (await api(...a)).json()).en;

test('a market abroad opens only when it is ready, and only for sizes that are made there and leave a profit', async () => {
  await db.prepare('DELETE FROM hits').run();
  assert.deepEqual(Object.keys((await ok('GET', 'shop')).prices), ['il'], 'only Israel is open at first');
  assert.match(await no(409, 'POST', 'checkout', abroad()), /לא שולחים למדינה/);
  assert.match(await no(409, 'PUT', 'admin/settings', { markets: { us: true } }), /ארצות הברית: שם וכתובת העסק באנגלית, בדיקת עלויות/);
  await config({ business: { nameEn: 'Example Prints', addressEn: '1 Road, Tel Aviv, Israel' } });
  plan.prodigi = ({ path, body }) => {
    if (path !== 'quotes') return null;
    const q = quote(body, 'US', 40, 20);
    q.quotes[0].shipments = body.items[0].sku.endsWith('20X28') ? [] : [{ fulfillmentLocation: {} }];
    return [200, q];
  };
  assert.deepEqual((await ok('POST', 'admin/check/prodigi/us', {})).sizes.map((z) => z.cost), Array(6).fill(undefined), 'not when Prodigi does not say where it is made');
  // One size is made in Britain, one costs more than its price, and one has no price.
  plan.prodigi = ({ path, body }) => path === 'quotes' && body.items[0].sku.endsWith('28X40') ? [200, quote(body, 'GB', 90, 40)] : path === 'quotes' && body.items[0].sku.endsWith('12X12') ? [200, quote(body, 'US', 200, 40)] : null;
  const c = await ok('POST', 'admin/check/prodigi/us', {});
  plan = {};
  assert.deepEqual(c.sizes.map((z) => z.cost), [65, 65, undefined, 260, 65, 65], 'with American sales tax');
  assert.match(c.sizes[2].note, /מחוץ לאזור/);
  await config({ markets: { us: true }, prices: { us: { '40x40': 0 } } });
  assert.deepEqual((await sale('atrium')).sizes, { il: ['30x40', '50x70', '70x100'], us: ['30x40', '50x70'] });
  await no(409, 'POST', 'checkout', abroad({ items: [{ photo: 'atrium', size: '70x100', frame: 'black', qty: 1 }], total: 540 }));
  await upload('beach', 6000, 6000);
  assert.deepEqual((await sale('beach')).sizes.us, ['50x50'], 'not at a loss, and not without a price');

  assert.equal((await ok('POST', 'admin/check/prodigi/eu', {})).sizes[0].cost, 70, 'the dearest of the countries asked about');
  assert.match(await no(409, 'PUT', 'admin/settings', { markets: { eu: true } }), /מספר מע״מ באיחוד האירופי/);
  await config({ markets: { eu: true }, business: { euVat: 'NL000000000B01' } });
  assert.match(await no(409, 'PUT', 'admin/settings', { business: { euVat: '' } }), /מספר מע״מ/, 'and it cannot be taken away while Europe is open');
  assert.deepEqual(Object.keys((await ok('GET', 'shop')).prices), ['il', 'us', 'eu']);
  assert.doesNotMatch(JSON.stringify(await ok('GET', 'shop')), /"costs"/);
});

test('an American pays in dollars, reads English, and gets a print that is made in America', async () => {
  for (const [bad, field] of [[{ state: 'XX' }, 'State'], [{ state: 'AK' }, 'State'], [{ zip: '1234' }, 'ZIP code'], [{ street: 'Main Street' }, 'Street'], [{ phone: '12' }, 'Phone']]) assert.match(await english('POST', 'checkout', abroad({ customer: { ...john, ...bad } })), new RegExp(`Please check the field "${field}`));
  assert.match(await english('POST', 'checkout', abroad({ customer: { ...john, name: 'דנה כהן' } })), /Latin letters/);
  assert.match(await english('POST', 'checkout', abroad({ total: 690 })), /price has changed/, 'the Israeli price does not pass for dollars');
  assert.match(await english('POST', 'checkout', abroad({ customer: { ...john, country: 'CA' } })), /do not deliver/);
  seen = [];
  const id = await buy(abroad());
  await until(async () => (await row(id)).status === 'sent');
  const pay = seen.find((c) => c.path === 'v2/checkout/orders').body, print = seen.find((c) => c.svc === 'prodigi' && c.path === 'orders').body;
  assert.deepEqual(pay.purchase_units[0].amount.breakdown.item_total, { currency_code: 'USD', value: '320.00' });
  assert.deepEqual(pay.purchase_units[0].shipping.address, { address_line_1: '10 Main Street', address_line_2: 'Apt 4', admin_area_2: 'New York', admin_area_1: 'NY', postal_code: '10001', country_code: 'US' });
  assert.equal(pay.application_context.locale, 'en-US');
  assert.deepEqual(print.recipient.address, { line1: '10 Main Street', line2: 'Apt 4', postalOrZipCode: '10001', countryCode: 'US', townOrCity: 'New York', stateOrCounty: 'NY' });
  assert.equal(mails('studio@example.com').length, 0, 'the Israeli studio has nothing to do with it');
  const { subject, html } = mails('john@example.com')[0].body;
  assert.match(subject, /^Your order C\d+$/);
  assert.match(html, /Atrium, 20\u200e×\u200e28 in, black frame/);
  assert.match(html, /Total: \$320, delivery included/);
  assert.match(html, /Example Prints, Business no\. 123, 1 Road, Tel Aviv, Israel/);
  assert.ok(html.includes(`/en#order-${id}`));
  assert.doesNotMatch(html, /[א-ת]/, 'no Hebrew in an English mail');
  assert.deepEqual([(await ok('GET', 'order/' + id)).currency, (await ok('GET', 'order/' + id)).items[0].en], ['USD', 'Atrium']);
  await cron();
  assert.doesNotMatch(mails('john@example.com')[1].body.html, /[א-ת]/);

  const w = await ok('POST', 'checkout', abroad());
  paypal.set(w.paypal, { currency_code: 'ILS', value: '320.00' });
  assert.equal((await api('POST', 'capture', { order: w.order })).status, 500, '320 shekels are not 320 dollars');
  assert.equal((await row(w.order)).status, 'new');
  await db.prepare('DELETE FROM orders WHERE id=?').bind(w.order).run();
});

test('Europe: euros, its own postcodes, and a receipt without Israeli VAT', async () => {
  const emma = { ...john, country: 'DE', name: 'Emma Müller', email: 'emma@example.com', street: 'Hauptstraße 5', city: 'Köln', state: '', zip: 'D-50667' };
  const order = (o) => abroad({ customer: { ...emma, ...o }, total: 299 });
  assert.match(await english('POST', 'checkout', order({ zip: '5066' })), /Postcode/);
  await config({ receipts: { on: true } });
  seen = [];
  const id = await buy(order());
  await until(async () => (await row(id)).status === 'sent');
  const print = seen.find((c) => c.svc === 'prodigi' && c.path === 'orders').body, doc = seen.find((c) => c.path === 'documents').body;
  assert.deepEqual([print.recipient.address.countryCode, print.recipient.address.stateOrCounty, print.recipient.name], ['DE', undefined, 'Emma Müller']);
  assert.deepEqual([doc.currency, doc.lang, doc.vatType, doc.payment[0].price, doc.client.country], ['EUR', 'en', 1, 299, 'DE']);
  assert.match(mails('emma@example.com')[0].body.html, /50\u200e×\u200e70 cm/, 'centimetres in Europe');
  assert.match(mails('emma@example.com')[0].body.html, /EU VAT NL000000000B01/);
  await config({ receipts: { on: false } });
  await cron();
});

test('every week the shop asks Prodigi again, and drops what no longer pays', async () => {
  const age = async (d) => { const { value } = await db.prepare("SELECT value FROM settings WHERE key='shop'").first(), s = JSON.parse(value); s.checked.us = Date.now() - d * 24 * H; await db.prepare("UPDATE settings SET value=? WHERE key='shop'").bind(JSON.stringify(s)).run(); };
  seen = [];
  await age(6); await cron();
  assert.equal(seen.filter((c) => c.path === 'quotes').length, 0);
  await config({ open: false });
  await age(8); await cron();
  assert.equal(seen.filter((c) => c.path === 'quotes').length, 0, 'a closed shop does not ask');
  await config({ open: true });
  plan.prodigi = () => [500, {}];
  await age(8); await cron();
  assert.deepEqual((await sale('atrium')).sizes.us, ['30x40', '50x70'], 'a Prodigi that is down changes nothing');
  plan.prodigi = ({ path, body }) => path === 'quotes' && body.items[0].sku.endsWith('20X28') ? [200, quote(body, 'US', 150, 200)] : null;
  seen = [];
  await age(8); await cron(); await cron();
  plan = {};
  assert.deepEqual((await sale('atrium')).sizes.us, ['30x40', '70x100'], 'one size no longer pays, another is now made there');
  assert.equal(mails('owner@example.com').length, 1);
  assert.match(mails('owner@example.com')[0].body.html, /הוסרו מהמכירה: 50x70/);
  assert.match(mails('owner@example.com')[0].body.subject, /לארצות הברית/);
  await ok('POST', 'admin/check/prodigi/us', {});
  assert.deepEqual((await sale('atrium')).sizes.us, ['30x40', '50x70', '70x100']);

  // Prices from Prodigi's test system mean nothing for real sales, and the other way round.
  await config({ mode: 'test' });
  assert.match(await no(409, 'PUT', 'admin/settings', { open: true }), /ארצות הברית: בדיקת עלויות/);
  await config({ mode: 'live' });
  assert.match(await no(409, 'PUT', 'admin/settings', { open: true }), /ארצות הברית: בדיקת עלויות/);
  for (const m of ['us', 'eu']) await ok('POST', 'admin/check/prodigi/' + m, {});
  await config({ open: true });
});

test('a customer can cancel on the site, and gets a dated answer', async () => {
  await db.prepare('DELETE FROM hits').run();
  seen = [];
  const id = await buy(), { no: number } = await ok('GET', 'order/' + id);
  await until(async () => (await row(id)).status === 'sent');
  const notice = { no: number, email: 'dana@example.com', name: 'דנה כהן' };
  await no(409, 'POST', `admin/orders/${id}/refunded`, {});
  assert.match(await english('POST', 'cancel', { ...notice, email: 'someone@example.com' }), /could not find an order/);
  assert.equal((await ok('GET', 'order/' + id)).cancel, undefined);
  assert.deepEqual(await crowd(6, 'cancel', { ...notice, no: ' ' + number.toLowerCase(), email: 'Dana@Example.com' }), Array(6).fill(200));
  await until(() => mails('owner@example.com').length > 0);
  await new Promise((done) => setTimeout(done, 200));
  const got = mails('dana@example.com').filter((m) => /הודעת הביטול/.test(m.body.subject));
  assert.equal(got.length, 1);
  assert.match(got[0].body.html, new RegExp(`הודעת ביטול של דנה כהן להזמנה ${number}, נשלחה ב-.*20\\d\\d`));
  assert.equal(mails('owner@example.com').length, 1);
  assert.match(mails('owner@example.com')[0].body.html, /כבר אצל הספק.*בעסקה CAP-/);
  assert.deepEqual([(await row(id)).status, (await ok('GET', 'order/' + id)).cancel > 0], ['sent', true], 'the supplier already has it, so a person has to stop it');
  // News from the supplier must not wipe the notice, and once the money is back the owner closes the order.
  await ok('POST', `admin/orders/${id}/shipped`, {});
  assert.ok((await ok('GET', 'order/' + id)).cancel > 0);
  await no(409, 'POST', `admin/orders/${id}/cancel`, {});
  await ok('POST', `admin/orders/${id}/refunded`, {});
  assert.equal((await ok('GET', 'order/' + id)).step, 'cancelled');

  // Nobody has started on this one yet: it stops by itself.
  plan.resend = (c) => c.body.to?.[0] === 'studio@example.com' && [500, {}];
  const two = await buy();
  await until(async () => (await row(two)).attempts === 1);
  plan = {};
  await ok('POST', 'cancel', { ...notice, no: (await ok('GET', 'order/' + two)).no });
  assert.equal((await row(two)).status, 'cancelled');
  await db.prepare('UPDATE orders SET next_try=0 WHERE id=?').bind(two).run();
  await cron();
  assert.equal((await row(two)).status, 'cancelled');

  // And this one is cancelled in the very moment that it is on its way to a studio that does not answer.
  plan.resend = async (c) => {
    if (c.body.to?.[0] !== 'studio@example.com') return null;
    const { no: n } = await db.prepare('SELECT no FROM orders ORDER BY no DESC LIMIT 1').first();
    await ok('POST', 'cancel', { ...notice, no: 'C' + (1000 + n) });
    return [500, {}];
  };
  const three = await buy();
  await until(async () => (await row(three)).attempts === 1);
  plan = {}; seen = [];
  assert.equal((await row(three)).status, 'cancelled');
  await db.prepare("UPDATE orders SET next_try=0, locked=0, status='sending' WHERE id=?").bind(three).run();
  await cron();
  assert.equal(mails('studio@example.com').length, 0, 'it does not go out on the next try');
  let last;
  for (let n = 0; n < 9; n++) last = (await api('POST', 'cancel', { ...notice, no: 'C1001', email: 'guess@example.com' })).status;
  assert.equal(last, 429, 'nobody can go through all the numbers');
});

test('the pages carry the address they are served from, whatever the domain', async () => {
  const at = new URL(base).origin;
  for (const [path, lang] of [['/', 'he'], ['/en', 'en']]) {
    const html = await (await shop.fetch(path)).text();
    assert.ok(html.includes(`<html lang="${lang}"`), path);
    for (const part of [`property="og:image" content="${at}/img/og`, `rel="canonical" href="${at}${path}"`, `hreflang="en" href="${at}/en"`, `hreflang="he" href="${at}/"`]) assert.ok(html.includes(part), `${path}: ${part}`);
    assert.doesNotMatch(html, /github\.io\/prints/);
  }
  assert.match(await (await shop.fetch('/s/atrium/en')).text(), /<html lang="en">.*Atrium.*\/en#p-atrium/s);
  assert.match(await (await shop.fetch('/s/atrium')).text(), /dir="rtl".*אטריום.*\/#p-atrium/s);
  for (const path of ['server/index.js', 'wrangler.jsonc', 'package.json', 'README.md', 'test/shop.test.js', 'package-lock.json', '.dev.vars.example', '.gitignore', '.git/HEAD', '.git/config', 'node_modules/wrangler/package.json']) assert.equal((await shop.fetch('/' + path)).status, 404, path + ' stays off the site');
});

test('password guessing is stopped', async () => {
  let last;
  for (let n = 0; n < 12; n++) last = (await api('POST', 'admin/login', { password: 'x' })).status;
  assert.equal(last, 429);
});
