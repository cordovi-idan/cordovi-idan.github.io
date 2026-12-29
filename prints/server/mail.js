import { call, esc, Refuse } from './util.js';
import { catalog, secret, orderNo } from './store.js';
import { money, seller, dims, unit } from '../common.js';

/** Sends one e-mail through Resend. `key` makes a repeat harmless: Resend drops a second mail with the same key. */
export async function send(env, s, { to, subject, html, key, en }) {
  const apiKey = await secret(env, 'resendKey');
  if (!apiKey || !s.mailFrom) throw new Refuse('שליחת המיילים עדיין לא מחוברת', 503);
  const r = await call((env.RESEND_BASE || 'https://api.resend.com') + '/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify({ from: `Cordovi Prints <${s.mailFrom}>`, to: [to], subject, html: shell(html, en ? 'lang="en" dir="ltr"' : 'lang="he" dir="rtl"'), ...(s.business.email && { reply_to: s.business.email }) }),
  });
  if (r.status === 409 && r.body.name === 'invalid_idempotent_request') return; // this mail already went out, in slightly different words
  if (!r.ok) throw Object.assign(new Error('שירות המיילים דחה את ההודעה: ' + (r.body.message || r.status)), { permanent: r.status < 500 && ![409, 429].includes(r.status) });
}
/** A mail that must never stop an order. */
export const trySend = (env, s, m) => send(env, s, m).catch((e) => console.error('mail', m.key, e.message));

const shell = (inner, page) => `<!doctype html><html ${page}><body style="margin:0;background:#fff;color:#111;font:16px/1.6 Arial,sans-serif"><div style="max-width:560px;margin:0 auto;padding:32px 20px" ${page}>
<div style="border:3px solid #111;display:inline-block;padding:7px 14px;font-weight:bold" dir="ltr">Cordovi Prints</div>${inner}</div></body></html>`;
const h1 = (t) => `<h1 style="font-size:24px">${t}</h1>`;
const h2 = (t) => `<h2 style="font-size:18px">${t}</h2>`;
const btn = (url, text) => `<p><a href="${esc(url)}" style="display:inline-block;background:#111;color:#fff;padding:12px 22px;text-decoration:none">${esc(text)}</a></p>`;

/** One line of an order, in the customer's language, and in inches for America. */
export function itemLine(i, { lang, market }) {
  const f = catalog.frames.find((x) => x.id === i.frame), en = lang === 'en';
  const size = `${dims(catalog.sizes.find((x) => x.id === i.size), i.shape, market)} ${unit(market, !en)}`;
  return en ? `${i.en || i.title}, ${size}, ${f.enFrame}${i.qty > 1 ? `, ${i.qty} pieces` : ''}` : `${i.title}, ${size}, מסגרת ${f.she}${i.qty > 1 ? `, ${i.qty} יחידות` : ''}`;
}
/** The words of a mail to the customer: t(Hebrew, English), and the address of the shop in their language. */
const speak = (o) => {
  const en = o.data.lang === 'en';
  return { en, to: o.data.customer.email, t: (he, eng) => (en ? eng : he), shop: `${o.data.origin}/${en ? 'en' : ''}`, list: `<ul style="padding-inline-start:18px">${o.data.items.map((i) => `<li>${esc(itemLine(i, o.data))}</li>`).join('')}</ul>` };
};

