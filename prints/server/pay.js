import { call, Refuse } from './util.js';
import { secret } from './store.js';

const base = (env, mode) => env.PAYPAL_BASE || (mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');

async function token(env, s, mode) {
  const key = await secret(env, 'paypalSecret:' + mode);
  if (!s.paypalClientId[mode] || !key) throw new Refuse('PayPal עדיין לא מחובר', 503);
  const r = await call(base(env, mode) + '/v1/oauth2/token', {
    method: 'POST',
    headers: { authorization: 'Basic ' + btoa(`${s.paypalClientId[mode]}:${key}`), 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Refuse('PayPal דחה את פרטי החיבור', 502);
  return r.body.access_token;
}
export const checkPaypal = async (env, s) => { await token(env, s, s.mode); };

const api = async (env, s, mode, method, path, body, requestId) => call(base(env, mode) + path, {
  method,
  headers: { authorization: 'Bearer ' + (await token(env, s, mode)), 'content-type': 'application/json', ...(requestId && { 'paypal-request-id': requestId }) },
  body: body && JSON.stringify(body),
});

export async function createPayment(env, s, o) {
  const ils = (n) => ({ currency_code: 'ILS', value: n.toFixed(2) });
  const c = o.customer;
  const r = await api(env, s, o.mode, 'POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: 'order', custom_id: o.id, invoice_id: o.id, description: 'Cordovi Prints',
      amount: { ...ils(o.total), breakdown: { item_total: ils(o.total) } },
      items: o.items.map((i) => ({ name: `${i.title}, ${i.size}`.slice(0, 120), quantity: String(i.qty), unit_amount: ils(i.price), category: 'PHYSICAL_GOODS' })),
      shipping: { name: { full_name: c.name }, address: { address_line_1: c.street, ...(c.unit && { address_line_2: c.unit }), admin_area_2: c.city, postal_code: c.zip, country_code: 'IL' } },
    }],
    application_context: { brand_name: 'Cordovi Prints', locale: 'he-IL', shipping_preference: 'SET_PROVIDED_ADDRESS', user_action: 'PAY_NOW' },
  }, o.id);
  if (!r.ok) { console.error('paypal create', r.status, JSON.stringify(r.body)); throw new Refuse('PayPal לא פתח את התשלום. אפשר לבדוק את הכתובת ולנסות שוב', 502); }
  return r.body.id;
}

/** What PayPal says was really paid for this order, or null. */
function paid(o, body) {
  const unit = body.purchase_units?.[0];
  const cap = unit?.payments?.captures?.find((x) => x.status === 'COMPLETED');
  if (!cap) return null;
  if (cap.amount?.currency_code !== 'ILS' || Number(cap.amount.value) !== o.total) throw new Error('הסכום ששולם לא תואם להזמנה');
  return cap.id;
}
export async function paymentOf(env, s, o) {
  const r = await api(env, s, o.mode, 'GET', '/v2/checkout/orders/' + encodeURIComponent(o.paypal));
  return r.ok ? paid(o, r.body) : null;
}
export async function capturePayment(env, s, o) {
  const r = await api(env, s, o.mode, 'POST', `/v2/checkout/orders/${encodeURIComponent(o.paypal)}/capture`, {}, 'cap-' + o.id);
  if (r.ok) return paid(o, r.body);
  const issue = r.body.details?.[0]?.issue;
  if (issue === 'ORDER_ALREADY_CAPTURED') return paymentOf(env, s, o);
  if (issue === 'INSTRUMENT_DECLINED') throw new Refuse('אמצעי התשלום נדחה. אפשר לבחור אמצעי אחר', 402, { restart: true });
  console.error('paypal capture', r.status, JSON.stringify(r.body));
  throw new Refuse('התשלום לא הושלם ולא בוצע חיוב. אפשר לנסות שוב', 402);
}
