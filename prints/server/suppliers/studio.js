/** A local print and framing studio. It gets every paid order by e-mail or webhook, and reports back on a private page. */
import { call, hmac, Refuse } from '../util.js';
import { secret } from '../store.js';
import { send, studioOrder } from '../mail.js';

export async function check(env, s) {
  if (s.studio.channel === 'webhook') {
    if (!/^https:\/\//.test(s.studio.webhook)) throw new Refuse('צריך כתובת webhook שמתחילה ב-https');
    return { note: 'הכתובת תקינה. הזמנת בדיקה תראה שהסטודיו מקבל את ההודעה' };
  }
  if (!s.studio.email) throw new Refuse('חסרה כתובת המייל של הסטודיו');
  if (!(await secret(env, 'resendKey')) || !s.mailFrom) throw new Refuse('צריך לחבר קודם את שליחת המיילים');
  return { note: `הזמנות יישלחו אוטומטית אל ${s.studio.email}` };
}

export async function place(env, s, o, job) {
  if (s.studio.channel === 'webhook') {
    const body = JSON.stringify(job);
    const r = await call(s.studio.webhook, {
      method: 'POST', body,
      headers: { 'content-type': 'application/json', 'idempotency-key': o.id, 'x-cordovi-signature': await hmac((await secret(env, 'webhookSecret')) || 'unset', body) },
    });
    if (!r.ok) throw new Error(`הסטודיו החזיר שגיאה ${r.status}`);
    return String(r.body.id ?? r.body.ref ?? '');
  }
  // A test order never reaches the studio: it goes to the owner.
  const to = o.mode === 'test' ? s.alertEmail : s.studio.email;
  if (!to) throw Object.assign(new Error('חסרה כתובת מייל לקבלת ההזמנה'), { permanent: true });
  await send(env, s, studioOrder(o, s, job, to));
  return '';
}
export const remind = (env, s, o, job) => send(env, s, studioOrder(o, s, job, s.studio.email, true));