export function confirmation(o, s) {
  const { t, en, to, shop, list } = speak(o), { market, currency } = o.data, b = s.business;
  // The law wants the seller's details and the way to cancel in the customer's hands, not only on the site.
  const mind = market === 'il'
    ? t('אפשר לבטל עד 14 יום מקבלת התמונה, בלי לנמק. בביטול שלא בגלל פגם מנכים 5% מהמחיר או 100 ₪, לפי הנמוך מביניהם, וההחזרה על חשבונך.', 'You can cancel within 14 days of receiving the picture, without giving a reason. Unless it is faulty, we keep 5% of the price or ₪100, whichever is lower, and you pay for sending it back.')
    : t('אפשר לבטל עד 14 יום מקבלת התמונה, בלי לנמק. נחזיר את כל הסכום, כולל המשלוח אליך, תוך 14 יום. שליחת התמונה חזרה על חשבונך.', 'You can withdraw from the contract within 14 days of receiving the picture, without giving a reason. We refund everything, including delivery to you, within 14 days. You pay for sending the picture back.');
  return {
    to, en, key: 'confirm-' + o.id, subject: t(`ההזמנה התקבלה, ${orderNo(o)}`, `Your order ${orderNo(o)}`),
    html: `${h1(t('תודה', 'Thank you') + ', ' + esc(o.data.customer.name))}<p>${t('ההזמנה התקבלה והתשלום עבר. ההדפסה והמסגור מתחילים עכשיו.', 'We have your order and your payment. Printing and framing start now.')}</p>${list}
<p>${t('סך הכול', 'Total')}: ${money(o.total, currency, !en)}, ${t('כולל משלוח', 'delivery included')}.<br>${t(`זמן אספקה: עד ${s.days[market]} ימי עסקים.`, `Delivery: within ${s.days[market]} working days.`)}</p>${btn(`${shop}#order-${o.id}`, t('מעקב אחרי ההזמנה', 'Follow your order'))}
${h2(t('אם מתחרטים', 'If you change your mind'))}<p>${mind} ${t('אם התמונה הגיעה פגומה, או שונה ממה שהוזמן, הכול על חשבוננו.', 'If it arrives damaged, or is not what you ordered, everything is at our cost.')}</p>
<p><a href="${esc(shop)}#cancel">${t('לטופס הביטול', 'Withdraw from contract here')}</a><br><a href="${esc(o.data.origin)}/${t('terms', 'terms-en')}">${t('לתנאים המלאים', 'Full terms')}</a></p>
<p>${t('המוכר', 'The seller')}: ${esc(seller(b, !en))}</p>`,
  };
}
export function shipped(o) {
  const { t, en, to, shop, list } = speak(o);
  return {
    to, en, key: 'shipped-' + o.id, subject: t(`ההזמנה בדרך אליך, ${orderNo(o)}`, `Your order ${orderNo(o)} is on its way`),
    html: `${h1(t('ההזמנה יצאה לדרך', 'Your order is on its way'))}${list}${o.tracking ? `<p>${esc(o.carrier || t('חברת המשלוחים', 'Courier'))}, ${t('מספר מעקב', 'tracking number')} <span dir="ltr">${esc(o.tracking)}</span></p>` : ''}${btn(`${shop}#order-${o.id}`, t('מעקב אחרי ההזמנה', 'Follow your order'))}`,
  };
}
/** The dated answer that the law asks for when a customer cancels. */
export function cancelled(o) {
  const { t, en, to, list } = speak(o), { at, name } = o.data.cancel;
  const when = en ? new Date(at).toLocaleString('en-GB', { timeZone: 'UTC', dateStyle: 'long', timeStyle: 'short' }) + ' UTC' : new Date(at).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'long', timeStyle: 'short' });
  return {
    to, en, key: 'cancel-' + o.id, subject: t(`הודעת הביטול התקבלה, ${orderNo(o)}`, `We have received your cancellation of order ${orderNo(o)}`),
    html: `${h1(t('הודעת הביטול התקבלה', 'We have received your cancellation'))}<p>${t(`הודעת ביטול של ${esc(name)} להזמנה ${orderNo(o)}, נשלחה ב-${when}.`, `Withdrawal by ${esc(name)} from order ${orderNo(o)}, sent on ${when}.`)}</p>${list}
<p>${t('נכתוב לך במייל מה עושים עכשיו. ההחזר יגיע לאמצעי התשלום שבו שילמת, תוך 14 יום.', 'We will e-mail you about the next step. The refund goes to the payment method you used, within 14 days.')}</p>`,
  };
}

export const alert = (o, s, message, { key = `alert-${o.id}-${o.attempts}`, title = `הזמנה ${orderNo(o)} לא עברה לספק` } = {}) => ({
  to: s.alertEmail, key, subject: title, html: `${h1(esc(title))}<p>${esc(message)}</p>${o ? btn(o.data.origin + '/admin/', 'למסך הניהול') : ''}`,
});
export const studioOrder = (o, s, job, to, reminder) => ({
  to, key: (reminder ? 'remind-' : 'studio-') + o.id, subject: `${reminder ? 'תזכורת: ' : ''}הזמנה ${orderNo(o)} להדפסה ומסגור`,
  html: `${h1(`${reminder ? 'מה מצב ההזמנה' : 'הזמנה חדשה'} ${orderNo(o)}${o.mode === 'test' ? ' (בדיקה, לא להפיק)' : ''}`)}
${job.items.map((i) => `<div style="border:1px solid #111;padding:14px;margin:0 0 12px"><b>${esc(i.title)}</b>, ${i.quantity} יח׳<br>
מסגרת ${esc(catalog.frames.find((f) => f.id === i.frameColor).she)}: רוחב ${i.frameCm[0]} ס״מ, גובה ${i.frameCm[1]} ס״מ<br>
פספרטו לבן: ${i.matCm} ס״מ מכל צד<br>פתח בפספרטו: רוחב ${i.openingCm[0]} ס״מ, גובה ${i.openingCm[1]} ס״מ<br>
הדפס על ${esc(i.paper)}: ${i.bleedMm} מ״מ גדול מהפתח מכל צד, כדי שהקצוות יישבו מתחת לפספרטו<br>
<a href="${esc(i.file)}">הורדת קובץ ההדפסה</a></div>`).join('')}
${h2('משלוח ישירות ללקוח')}<p>${[job.shipTo.name, job.shipTo.phone, job.shipTo.street, job.shipTo.unit, `${job.shipTo.city} ${job.shipTo.zip}`, job.shipTo.note].filter(Boolean).map(esc).join('<br>')}</p>
<p>השולח על האריזה: Cordovi Prints. בלי חשבונית ובלי חומר פרסומי בתוך החבילה.</p>${btn(job.updateUrl, 'עדכון סטטוס ומספר מעקב')}`,
});
