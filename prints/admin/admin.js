import { readImage, fit, stamp, PUBLIC } from '../image.js';
import { MARKETS, by, dims, kept, money } from '../common.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const app = $('#app');
const store = { get: () => { try { return sessionStorage.getItem('t'); } catch { return null; } }, set: (v) => { try { v ? sessionStorage.setItem('t', v) : sessionStorage.removeItem('t'); } catch { /* private mode */ } } };
let token = store.get(), st, tab = 'photos', report = [], uploading = false;

let hush;
const say = (m) => { $('#toast').textContent = m; clearTimeout(hush); hush = setTimeout(() => { $('#toast').textContent = ''; }, 6000); };

async function api(method, path, body) {
  let r;
  try { r = await fetch(`/api/admin/${path}`, { method, headers: { authorization: 'Bearer ' + token, ...(body && !(body instanceof Blob) && { 'content-type': 'application/json' }) }, body: body instanceof Blob ? body : body && JSON.stringify(body) }); }
  catch { throw new Error('אין חיבור לשרת'); }
  const j = await r.json().catch(() => null);
  if (r.status === 401 && path !== 'login') { token = null; store.set(null); login(); }
  if (!j) throw new Error('שרת ההזמנות עוד לא מותקן בכתובת הזאת. ההוראות בקובץ README');
  if (!r.ok) throw new Error(j.error || 'משהו השתבש');
  return j;
}
const busy = async (el, fn) => {
  if (el) el.disabled = true;
  try { return await fn(); } catch (e) { say(e.message); } finally { if (el) el.disabled = false; }
};
const reload = async () => { st = await api('GET', 'state'); draw(); };
const size = (id) => st.sizes.find((z) => z.id === id);

function login() {
  $('#menu').hidden = true;
  app.innerHTML = '<form class="login" id="login"><h1>ניהול החנות</h1><label for="pw">סיסמה</label><input id="pw" type="password" autocomplete="current-password" required><button class="btn">כניסה</button></form>';
  $('#login').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { token = (await api('POST', 'login', { password: $('#pw').value })).token; store.set(token); await reload(); }); };
  $('#pw').focus();
}

$('#menu').onclick = (e) => { const t = e.target.dataset.tab; if (t) { tab = t; draw(); } };
function draw() {
  $('#menu').hidden = false;
  for (const b of $('#menu').children) b.toggleAttribute('aria-current', b.dataset.tab === tab);
  ({ photos: photosTab, orders: ordersTab, setup: setupTab })[tab]();
}

/* ---- shop state ---- */
function stateBox() {
  const s = st.settings, all = st.ready.every((r) => r.ok);
  return `<section class="state"><div><h2>${s.open ? (s.mode === 'live' ? 'החנות פתוחה' : 'החנות פתוחה במצב בדיקה') : 'החנות סגורה'}</h2>
  <p>${s.mode === 'live' ? 'תשלומים אמיתיים והזמנות אמיתיות לספק.' : 'מצב בדיקה: אין חיוב אמיתי, והזמנות לא מגיעות לייצור.'}</p></div>
  <div class="acts"><button type="button" id="mode">${s.mode === 'live' ? 'חזרה למצב בדיקה' : 'מעבר למצב אמיתי'}</button><button class="btn" type="button" id="open"${!s.open && !all ? ' disabled' : ''}>${s.open ? 'סגירת החנות' : 'פתיחת החנות'}</button></div>
  ${all ? '' : `<ul>${st.ready.map((r) => `<li class="${r.ok ? 'ok' : ''}">${esc(r.text)}</li>`).join('')}</ul>`}</section>`;
}
function wireState() {
  $('#open').onclick = (e) => busy(e.target, async () => { await api('PUT', 'settings', { open: !st.settings.open }); await reload(); });
  $('#mode').onclick = (e) => busy(e.target, async () => { await api('PUT', 'settings', { mode: st.settings.mode === 'live' ? 'test' : 'live' }); await reload(); say('המצב הוחלף והחנות נסגרה. אחרי בדיקת החיבורים אפשר לפתוח אותה.'); });
}

