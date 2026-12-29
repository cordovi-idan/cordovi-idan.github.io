/** Issues the receipt for a paid order in Morning (Green Invoice), which e-mails it to the customer. */
import { call } from './util.js';
import { secret, orderNo } from './store.js';
import { itemLine } from './mail.js';

const AUTH = { test: 'https://api.sandbox.morning.dev/idp/v1/oauth/token', live: 'https://api.morning.co/idp/v1/oauth/token' };
const API = { test: 'https://sandbox.d.greeninvoice.co.il/api/v1', live: 'https://api.greeninvoice.co.il/api/v1' };

async function token(env, mode) {
  const [client_id, client_secret] = await Promise.all([secret(env, 'morningId:' + mode), secret(env, 'morningSecret:' + mode)]);
  const r = await call(env.MORNING_AUTH || AUTH[mode], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'client_credentials', client_id, client_secret }) });
  if (!r.ok || !r.body.accessToken) throw new Error('מורנינג דחה את פרטי החיבור');
  return r.body.accessToken;
}
export const checkReceipts = async (env, s) => { await token(env, s.mode); return { note: 'החיבור למורנינג תקין' }; };

export async function issue(env, s, o) {
  const t = await token(env, o.mode);
  const date = new Date(o.paid_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  const r = await call((env.MORNING_BASE || API[o.mode]) + '/documents', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' },
    body: JSON.stringify({
      type: s.business.vat ? 320 : 400, lang: 'he', currency: 'ILS', vatType: 0, date, description: 'הזמנה ' + orderNo(o), remarks: 'הזמנה ' + orderNo(o),
      client: { name: o.data.customer.name, emails: [o.data.customer.email], phone: o.data.customer.phone, add: false },
      income: o.data.items.map((i) => ({ description: itemLine({ ...i, qty: 1 }), quantity: i.qty, price: i.price, currency: 'ILS', vatType: 1 })),
      payment: [{ date, type: 5, price: o.total, currency: 'ILS', transactionId: o.capture }],
    }),
  });
  if (!r.ok) throw new Error('מורנינג לא הפיק את הקבלה: ' + (r.body.errorMessage || r.status));
  return r.body.id;
}
