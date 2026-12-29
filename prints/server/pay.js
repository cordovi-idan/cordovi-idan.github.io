import { call, Refuse } from './util.js';
import { secret } from './store.js';

const base = (env, mode) => env.PAYPAL_BASE || (mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');

async function token(env, s, mode) {
  const key = await secret(env, 'paypalSecret:' + mode);
  if (!s.paypalClientId[mode] || !key) throw new Refuse(['PayPal עדיין לא מחובר', 'PayPal is not connected yet'], 503);
  const r = await call(base(env, mode) + '/v1/oauth2/token', {
    method: 'POST',
    headers: { authorization: 'Basic ' + btoa(`${s.paypalClientId[mode]}:${key}`), 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Refuse(['PayPal דחה את פרטי החיבור', 'PayPal is not available right now'], 502);
  return r.body.access_token;
}
export const checkPaypal = async (env, s) => { await token(env, s, s.mode); };

const api = async (env, s, mode, method, path, body, requestId) => call(base(env, mode) + path, {
  method,
  headers: { authorization: 'Bearer ' + (await token(env, s, mode)), 'content-type': 'application/json', ...(requestId && { 'paypal-request-id': requestId }) },
  body: body && JSON.stringify(body),
});

export async function createPayment(env, s, o) {
  const { items, customer: c, currency, lang } = o.data;
  const sum = (n) => ({ currency_code: currency, value: n.toFixed(2) });
  const r = await api(env, s, o.mode, 'POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: 'order', custom_id: o.id, invoice_id: o.id, description: 'Cordovi Prints',
      amount: { ...sum(o.total), breakdown: { item_total: sum(o.total) } },
      items: items.map((i) => ({ name: `${(lang === 'en' && i.en) || i.title}, ${i.size}`.slice(0, 120), quantity: String(i.qty), unit_amount: sum(i.price), category: 'PHYSICAL_GOODS' })),
      shipping: { name: { full_name: c.name }, address: { address_line_1: c.street, ...(c.unit && { address_line_2: c.unit }), admin_area_2: c.city, ...(c.state && { admin_area_1: c.state }), postal_code: c.zip, country_code: c.country } },
    }],
    application_context: { brand_name: 'Cordovi Prints', locale: lang === 'en' ? 'en-US' : 'he-IL', shipping_preference: 'SET_PROVIDED_ADDRESS', user_action: 'PAY_NOW' },
  }, o.id);
  if (!r.ok) { console.error('paypal create', r.status, JSON.stringify(r.body)); throw new Refuse(['PayPal לא פתח את התשלום. אפשר לבדוק את הכתובת ולנסות שוב', 'PayPal could not start the payment. Please check the address and try again'], 502); }
  return r.body.id;
}

/** What PayPal says was really paid for this order, or null. */
function paid(o, body) {
  const unit = body.purchase_units?.[0];
  const cap = unit?.payments?.captures?.find((x) => x.status === 'COMPLETED');
  if (!cap) return null;
  if (cap.amount?.currency_code !== o.data.currency || Number(cap.amount.value) !== o.total) throw new Error('הסכום ששולם לא תואם להזמנה');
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
  if (issue === 'INSTRUMENT_DECLINED') throw new Refuse(['אמצעי התשלום נדחה. אפשר לבחור אמצעי אחר', 'The payment method was declined. Please choose another one'], 402, { restart: true });
  console.error('paypal capture', r.status, JSON.stringify(r.body));
  throw new Refuse(['התשלום לא הושלם ולא בוצע חיוב. אפשר לנסות שוב', 'The payment did not go through and you were not charged. Please try again'], 402);
}
