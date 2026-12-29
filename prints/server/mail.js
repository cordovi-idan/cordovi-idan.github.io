import { call, esc, Refuse } from './util.js';
import { secret, orderNo } from './store.js';
import { cm } from '../image.js';

/** Sends one e-mail through Resend. `key` makes a repeat harmless: Resend drops a second mail with the same key. */
export async function send(env, s, { to, subject, html, key }) {
  const apiKey = await secret(env, 'resendKey');
  if (!apiKey || !s.mailFrom) throw new Refuse('שליחת המיילים עדיין לא מחוברת', 503);
  const r = await call((env.RESEND_BASE || 'https://api.resend.com') + '/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify({ from: `Cordovi Prints <${s.mailFrom}>`, to: [to], subject, html: shell(html), ...(s.business.email && { reply_to: s.business.email }) }),
  });
  if (r.status === 409 && r.body.name === 'invalid_idempotent_request') return; // this mail already went out, in slightly different words
  if (!r.ok) throw Object.assign(new Error('שירות המיילים דחה את ההודעה: ' + (r.body.message || r.status)), { permanent: r.status < 500 && ![409, 429].includes(r.status) });
}
/** A mail that must never stop an order. */
export const trySend = (env, s, m) => send(env, s, m).catch((e) => console.error('mail', m.key, e.message));

const shell = (inner) => `<!doctype html><html lang="he" dir="rtl"><body style="margin:0;background:#fff;color:#111;font:16px/1.6 Arial,sans-serif"><div style="max-width:560px;margin:0 auto;padding:32px 20px" dir="rtl">
<div style="border:3px solid #111;display:inline-block;padding:7px 14px;font-weight:bold" dir="ltr">Cordovi Prints</div>${inner}</div></body></html>`;

const FRAME = { black: 'שחורה', white: 'לבנה', oak: 'מעץ טבעי' };
export const itemLine = (i) => `${i.title}, ${cm(i.size, i.shape)} ס״מ, מסגרת ${FRAME[i.frame]}${i.qty > 1 ? `, ${i.qty} יחידות` : ''}`;
const list = (o) => `<ul style="padding-right:18px">${o.data.items.map((i) => `<li>${esc(itemLine(i))}</li>`).join('')}</ul>`;
const btn = (url, text) => `<p><a href="${esc(url)}" style="display:inline-block;background:#111;color:#fff;padding:12px 22px;text-decoration:none">${esc(text)}</a></p>`;
export const orderUrl = (o) => `${o.data.origin}/#order-${o.id}`;

export const confirmation = (o, s) => ({
  to: o.data.customer.email, key: 'confirm-' + o.id, subject: `ההזמנה התקבלה, ${orderNo(o)}`,
  html: `<h1 style="font-size:24px">תודה, ${esc(o.data.customer.name)}</h1><p>ההזמנה התקבלה והתשלום עבר. ההדפסה והמסגור מתחילים עכשיו.</p>${list(o)}
<p>סך הכול: ${o.total} ₪, כולל משלוח.<br>זמן אספקה: ${esc(s.deliveryText)}.</p>${btn(orderUrl(o), 'מעקב אחרי ההזמנה')}`,
});
export const shipped = (o) => ({
  to: o.data.customer.email, key: 'shipped-' + o.id, subject: `ההזמנה בדרך אליך, ${orderNo(o)}`,
  html: `<h1 style="font-size:24px">ההזמנה יצאה לדרך</h1>${list(o)}${o.tracking ? `<p>${esc(o.carrier || 'חברת המשלוחים')}, מספר מעקב <span dir="ltr">${esc(o.tracking)}</span></p>` : ''}${btn(orderUrl(o), 'מעקב אחרי ההזמנה')}`,
});
export const alert = (o, s, message, { key = `alert-${o.id}-${o.attempts}`, title = `הזמנה ${orderNo(o)} לא עברה לספק` } = {}) => ({
  to: s.alertEmail, key, subject: title,
  html: `<h1 style="font-size:24px">${esc(title)}</h1><p>${esc(message)}</p>${btn(o.data.origin + '/admin/', 'למסך הניהול')}`,
});
export const studioOrder = (o, s, job, to, reminder) => ({
  to, key: (reminder ? 'remind-' : 'studio-') + o.id, subject: `${reminder ? 'תזכורת: ' : ''}הזמנה ${orderNo(o)} להדפסה ומסגור`,
  html: `<h1 style="font-size:24px">${reminder ? 'מה מצב ההזמנה' : 'הזמנה חדשה'} ${orderNo(o)}${o.mode === 'test' ? ' (בדיקה, לא להפיק)' : ''}</h1>
${job.items.map((i) => `<div style="border:1px solid #111;padding:14px;margin:0 0 12px"><b>${esc(i.title)}</b>, ${i.quantity} יח׳<br>
מסגרת ${esc(FRAME[i.frameColor])}: רוחב ${i.frameCm[0]} ס״מ, גובה ${i.frameCm[1]} ס״מ<br>
פספרטו לבן: ${i.matCm} ס״מ מכל צד<br>פתח בפספרטו: רוחב ${i.openingCm[0]} ס״מ, גובה ${i.openingCm[1]} ס״מ<br>
הדפס על ${esc(i.paper)}: ${i.bleedMm} מ״מ גדול מהפתח מכל צד, כדי שהקצוות יישבו מתחת לפספרטו<br>
<a href="${esc(i.file)}">הורדת קובץ ההדפסה</a></div>`).join('')}
<h2 style="font-size:18px">משלוח ישירות ללקוח</h2><p>${[job.shipTo.name, job.shipTo.phone, job.shipTo.street, job.shipTo.unit, `${job.shipTo.city} ${job.shipTo.zip}`, job.shipTo.note].filter(Boolean).map(esc).join('<br>')}</p>
<p>השולח על האריזה: Cordovi Prints. בלי חשבונית ובלי חומר פרסומי בתוך החבילה.</p>${btn(job.updateUrl, 'עדכון סטטוס ומספר מעקב')}`,
});