/* ---- photos ---- */
function photosTab() {
  app.innerHTML = `<h1>תמונות</h1>${stateBox()}
  <div class="drop" id="drop"><b>גוררים לכאן קבצים באיכות מלאה</b><span>JPG או PNG, עד 95MB לקובץ. קובץ בשם של תמונה קיימת מחליף אותה. קובץ חדש פותח תמונה חדשה, ושם הקובץ הופך לשם התמונה.<br>הקובץ המלא נשמר בפרטיות ומגיע רק לבית הדפוס. באתר מוצג עותק קטן, ובשניהם נרשמות הזכויות שלך.</span><input type="file" id="files" accept="image/jpeg,image/png" multiple aria-label="בחירת קבצים"${uploading ? ' disabled' : ''}></div>
  ${report.length ? `<ul class="res" id="report">${report.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
  <div class="grid">${st.photos.map(card).join('')}</div>`;
  wireState();
  const d = $('#drop');
  d.ondragover = () => d.classList.add('over');
  d.ondragleave = d.ondrop = () => d.classList.remove('over');
  $('#files').onchange = (e) => many([...e.target.files]);
  for (const c of app.querySelectorAll('.card')) {
    const p = st.photos.find((x) => x.id === c.dataset.id), f = $('form', c);
    f.onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const { enTitle, enPlace, enAlt, ...he } = Object.fromEntries(new FormData(f)); await api('POST', 'photos/' + p.id, { ...he, en: { title: enTitle, place: enPlace, alt: enAlt } }); await reload(); say('נשמר'); }); };
    $('.up input', c).onchange = (e) => many([...e.target.files], p);
    $('[data-hide]', c).onclick = (e) => busy(e.target, async () => { await api('POST', 'photos/' + p.id, { hidden: !p.hidden }); await reload(); });
    $('[data-first]', c).onclick = (e) => busy(e.target, async () => { await api('POST', 'photos/' + p.id, { sort: Math.min(...st.photos.map((x) => x.sort)) - 1 }); await reload(); });
    const del = $('[data-del]', c);
    del.onclick = () => { if (del.dataset.sure) busy(del, async () => { await api('DELETE', 'photos/' + p.id); await reload(); }); else { del.dataset.sure = 1; del.textContent = 'למחוק? לחיצה נוספת מוחקת'; } };
  }
}
const src = (p) => (p.img[720].startsWith('img/') ? '../' + p.img[720] : p.img[720]);
const open = (m) => st.settings.markets[m];
const unturned = (p) => (st.settings.supplier === 'prodigi' || open('us') || open('eu') || open('uk')) && p.shape === 'landscape' && p.file && !p.file.turned;
const field = (name, v, label, more = '') => `<input name="${name}" value="${esc(v)}" aria-label="${label}" placeholder="${label}" maxlength="${/alt/i.test(name) ? 200 : 80}"${more}>`;
const card = (p) => `<article class="card${Object.keys(MARKETS).some((m) => open(m) && p.sold[m].length) ? '' : ' off'}" data-id="${esc(p.id)}"><img src="${esc(src(p))}" alt="${esc(p.alt)}" loading="lazy"><form>
  ${field('title', p.title, 'שם', ' required')}${field('place', p.place, 'מקום, לא חובה')}${field('alt', p.alt, 'תיאור התמונה, לנגישות')}
  <details><summary>באנגלית: <span dir="auto">${esc(p.en?.title || 'חסר')}</span></summary>${field('enTitle', p.en?.title, 'שם באנגלית', ' dir="ltr"')}${field('enPlace', p.en?.place, 'מקום באנגלית', ' dir="ltr"')}${field('enAlt', p.en?.alt, 'תיאור באנגלית', ' dir="ltr"')}</details>
  ${p.file ? `<div class="chips">${Object.entries(p.file.dpi).map(([id, d]) => `<span class="${p.sizes.includes(id) ? '' : 'no'}" title="${d} DPI">${dims(size(id), p.shape)}</span>`).join('')}</div><small>${by(p.file.w, p.file.h)} פיקסלים${!p.sizes.length ? '. הקובץ קטן מדי להדפסה' : unturned(p) ? '. ל-Prodigi צריך להעלות את הקובץ שוב, ממחשב' : ''}</small>` : ''}
  <div class="acts"><label class="up${p.sizes.length ? '' : ' need'}">${p.file ? 'החלפת קובץ' : 'העלאת קובץ להדפסה'}<input type="file" accept="image/jpeg,image/png"></label><button>שמירה</button><button type="button" data-hide>${p.hidden ? 'הצגה בחנות' : 'הסתרה'}</button><button type="button" data-first>לראש הרשימה</button><button type="button" data-del>מחיקה</button></div></form></article>`;

const TOO_BIG = 'הדפדפן לא הצליח לעבד קובץ כזה גדול. כדאי לנסות ממחשב';
const shrink = (bmp, x, y, w, h, long, q = 0.86, turn) => {
  const k = Math.min(1, long / Math.max(w, h)), c = document.createElement('canvas'), cw = Math.round(w * k), ch = Math.round(h * k);
  [c.width, c.height] = turn ? [ch, cw] : [cw, ch];
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  if (turn) { g.translate(ch, 0); g.rotate(Math.PI / 2); }
  g.drawImage(bmp, x, y, w, h, 0, 0, cw, ch);
  // Phones have a limit on the size of a canvas, and past it they hand back an empty picture instead of an error.
  if (g.getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] !== 255) return Promise.reject(new Error(TOO_BIG));
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok({ blob: b, g, c }) : no(new Error(TOO_BIG))), 'image/jpeg', q));
};
function send(path, blob, onProgress) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', `/api/admin/${path}`);
    x.setRequestHeader('authorization', 'Bearer ' + token);
    x.upload.onprogress = (e) => onProgress(Math.round((e.loaded / e.total) * 100));
    x.onload = () => { let j = {}; try { j = JSON.parse(x.response); } catch { /* not ours */ } x.status < 300 ? ok(j) : no(new Error(j.error || 'ההעלאה נכשלה')); };
    x.onerror = () => no(new Error('ההעלאה נקטעה'));
    x.send(blob);
  });
}
/** One file: straighten and crop to a print shape only if needed, make the two shop pictures, and upload it all. */
async function upload(file, target, label) {
  if (file.size > 95e6) throw new Error('הקובץ גדול מ-95MB');
  const info = readImage(new Uint8Array(await file.slice(0, 524288).arrayBuffer()));
  if (!info) throw new Error('צריך קובץ JPG או PNG');
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const f = fit(bmp.width, bmp.height), x = Math.floor((bmp.width - f.w) / 2), y = Math.floor((bmp.height - f.h) / 2);
  const straight = info.turned || f.cropped > 1 ? (await shrink(bmp, x, y, f.w, f.h, Infinity, 0.98)).blob : file;
  const signed = async (b) => new Blob(stamp(new Uint8Array(await b.arrayBuffer()), st.rights), { type: b.type });
  const print = await signed(straight);
  // Prodigi has upright products only, so a landscape photo also gets a copy that lies on its side. A phone may be too small for that, and a studio does not need it.
  const turned = f.shape === 'landscape' && await shrink(bmp, x, y, f.w, f.h, Infinity, 0.98, true).then((t) => signed(t.blob), () => null);
  const [small, large] = [await shrink(bmp, x, y, f.w, f.h, 720), await shrink(bmp, x, y, f.w, f.h, PUBLIC)];
  const px = small.g.getImageData(0, 0, small.c.width, small.c.height).data;
  let sat = 0, n = 0;
  for (let i = 0; i < px.length; i += 400, n++) sat += Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]);
  const tone = sat / n < 6 ? 'bw' : 'color';
  bmp.close();
  const name = file.name.replace(/\.[^.]+$/, ''), camera = /^[a-z]{0,4}[ _-]?\d{3,}/i.test(name);
  const id = target?.id ?? (await api('POST', 'photos', { title: camera ? 'ללא כותרת' : name.replace(/[_-]+/g, ' '), source: name, tone })).id;
  if (target) await api('POST', 'photos/' + id, { tone });
  const r = await send(`photos/${id}/file`, print, (p) => say(`${label}${p}%`));
  if (turned) await send(`photos/${id}/turned?v=${r.v}`, turned, (p) => say(`${label}עותק מסובב, ${p}%`));
  await send(`photos/${id}/720?v=${r.v}`, small.blob, () => {});
  await send(`photos/${id}/1000?v=${r.v}`, large.blob, () => {});
  return { small: !r.sizes.length, cropped: f.cropped > 1 ? f.cropped : 0 };
}
async function many(files, target) {
  if (uploading || !files.length) return;
  uploading = true; report = [];
  $('#files').disabled = true;
  let done = 0;
  for (const [n, file] of files.entries()) {
    const name = file.name.replace(/\.[^.]+$/, '').toLowerCase(), note = (m) => report.push(`\u2068${file.name}\u2069: ${m}`);
    const to = target ?? st.photos.find((p) => p.source?.toLowerCase() === name);
    try {
      const r = await upload(file, to, files.length > 1 ? `קובץ ${n + 1} מתוך ${files.length}: ` : 'מעלים: ');
      done++;
      if (r.small) note('קטן מדי להדפסה, ולכן לא מוצג בחנות'); else if (r.cropped) note(`נחתך ב-${r.cropped}% כדי להתאים למידות`);
    } catch (e) { note(e.message); }
  }
  uploading = false;
  if (done) report.unshift(files.length > 1 ? `${done} מתוך ${files.length} קבצים עלו` : 'הקובץ עלה');
  say('');
  await busy(null, async () => { st = await api('GET', 'state'); if (tab === 'photos') draw(); }); // another tab may hold unsaved text
}
addEventListener('beforeunload', (e) => { if (uploading) e.preventDefault(); });

/* ---- orders ---- */
const STATUS = { paid: 'ממתינה לשליחה לספק', sending: 'נשלחת לספק', sent: 'אצל הספק', production: 'בהדפסה ומסגור', shipped: 'נשלחה ללקוח', hold: 'דורשת טיפול', cancelled: 'בוטלה' };
const names = new Intl.DisplayNames(['he'], { type: 'region' }), day = (at) => new Date(at).toLocaleDateString('he-IL');
function ordersTab() {
  app.innerHTML = `<h1>הזמנות</h1>${stateBox()}${st.orders.length ? `<div class="scroll"><table class="orders"><thead><tr><th>הזמנה</th><th>מה הוזמן</th><th>לקוח</th><th>סכום</th><th>מצב</th></tr></thead><tbody>${st.orders.map((o) => `<tr><td><b dir="ltr">${esc(o.no)}</b><small>${new Date(o.created).toLocaleDateString('he-IL')}${o.mode === 'test' ? ', בדיקה' : ''}</small></td>
  <td>${o.items.map((i) => `${esc(i.title)}, ${dims(size(i.size), i.shape)}, ${esc(st.frames.find((f) => f.id === i.frame)?.name)}${i.qty > 1 ? ` ×${i.qty}` : ''}`).join('<br>')}</td>
  <td>${esc(o.customer.name)}<small><bdi>${esc(o.customer.street)}, ${esc(o.customer.city)}</bdi>${o.market === 'il' ? '' : `, ${esc(names.of(o.customer.country))}`}<br><bdi dir="ltr">${esc(o.customer.phone)}</bdi></small></td><td>${money(o.total, o.currency, true)}</td>
  <td>${STATUS[o.status]}${o.error ? `<small>${esc(o.error)}</small>` : ''}${o.tracking ? `<small>${esc(o.carrier || 'מספר מעקב')}: <bdi dir="ltr">${esc(o.tracking)}</bdi></small>` : ''}${o.receipt === 'failed' ? '<small>הקבלה לא הופקה</small>' : ''}${o.cancel ? `<small class="refund">${o.cancel.refunded ? 'הלקוח ביטל, וההחזר בוצע' : `הלקוח ביטל ב-${day(o.cancel.at)}. החזר עד ${day(o.cancel.at + 14 * 86400000)}, ב-PayPal, עסקה <bdi dir="ltr">${esc(o.capture)}</bdi>`}</small>` : ''}
  <span class="acts">${['hold', 'paid'].includes(o.status) && !o.ref ? `<button type="button" data-do="retry" data-id="${esc(o.id)}">שליחה חוזרת לספק</button>` : ''}${['sent', 'production', 'hold'].includes(o.status) ? `<button type="button" data-do="shipped" data-id="${esc(o.id)}">סימון כנשלחה</button>` : ''}${['hold', 'paid'].includes(o.status) ? `<button type="button" data-do="cancel" data-id="${esc(o.id)}">ביטול</button>` : ''}${o.cancel && !o.cancel.refunded ? `<button type="button" data-do="refunded" data-id="${esc(o.id)}">ההחזר בוצע</button>` : ''}</span></td></tr>`).join('')}</tbody></table></div><p style="margin-top:18px">ביטול כאן עוצר את ההזמנה בלבד. החזר כספי עושים בחשבון PayPal.</p>` : '<p>עוד אין הזמנות. כשתגיע הזמנה היא תעבור לספק לבד ותופיע כאן.</p>'}`;
  wireState();
  for (const b of app.querySelectorAll('[data-do]')) b.onclick = () => {
    if (b.dataset.do !== 'retry' && !b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'לחיצה נוספת לאישור'; return; }
    busy(b, async () => { await api('POST', `orders/${b.dataset.id}/${b.dataset.do}`, {}); await reload(); });
  };
}

/* ---- setup ---- */
const letter = () => `היי,

אני צלם, ואני פותח חנות אונליין להדפסים ממוסגרים של הצילומים שלי - Cordovi Prints.
אני מחפש סטודיו קבוע שידפיס, ימסגר וישלח ישירות ללקוחות שלי, בשם שלי.

המפרט:
- הדפס על נייר אמנות מט
- פספרטו לבן ללא חומצה, 5 ס״מ מכל צד
- מסגרת בחזית 2 ס״מ - שחור, לבן או עץ טבעי
- חזית אקרילית, גב סגור ומתלה
- מידות המסגרת - ${st.sizes.map((z) => dims(z)).join(', ')}

איך זה עובד:
כל הזמנה מגיעה אליכם במייל אוטומטי, עם קובץ להדפסה, מפרט וכתובת של הלקוח.
כשהחבילה יוצאת, מעדכנים מספר מעקב בקישור שבמייל.

אשמח לקבל:
- מחיר לכל מידה, כולל אריזה ומשלוח עד הבית
- זמן ייצור ומשלוח
- מה קורה אם חבילה מגיעה פגומה
- מחיר לדוגמה אחת, ${dims(size('50x70'))} במסגרת שחורה

חשוב לי שהחבילה תצא בלי חשבונית ובלי מיתוג שלכם, ושהחיוב שלי יהיה פעם בחודש.

תודה ויום טוב,
עידן`;

const val = (id, label, v, o = {}) => `<label for="${id}">${label}<input id="${id}" name="${id}" value="${esc(v)}" type="${o.type || 'text'}"${o.ltr ? ' dir="ltr"' : ''} placeholder="${esc(o.ph || '')}" autocomplete="off"></label>`;
const sec = (key, label) => `<label for="${key.replace(':', '-')}">${label}<input id="${key.replace(':', '-')}" data-secret="${key}" type="password" dir="ltr" autocomplete="off" placeholder="${st.secrets[key] ? '•••••••• שמור' : ''}"></label>`;
const section = (id, title, text, form, check) => `<section class="sec" id="s-${id}"><div><h2>${title}</h2>${text}</div><form data-sec="${id}">${form}<div class="acts"><button class="btn">שמירה</button>${check ? `<button type="button" data-check="${check}">${check === 'mail' ? 'שליחת מייל בדיקה' : MARKETS[id] ? 'בדיקת עלויות מול Prodigi' : 'בדיקת החיבור'}</button>` : ''}</div><div class="res" hidden></div></form></section>`;

/* One section for every market: open or closed, prices, what the supplier takes and what is left. */
const ABOUT = {
  il: (s) => `<p>המחיר ללקוח סופי וכולל משלוח. ממלאים כמה הספק גובה, כולל אריזה ומשלוח, ורואים מה נשאר אחרי עמלת PayPal${s.business.vat ? ' ומע״מ' : ''}.</p>`,
  us: () => '<p>בארצות הברית הלקוח לא משלם מכס. Prodigi מוסיפה לחשבון שלך מס מכירה לפי המדינה של הלקוח, אם אין לך אישור פטור אמריקאי. העלות כאן כוללת 8% בשביל זה.</p>',
  eu: () => '<p>המחיר ללקוח כולל מע״מ, בממוצע 21%. צריך מספר מע״מ באיחוד עוד לפני המכירה הראשונה, ורישום אריזות במדינות שדורשות אותו. בלי מספר אפשר לנסות הכול במצב בדיקה.</p>',
  uk: () => '<p>המחיר ללקוח כולל מע״מ של 20%. צריך מספר מע״מ בריטי עוד לפני המכירה הראשונה. בלי מספר אפשר לנסות הכול במצב בדיקה.</p>',
};
function market(m) {
  const s = st.settings, il = m === 'il', { to, currency } = MARKETS[m], cell = (k, z, label, v) => `<input id="${k}-${m}-${z.id}" type="number" min="0" dir="ltr" value="${v}" aria-label="${label}, ${dims(z)}">`;
  const table = `<table class="money"><thead><tr><th>מסגרת</th><th>מחיר ללקוח, ${money(0, currency, true).slice(-1)}</th><th>עלות אצל ${il ? 'הספק' : 'Prodigi'}</th><th>נשאר לך</th></tr></thead><tbody>${st.sizes.map((z) => `<tr><td>${dims(z)}</td><td>${cell('p', z, 'מחיר ללקוח', s.prices[m][z.id])}</td><td>${il ? cell('c', z, 'עלות אצל הספק', s.costs.il[z.id] || '') : `<output class="cost">${s.costs[m][z.id] ? money(s.costs[m][z.id], currency, true) : ''}</output>`}</td><td><output id="k-${m}-${z.id}"></output></td></tr>`).join('')}</tbody></table>`;
  return section(m, `מכירה ${to}`, `${ABOUT[m](s)}<p style="margin-top:10px">${il ? '' : 'מה שנשאר לך מחושב אחרי Prodigi, עמלת PayPal, המרה לשקלים ומע״מ מקומי, אם יש. '}לפני מס הכנסה. מחיר 0 פירושו שהמידה לא נמכרת.</p>${il ? '' : `<p style="margin-top:10px">${s.checked[m] ? `העלויות נבדקו ב-${day(s.checked[m])}. כשהחנות פתוחה הן נבדקות שוב לבד כל שבוע, ומידה שכבר לא משאירה רווח יורדת מהמכירה.` : 'העלויות עוד לא נבדקו.'}</p>`}`,
    `<label class="pickone"><input type="checkbox" id="on-${m}"${s.markets[m] ? ' checked' : ''}><span>למכור ${to}</span></label>${table}${val('days-' + m, 'זמן אספקה, בימי עסקים', s.days[m], { type: 'number', ltr: 1 })}${m === 'eu' ? val('vat-eu', 'מספר מע״מ באיחוד האירופי', s.business.euVat, { ltr: 1 }) + val('person-eu', 'גורם אחראי באיחוד, לפי תקנות בטיחות המוצרים', s.business.euPerson, { ltr: 1 }) : m === 'uk' ? val('vat-uk', 'מספר מע״מ בבריטניה', s.business.ukVat, { ltr: 1 }) : ''}`, il ? '' : 'prodigi/' + m);
}

function setupTab() {
  const s = st.settings, m = s.mode, test = m === 'test';
  app.innerHTML = `<h1>חיבורים והגדרות</h1>${stateBox()}
  ${section('supplier', 'ספק להזמנות בישראל', '<p>הספק מקבל כל הזמנה ששולמה, לבד. לפני שפותחים כדאי להזמין דוגמה אחת הביתה.</p>', `
    <label class="pickone"><input type="radio" name="supplier" value="studio"${s.supplier === 'studio' ? ' checked' : ''}><span><b>סטודיו בישראל</b><small>מקבל מייל אוטומטי עם קובץ, מפרט וכתובת. בלי מכס ובלי הפתעות ללקוח. צריך לסכם איתו מחיר פעם אחת.</small></span></label>
    <label class="pickone"><input type="radio" name="supplier" value="prodigi"${s.supplier === 'prodigi' ? ' checked' : ''}><span><b>Prodigi</b><small>חיבור API מלא, בלי הסכם ובלי שיחות. מייצר בחו״ל, ולכן לקוח בישראל עשוי לשלם מע״מ ועמלת שחרור. האתר מודיע על כך לפני התשלום.</small></span></label>
    <div data-for="studio" class="row">${val('studioName', 'שם הסטודיו', s.studio.name)}${val('studioEmail', 'מייל להזמנות', s.studio.email, { ltr: 1, type: 'email' })}</div>
    <details data-for="studio"><summary>לסטודיו יש מערכת משלו? חיבור webhook</summary><label class="pickone"><input type="checkbox" id="useHook"${s.studio.channel === 'webhook' ? ' checked' : ''}><span>לשלוח הזמנות לכתובת במקום במייל<small>מתאים ל-Make, ל-Zapier או ל-API של הספק. ההזמנה נשלחת כ-JSON חתום.</small></span></label>${val('studioHook', 'כתובת', s.studio.webhook, { ltr: 1, ph: 'https://' })}${sec('webhookSecret', 'סוד לחתימה')}</details>
    <details data-for="studio"><summary>נוסח פנייה מוכן לסטודיו</summary><textarea id="letter" readonly aria-label="נוסח פנייה">${esc(letter())}</textarea><button type="button" class="btn alt" id="copyLetter" style="margin:10px 0 18px">העתקה</button></details>`, 'supplier')}
  ${section('prodigi', 'Prodigi, להזמנות מחו״ל', '<p>מדפיסה, ממסגרת ושולחת באזור של הלקוח, ולכן הוא לא משלם מכס. נרשמים ב-dashboard.prodigi.com ומעתיקים משם את המפתח.</p><p style="margin-top:10px">לפני שפותחים כדאי להזמין דוגמה אחת לגובה ואחת לרוחב, כדי לראות את האיכות ושהמתלה במקום הנכון.</p>', sec('prodigiKey:' + m, `מפתח API ${test ? 'של ה-Sandbox' : 'אמיתי'}`))}
  ${section('paypal', 'קבלת תשלומים', `<p>PayPal מקבל כרטיסי אשראי וחשבונות PayPal, בשקלים, בדולרים, באירו ובלירות.</p><ol><li>פותחים חשבון עסקי ב-paypal.com</li><li>נכנסים ל-developer.paypal.com, לעמוד <bdi>Apps &amp; Credentials</bdi></li><li>בוחרים ${test ? 'Sandbox' : 'Live'}, יוצרים App ומעתיקים את שני הערכים</li></ol>`, val('paypalClientId', 'Client ID ' + (test ? '(Sandbox)' : '(Live)'), s.paypalClientId[m], { ltr: 1 }) + sec('paypalSecret:' + m, 'Secret ' + (test ? '(Sandbox)' : '(Live)')), 'paypal')}
  ${section('mail', 'מיילים', '<p>אישור הזמנה ללקוח, הזמנה לסטודיו, מספר מעקב, והתראה אליך אם משהו נתקע.</p><ol><li>נרשמים ל-resend.com</li><li>מאמתים שם דומיין שבבעלותך</li><li>יוצרים API Key</li></ol>', sec('resendKey', 'API Key של Resend') + `<div class="row">${val('mailFrom', 'כתובת השולח', s.mailFrom, { ltr: 1, type: 'email', ph: 'orders@your-domain' })}${val('alertEmail', 'המייל שלך, להתראות', s.alertEmail, { ltr: 1, type: 'email' })}</div>`, 'mail')}
  ${section('business', 'פרטי העסק', '<p>מופיעים בתחתית האתר ובתנאי הרכישה, כמו שהחוק דורש ממכירה מרחוק.</p>', `${val('bName', 'שם העסק', s.business.name)}<div class="row">${val('bNumber', 'מספר עוסק', s.business.number, { ltr: 1 })}<label for="bVat">סוג העסק<select id="bVat"><option value="">עוסק פטור</option><option value="1"${s.business.vat ? ' selected' : ''}>עוסק מורשה או חברה</option></select></label></div>${val('bAddress', 'כתובת', s.business.address)}<div class="row">${val('bNameEn', 'שם העסק באנגלית', s.business.nameEn, { ltr: 1 })}${val('bAddressEn', 'כתובת באנגלית', s.business.addressEn, { ltr: 1, ph: 'Street 1, City, Israel' })}</div><div class="row">${val('bPhone', 'טלפון', s.business.phone, { ltr: 1 })}${val('bEmail', 'מייל', s.business.email, { ltr: 1, type: 'email' })}</div>`)}
  ${Object.keys(MARKETS).map(market).join('')}
  ${section('receipts', 'קבלות אוטומטיות', '<p>לא חובה לפתיחה. מורנינג (חשבונית ירוקה) מפיקה קבלה לכל הזמנה ושולחת ללקוח.</p>', `<label class="pickone"><input type="checkbox" id="rOn"${s.receipts.on ? ' checked' : ''}><span>להפיק ${s.business.vat ? 'חשבונית מס קבלה' : 'קבלה'} לכל הזמנה<small>סוג המסמך נקבע לפי סוג העסק, בפרטי העסק.</small></span></label><div class="row">${sec('morningId:' + m, 'מזהה API')}${sec('morningSecret:' + m, 'סוד API')}</div>`, 'receipts')}`;
  wireState();
  const supplier = () => $('[name=supplier]:checked').value;
  const show = () => { for (const e of app.querySelectorAll('[data-for]')) e.hidden = e.dataset.for !== supplier(); };
  for (const r of app.querySelectorAll('[name=supplier]')) r.onchange = show;
  show();
  $('#copyLetter').onclick = async (e) => { try { await navigator.clipboard.writeText(letter()); e.target.textContent = 'הועתק'; } catch { $('#letter').select(); } };

  const v = (id) => $('#' + CSS.escape(id)).value.trim();
  const column = (k) => Object.fromEntries(st.sizes.map((z) => [z.id, Number(v(`${k}-${z.id}`))]));
  const patch = {
    supplier: () => ({ supplier: supplier(), studio: { name: v('studioName'), email: v('studioEmail'), webhook: v('studioHook'), channel: $('#useHook').checked ? 'webhook' : 'email' } }),
    prodigi: () => ({}),
    paypal: () => ({ paypalClientId: { [m]: v('paypalClientId') } }),
    mail: () => ({ mailFrom: v('mailFrom'), alertEmail: v('alertEmail') }),
    business: () => ({ business: { name: v('bName'), nameEn: v('bNameEn'), number: v('bNumber'), vat: !!v('bVat'), address: v('bAddress'), addressEn: v('bAddressEn'), phone: v('bPhone'), email: v('bEmail') } }),
    receipts: () => ({ receipts: { on: $('#rOn').checked } }),
  };
  for (const x in MARKETS) {
    patch[x] = () => ({ markets: { [x]: $('#on-' + x).checked }, prices: { [x]: column('p-' + x) }, days: { [x]: Number(v('days-' + x)) }, ...(x === 'il' && { costs: { il: column('c-il') } }), ...(x === 'eu' && { business: { euVat: v('vat-eu'), euPerson: v('person-eu') } }), ...(x === 'uk' && { business: { ukVat: v('vat-uk') } }) });
    const left = () => {
      const p = column('p-' + x), c = x === 'il' ? column('c-il') : s.costs[x];
      for (const z of st.sizes) {
        const n = kept(p[z.id], c[z.id], x, s.business.vat);
        $(`#k-${x}-${CSS.escape(z.id)}`).textContent = !p[z.id] ? 'לא נמכר' : !c[z.id] ? (x === 'il' ? 'חסרה עלות' : s.checked[x] ? 'לא נמכר' : 'לא נבדק') : n <= 0 ? `הפסד ${money(-n, MARKETS[x].currency, true)}` : money(n, MARKETS[x].currency, true);
      }
    };
    $(`#s-${x}`).oninput = left;
    left();
  }
  for (const f of app.querySelectorAll('[data-sec]')) {
    const id = f.dataset.sec, save = async (all = true) => {
      const { markets, ...rest } = patch[id]();
      st.settings = await api('PUT', 'settings', all && markets ? { ...rest, markets } : rest);
      for (const i of f.querySelectorAll('[data-secret]')) if (i.value) { await api('PUT', 'secret', { key: i.dataset.secret, value: i.value }); st.secrets[i.dataset.secret] = true; i.value = ''; i.placeholder = '•••••••• שמור'; }
    };
    f.onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await save(); await reload(); say('נשמר'); }); };
    const c = $('[data-check]', f);
    if (c) c.onclick = () => busy(c, async () => {
      let out = $('.res', f);
      out.hidden = false; out.textContent = 'בודקים';
      try {
        await save(false); // a market can open only after its costs are known
        const abroad = MARKETS[id], wanted = abroad && $('#on-' + id).checked;
        const r = await api('POST', 'check/' + (id !== 'supplier' ? c.dataset.check : supplier() === 'studio' ? 'studio' : 'prodigi/il'));
        let more = '';
        if (abroad) {
          if (wanted) await api('PUT', 'settings', { markets: { [id]: true } }).catch((e) => { more = `<p>${esc(e.message)}</p>`; });
          await reload();
          out = $(`#s-${id} .res`); out.hidden = false;
        }
        out.innerHTML = `<b>${esc(r.note)}</b>${r.sizes ? costs(r) : ''}${more}`;
        if (!abroad && r.sizes?.some((x) => x.ok)) {
          out.insertAdjacentHTML('beforeend', '<label for="rate" style="margin-top:12px">שער הדולר. ימלא את העלויות בטבלה "מכירה לישראל", ושם שומרים<input id="rate" type="number" step="0.01" min="0" dir="ltr"></label>');
          rate(r.sizes);
        }
      } catch (e) { out.textContent = e.message; }
    });
  }
}
/** Prodigi's answer for every size: its price and where it is made, or why the size is not sold there. */
const costs = ({ sizes, currency }) => `<ul>${sizes.map((r) => `<li>${dims(size(r.size))}: ${r.ok ? `${price(r.items, currency)} ועוד ${price(r.shipping, currency)} משלוח${r.made?.filter(Boolean).length ? `, מיוצר ב${r.made.map((x) => esc(names.of(x))).join(' וב')}` : ''}` : esc(r.note)}</li>`).join('')}</ul>`;
/** Prodigi has no price in shekels, so for Israel the owner types the rate of the dollar, and the costs in the table fill up. */
const rate = (rows) => {
  $('#rate').oninput = (e) => {
    if (!(e.target.value > 0)) return;
    for (const r of rows.filter((x) => x.ok)) $('#c-il-' + r.size).value = Math.ceil((r.items + r.shipping) * e.target.value);
    $('#s-il').dispatchEvent(new Event('input'));
  };
};
const price = (n, currency) => `<bdi dir="ltr">${money(Number(n.toFixed(2)), currency)}</bdi>`;

token ? busy(null, reload).then(() => { if (!st && token) login(); }) : login();
