/** Prodigi Print API v4: classic frame with a snow-white mount. Sizes are inches; the first number is the short side. */
import { call, fileUrl, Refuse } from '../util.js';
import { secret, catalog } from '../store.js';
import { MARKETS } from '../../common.js';

const SKU = { '30x40': '12X16', '50x70': '20X28', '70x100': '28X40', '30x30': '12X12', '40x40': '16X16', '50x50': '20X20' };
const sku = (size) => 'GLOBAL-CFPM-' + SKU[size];
const COLOR = { black: 'black', white: 'white', oak: 'natural' };
const base = (env, mode) => env.PRODIGI_BASE || (mode === 'live' ? 'https://api.prodigi.com/v4.0' : 'https://api.sandbox.prodigi.com/v4.0');

async function api(env, mode, method, path, body) {
  const key = await secret(env, 'prodigiKey:' + mode);
  if (!key) throw Object.assign(new Refuse('Prodigi עדיין לא מחובר', 503), { permanent: true });
  const r = await call(base(env, mode) + path, { method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  if (r.status === 401) throw Object.assign(new Refuse('Prodigi דחה את מפתח ה-API', 502), { permanent: true });
  if (r.status === 429 || r.status >= 500) throw Object.assign(new Refuse('Prodigi לא זמין כרגע. אפשר לנסות שוב בעוד כמה דקות', 502), { permanent: false });
  return r;
}

/** Picks a value for every option the product has, so that the frame is right and the mount is white, or refuses. */
export function choose(product, frame) {
  const out = {};
  for (const [name, values] of Object.entries(product.attributes ?? {})) {
    const find = (re) => values.find((v) => re.test(v));
    const n = name.toLowerCase();
    let v;
    if (n === 'mountcolor' || n === 'mount colour') v = find(/^snow ?white$/i) ?? find(/^white$/i);
    else if (n === 'color' || n === 'colour' || n === 'framecolour' || n === 'framecolor') v = find(new RegExp(`^${COLOR[frame]}$`, 'i'));
    else if (values.length === 1) v = values[0];
    else if (n === 'glaze') v = find(/perspex|acrylic/i);
    else if (n === 'papertype') v = find(/^ema$/i);
    if (v === undefined) throw Object.assign(new Error(`ב-Prodigi אין ל-${product.sku} אפשרות מתאימה עבור ${name}`), { permanent: true });
    out[name] = v;
  }
  return out;
}
async function product(env, mode, size) {
  const r = await api(env, mode, 'GET', '/products/' + sku(size));
  if (!r.ok) throw Object.assign(new Error(`המוצר ${sku(size)} לא נמצא ב-Prodigi`), { permanent: r.status === 404 });
  return r.body.product;
}

/** What sales tax in America comes to on average. Prodigi adds it to its own price for a seller without an American exemption certificate. */
const US_TAX = 0.08;
const sum = (x) => Number(x?.amount) || 0;

/**
 * For every size, in one market: does the product exist, does it get there, is the opening the shape we sell, where is it
 * made, and what does it cost. Abroad only sizes that are made inside the market count: anything else arrives late, and
 * with customs for the customer to pay. The cost is the highest among the countries that are asked about.
 */
export async function check(env, s, market) {
  const m = MARKETS[market], sizes = [], abroad = market !== 'il', currency = abroad ? m.currency : 'USD';
  for (const z of catalog.sizes) {
    const row = { size: z.id, sku: sku(z.id), ok: false };
    try {
      const p = await product(env, s.mode, z.id);
      const attributes = choose(p, 'black');
      for (const f of ['white', 'oak']) choose(p, f);
      const fits = (p.variants ?? []).filter((v) => Object.entries(attributes).every(([k, x]) => String(v.attributes?.[k] ?? x).toLowerCase() === x.toLowerCase()));
      if (!m.ask.every((c) => fits.some((v) => v.shipsTo?.includes(c)))) throw new Error('לא נשלח לשם');
      const area = fits[0].printAreaSizes?.default;
      const want = z.image[0] / z.image[1];
      if (area) {
        const got = Math.min(area.horizontalResolution, area.verticalResolution) / Math.max(area.horizontalResolution, area.verticalResolution);
        if (Math.abs(got - want) > 0.03) throw new Error('יחס הפתח בפספרטו שונה מיחס התמונה');
      }
      for (const country of m.ask) {
        const q = await api(env, s.mode, 'POST', '/quotes', { shippingMethod: s.prodigi.shipping, destinationCountryCode: country, currencyCode: currency, items: [{ sku: p.sku, copies: 1, attributes, assets: [{ printArea: 'default' }] }] });
        const quote = q.body.quotes?.[0], c = quote?.costSummary, made = (quote?.shipments ?? []).map((h) => h.fulfillmentLocation?.countryCode);
        if (!q.ok || !c || !sum(c.items) || c.items.currency !== currency) throw new Error('אין הצעת מחיר למשלוח לשם');
        if (abroad && !(made.length && made.every(Boolean))) throw new Error('Prodigi לא מוסר איפה זה מיוצר');
        row.made = [...new Set([...(row.made ?? []), ...made])];
        if (abroad && made.some((x) => !m.countries.includes(x))) throw new Error('מיוצר מחוץ לאזור');
        // With a VAT number of the market, the VAT on Prodigi's invoice comes back. American sales tax does not.
        const net = sum(c.items) + sum(c.shipping), cost = m.vat ? net : Math.max(net * (market === 'us' ? 1 + US_TAX : 1), net + sum(c.totalTax));
        if (!(row.cost >= cost)) Object.assign(row, { items: sum(c.items), shipping: sum(c.shipping), cost: Math.ceil(cost) });
      }
      row.ok = true;
    } catch (e) {
      if (e instanceof Refuse || e.unknown) throw e;
      row.note = e.message; delete row.cost;
    }
    sizes.push(row);
  }
  return { sizes, currency, note: sizes.every((r) => r.ok) ? 'כל המידות זמינות' : 'יש מידות שלא נמכרות כאן' };
}

export async function place(env, s, o, job) {
  const items = [];
  for (const [n, i] of job.items.entries()) {
    // Prodigi may not turn a landscape picture by itself, and then it would be cut to an upright one.
    const url = o.data.items[n].turned ? await fileUrl(env, o, n + 't') : i.file;
    items.push({ merchantReference: `${o.id}-${n}`, sku: sku(i.size), copies: i.quantity, sizing: 'fillPrintArea', attributes: choose(await product(env, o.mode, i.size), i.frameColor), assets: [{ printArea: 'default', url }] });
  }
  const c = o.data.customer;
  const r = await api(env, o.mode, 'POST', '/orders', {
    merchantReference: job.order, idempotencyKey: o.id, shippingMethod: s.prodigi.shipping,
    recipient: { name: c.name, email: c.email, phoneNumber: c.phone, address: { line1: c.street, ...(c.unit && { line2: c.unit }), postalOrZipCode: c.zip, countryCode: c.country, townOrCity: c.city, ...(c.state && { stateOrCounty: c.state }) } },
    items,
  });
  const ok = ['created', 'createdwithissues', 'alreadyexists', 'onhold', 'ok'].includes(String(r.body.outcome).toLowerCase());
  if (!r.ok || !ok || !r.body.order?.id) {
    throw Object.assign(new Error(`Prodigi לא קיבל את ההזמנה: ${JSON.stringify(r.body.failures ?? r.body.outcome ?? r.status).slice(0, 300)}`), { permanent: r.status >= 400 && r.status < 500 && r.status !== 429 });
  }
  return r.body.order.id;
}

/** { status, tracking, carrier, problem } as Prodigi reports it now. */
export async function status(env, o) {
  const r = await api(env, o.mode, 'GET', '/orders/' + encodeURIComponent(o.ref));
  if (!r.ok) return {};
  const x = r.body.order, d = x.status?.details ?? {};
  const ship = x.shipments?.find((h) => h.tracking?.number) ?? x.shipments?.[0];
  const stage = String(x.status?.stage).toLowerCase();
  if (stage === 'cancelled') return { status: 'hold', problem: 'ההזמנה בוטלה ב-Prodigi' };
  if (stage === 'complete' || String(ship?.status).toLowerCase() === 'shipped') return { status: 'shipped', tracking: ship?.tracking?.number, trackingUrl: ship?.tracking?.url, carrier: ship?.carrier?.name };
  if (x.status?.issues?.length) return { problem: x.status.issues.map((i) => i.description || i.errorCode).join('. ') };
  return /inprogress|complete/i.test(d.inProduction) ? { status: 'production' } : {};
}
