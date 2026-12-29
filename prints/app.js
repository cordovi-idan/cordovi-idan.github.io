/* The shop. It asks the order server for photos, prices and state. Without a server it shows the bundled catalogue as a preview. */
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ils = (n) => `${n.toLocaleString('en-US')} ₪`;
/* Width by height. The invisible marks keep the order inside Hebrew text. */
const by = (a) => a.join('\u200e×\u200e');
const API = (window.SHOP_API || '').replace(/\/$/, '');

let shop;
const preview = () => shop.mode === 'preview';

async function load() {
  try {
    const r = await fetch(API + '/api/shop');
    if (r.ok) return await r.json();
  } catch { /* no server here */ }
  const c = await (await fetch('catalog.json')).json();
  return {
    ...c, mode: 'preview', open: false, business: {},
    photos: c.photos.map((p) => ({ ...p, img: { 720: `img/${p.id}-720.webp`, 1000: `img/${p.id}-1000.webp` }, sizes: c.sizes.filter((s) => s.square === (p.shape === 'square')).map((s) => s.id) })),
  };
}

const photo = (id) => shop.photos.find((p) => p.id === id);
const size = (id) => shop.sizes.find((s) => s.id === id);
const turn = (p, a) => (p.shape === 'landscape' ? [a[1], a[0]] : a);

/* The moulding is 2 cm wide and covers half a centimetre of the mat. */
const outer = (p, s) => turn(p, s.frame).map((n) => n + 3);
function piece(p, s, frame, { big, name } = {}) {
  const [w, h] = outer(p, s), [iw, ih] = turn(p, s.image);
  return `<span class="piece f-${frame}" style="--o:${w};--oh:${h};--b:${(200 / w).toFixed(3)};--m:${((shop.mat - 0.5) / w * 100).toFixed(3)}${name ? ';view-transition-name:piece' : ''}"><span class="mould"><span class="mat"><img src="${esc(p.img[big ? 1000 : 720])}" width="${iw * 20}" height="${ih * 20}" alt="${esc(p.alt)}"${big ? '' : ' loading="lazy"'}></span></span></span>`;
}
const from = (p) => Math.min(...p.sizes.map((id) => size(id).price));

/* ---- home ---- */
function home() {
  // Two tall pictures with two smaller ones between them. These four if they are for sale, otherwise whatever is.
  const line = [...new Set([...['atrium', 'last-light', 'wing', 'hatira'].map(photo).filter(Boolean), ...shop.photos])];
  const tall = line.filter((p) => p.shape === 'portrait'), rest = line.filter((p) => p.shape !== 'portrait');
  const hang = (p, big, f = 'black') => p && { p, f, s: size(p.shape === 'square' ? '50x50' : big && p.shape === 'portrait' ? '70x100' : '50x70') };
  const hung = [hang(tall.shift() ?? rest.shift(), true), hang(rest.shift() ?? tall.shift()), hang(rest.shift() ?? tall.shift(), false, 'white'), hang(tall.shift() ?? rest.shift(), true)].filter(Boolean);
  const a = ({ p, s, f }) => `<a href="#p-${esc(p.id)}" style="--o:${outer(p, s)[0]}">${piece(p, s, f, { big: true })}</a>`;
  const [one, two, three, four] = hung.map(a);
  $('#hang').innerHTML = (one ?? '') + (two ? `<div class="pair">${two}${three ?? ''}</div>` : '') + (four ?? '');

  const filters = { all: ['הכול', () => true], bw: ['שחור לבן', (p) => p.tone === 'bw'], color: ['צבע', (p) => p.tone === 'color'], portrait: ['לגובה', (p) => p.shape === 'portrait'], landscape: ['לרוחב', (p) => p.shape === 'landscape'], square: ['ריבוע', (p) => p.shape === 'square'] };
  $('#filter').insertAdjacentHTML('beforeend', Object.entries(filters).filter(([, [, f]]) => shop.photos.some(f)).map(([k, [t]]) => `<label><input type="radio" name="f" value="${k}"${k === 'all' ? ' checked' : ''}>${t}</label>`).join(''));
  const draw = () => {
    const f = filters[$('#filter :checked').value][1];
    $('#wall').innerHTML = shop.photos.filter(f).map((p) => {
      const s = size(p.sizes[Math.min(1, p.sizes.length - 1)]), [w, h] = outer(p, s);
      return `<a class="work" href="#p-${esc(p.id)}" style="--r:${(w / h).toFixed(4)}">${piece(p, s, 'black')}<span class="label"><b>${esc(p.title)}</b><span>${p.place ? esc(p.place) + ', ' : ''}החל מ-${ils(from(p))}</span></span></a>`;
    }).join('') || '<p>התמונות הראשונות עולות בקרוב.</p>';
  };
  $('#filter').addEventListener('change', draw);
  draw();
  $('[data-delivery]').textContent = shop.deliveryText;
  const b = shop.business;
  $('#business').textContent = [b.name, b.number && 'ע״מ ' + b.number, b.address, b.phone, b.email].filter(Boolean).join(', ');
}

/* ---- one photo ---- */
const ROOM = `<svg viewBox="0 0 300 225" aria-hidden="true"><path fill="#c6c6c6" d="M-300 196h900v90h-900z"/><path fill="#f3f3f3" d="M-300 189h900v7h-900z"/>
<ellipse cx="150" cy="211" rx="126" ry="5" fill="#a6a6a6"/><path fill="#3b3b3b" d="M54 203h5v9h-5zM241 203h5v9h-5z"/>
<rect x="50" y="137" width="200" height="52" rx="7" fill="#5a5a5a"/><path fill="#6b6b6b" d="M62 143h86v32H62zM152 143h86v32h-86z"/>
<rect x="58" y="171" width="184" height="20" rx="4" fill="#7c7c7c"/><path stroke="#5a5a5a" stroke-width="1" d="M150 171v20"/>
<rect x="40" y="153" width="22" height="50" rx="6" fill="#4b4b4b"/><rect x="238" y="153" width="22" height="50" rx="6" fill="#4b4b4b"/><path fill="#444" d="M60 191h180v12H60z"/>
<rect x="68" y="146" width="28" height="27" rx="5" fill="#efefef" transform="rotate(-9 82 160)"/>
<path stroke="#222" stroke-width="1.600" d="M284 72v136"/><path fill="#222" d="M273 207h22v3h-22z"/><path fill="#fafafa" d="M274 46h20l7 28h-34z"/></svg>`;

const pick = { frame: 'black' };
function photoView(p) {
  let s = size(p.sizes.includes(pick.size) ? pick.size : p.sizes[Math.min(1, p.sizes.length - 1)]), room = false;
  const i = shop.photos.indexOf(p), next = shop.photos[(i + 1) % shop.photos.length];
  view(p.title, `<div class="photo">
    <div class="buy">
      <div><h1 tabindex="-1">${esc(p.title)}</h1>${p.place ? `<p class="place">${esc(p.place)}</p>` : ''}</div>
      <fieldset id="sizes"><legend>מידת המסגרת</legend>${p.sizes.map((id) => { const z = size(id); return `<label class="opt"><input type="radio" name="size" value="${id}"${z === s ? ' checked' : ''}><span><b>${by(turn(p, z.frame))} ס״מ</b><small>הצילום עצמו ${by(turn(p, z.image))}</small></span><span>${ils(z.price)}</span></label>`; }).join('')}</fieldset>
      <fieldset id="frames"><legend>צבע המסגרת</legend><div class="sws">${shop.frames.map((f) => `<label class="sw"><input type="radio" name="frame" value="${f.id}"${f.id === pick.frame ? ' checked' : ''}><i class="i-${f.id}"></i>${esc(f.name)}</label>`).join('')}</div></fieldset>
      <div class="price"><span id="price"></span><small>כולל פספרטו לבן, מסגרת ומשלוח. ${esc(shop.deliveryText)}.</small></div>
      <div class="go"><button class="btn" id="add" type="button">הוספה לסל</button>
      <div class="links">${self === top ? '<button type="button" id="copy">העתקת קישור לתמונה</button>' : ''}<a href="#p-${esc(next.id)}">לתמונה הבאה</a><a href="#gallery">לכל התמונות</a></div></div>
    </div>
    <div class="stage" id="stage"></div>
  </div>`);
  const draw = () => {
    pick.size = s.id;
    $('#price').textContent = ils(s.price);
    $('#stage').className = 'stage ' + (room ? 'at-home' : 'close');
    $('#stage').innerHTML = `<div class="tabs"><button type="button" aria-pressed="${!room}">מקרוב</button><button type="button" aria-pressed="${room}">על הקיר</button></div>` + (room ? `<div class="room">${ROOM}${piece(p, s, pick.frame, { big: true, name: true })}</div>` : piece(p, s, pick.frame, { big: true, name: true }));
    [...$('#stage').querySelectorAll('.tabs button')].forEach((b, n) => { b.onclick = () => { if (room === !!n) return; room = !!n; morph(draw); $(`.tabs button:nth-child(${n + 1})`).focus(); }; });
  };
  $('#sizes').onchange = (e) => { s = size(e.target.value); morph(draw); };
  $('#frames').onchange = (e) => { pick.frame = e.target.value; draw(); };
  $('#add').onclick = () => { add({ photo: p.id, size: s.id, frame: pick.frame }); openCart(); };
  if ($('#copy')) $('#copy').onclick = async (e) => { // not there when the shop is shown inside another page, whose address it cannot know
    const link = preview() ? location.href : `${API || location.origin}/s/${p.id}`;
    try { await navigator.clipboard.writeText(link); e.target.textContent = 'הקישור הועתק'; } catch { e.target.textContent = link; }
  };
  draw();
}

/* ---- bag ---- */
let bag = [];
const KEY = 'cordovi-bag';
const readBag = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { return []; } };
const saveBag = () => { try { localStorage.setItem(KEY, JSON.stringify(bag)); } catch { /* private mode */ } $('#count').textContent = bag.reduce((n, i) => n + i.qty, 0); };
const valid = (i) => photo(i.photo)?.sizes.includes(i.size) && shop.frames.some((f) => f.id === i.frame) && i.qty > 0;
const total = () => bag.reduce((n, i) => n + i.qty * size(i.size).price, 0);
function add(item) {
  const same = bag.find((i) => i.photo === item.photo && i.size === item.size && i.frame === item.frame);
  if (same) same.qty = Math.min(5, same.qty + 1); else if (bag.length < 10) bag.push({ ...item, qty: 1 });
  saveBag();
}
const line = (i, n, edit) => {
  const p = photo(i.photo), s = size(i.size);
  return `<li class="line">${piece(p, s, i.frame)}<div><b>${esc(p.title)}</b><small>${by(turn(p, s.frame))} ס״מ, מסגרת ${esc(shop.frames.find((f) => f.id === i.frame).she)}${!edit && i.qty > 1 ? `, ${i.qty} יחידות` : ''}</small>
  ${edit ? `<div class="qty"><button type="button" data-n="${n}" data-d="-1" aria-label="${i.qty > 1 ? 'פחות' : 'הסרה מהסל'}: ${esc(p.title)}">−</button><output>${i.qty}</output><button type="button" data-n="${n}" data-d="1" aria-label="עוד: ${esc(p.title)}"${i.qty > 4 ? ' disabled' : ''}>+</button></div>` : ''}</div><span>${ils(s.price * i.qty)}</span></li>`;
};
function drawCart() {
  $('#lines').innerHTML = bag.map((i, n) => line(i, n, true)).join('') || '<li style="padding:32px 0">הסל ריק. אפשר לבחור תמונה מהגלריה.</li>';
  $('#cartfoot').innerHTML = bag.length ? `<div class="sum"><span>סך הכול</span><span>${ils(total())}</span></div><p>כולל משלוח עד הבית.</p><a class="btn" href="#checkout" data-close>לפרטי משלוח ותשלום</a>` : '<button class="btn" type="button" data-close>חזרה לתמונות</button>';
}
const openCart = () => { drawCart(); $('#cart').showModal(); };
$('#bag').onclick = openCart;
$('#cart').onclick = (e) => {
  if (e.target.closest('[data-close]') || e.target === e.currentTarget) return $('#cart').close();
  const b = e.target.closest('[data-n]');
  if (!b) return;
  const n = +b.dataset.n, d = +b.dataset.d;
  bag[n].qty += d;
  if (bag[n].qty < 1) bag.splice(n, 1);
  saveBag(); drawCart();
  ($(`[data-n="${n}"][data-d="${d}"]:not(:disabled)`) ?? $('#cart .x')).focus();
};

/* ---- checkout ---- */
const post = async (path, body) => {
  let r;
  try { r = await fetch(API + '/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw new Error('אין חיבור לשרת. אפשר לבדוק את האינטרנט ולנסות שוב'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'משהו השתבש. אפשר לנסות שוב'), j, { status: r.status });
  if (r.status === 202) throw Object.assign(new Error(j.error), { status: 202 });
  return j;
};
function checkoutView() {
  if (!bag.length) return view('הסל ריק', '<div class="page"><h1 tabindex="-1">הסל ריק</h1><a class="btn" href="#gallery">לכל התמונות</a></div>');
  const latin = shop.abroad ? ', באנגלית' : '';
  view('משלוח ותשלום', `<div class="page"><h1 tabindex="-1">משלוח ותשלום</h1><div class="pay">
  <form class="form" id="form" novalidate>
    <label>שם מלא${latin}<input id="c-name" name="name" autocomplete="name" required minlength="2"></label>
    <label>טלפון<input id="c-phone" name="phone" type="tel" dir="ltr" autocomplete="tel" required pattern="\\+?[\\d\\s\\-]{9,16}"></label>
    <label class="w">מייל, לאישור ולמעקב<input id="c-email" name="email" type="email" dir="ltr" autocomplete="email" required></label>
    <label class="m">רחוב ומספר${latin}<input id="c-street" name="street" autocomplete="address-line1" required pattern=".*\\d.*"></label>
    <label class="n">דירה, קומה, כניסה<input id="c-unit" name="unit" autocomplete="address-line2"></label>
    <label>יישוב${latin}<input id="c-city" name="city" autocomplete="address-level2" required minlength="2"></label>
    <label>מיקוד, 7 ספרות<input id="c-zip" name="zip" inputmode="numeric" dir="ltr" autocomplete="postal-code" required pattern="\\d{7}"></label>
    <label class="w">הערה לשליח<input id="c-note" name="note" maxlength="200"></label>
    <label class="check"><input type="checkbox" id="c-terms" name="terms" required><span>קראתי את <a href="terms.html" target="_blank">תנאי הרכישה</a>, כולל ביטולים ופרטיות, והם מקובלים עליי.</span></label>
  </form>
  <aside class="side" aria-label="סיכום"><ul class="lines">${bag.map((i, n) => line(i, n)).join('')}</ul>
    <div class="sum"><span>סך הכול</span><span>${ils(total())}</span></div><p>כולל משלוח. ${esc(shop.deliveryText)}.</p>
    ${shop.abroad ? '<p class="warn">ההדפסה והמסגור נעשים בחו״ל. ייתכן שחברת המשלוחים תגבה ממך מע״מ ועמלת שחרור לפני המסירה.</p>' : ''}
    <p class="warn" id="err" role="alert" hidden></p><div id="paypal"></div></aside></div></div>`);
  const err = (m) => { $('#err').hidden = !m; $('#err').textContent = m || ''; };
  if (!shop.open || !shop.paypal) {
    $('#paypal').innerHTML = '<button class="btn" type="button" disabled style="width:100%">תשלום</button>';
    return err(preview() ? 'זו תצוגה מקדימה. התשלום ייפתח כשהחנות תחובר.' : 'החנות עדיין לא פתוחה להזמנות.');
  }
  const form = $('#form');
  form.oninput = (e) => { if (e.target.checkValidity()) e.target.classList.remove('bad'); err(''); };
  const check = () => {
    const bad = [...form.elements].find((e) => !e.checkValidity());
    for (const e of form.elements) e.classList.toggle('bad', !e.checkValidity());
    if (!bad) return err(''), true;
    err(bad.name === 'terms' ? 'צריך לאשר את תנאי הרכישה' : `צריך לבדוק את השדה: ${bad.closest('label').firstChild.textContent}`);
    bad.focus();
    return false;
  };
  let current;
  payButtons().then((paypal) => paypal.Buttons({
    style: { color: 'black', shape: 'rect', label: 'pay', height: 50 },
    onClick: (d, a) => (check() ? a.resolve() : a.reject()),
    createOrder: async () => {
      const f = Object.fromEntries(new FormData(form));
      const r = await post('checkout', { items: bag, customer: f, terms: f.terms === 'on', total: total() });
      current = r.order;
      return r.paypal;
    },
    onApprove: async (d, actions) => {
      // No answer does not mean no charge: ask again about the same order, and never let the customer pay twice.
      for (let n = 1; ; n++) {
        try { await post('capture', { order: current }); break; }
        catch (e) {
          if (e.restart) return actions.restart();
          if (e.status === 402) throw e;
          if (n < 4 && e.status !== 202) { await new Promise((r) => setTimeout(r, n * 1500)); continue; }
          $('#paypal').remove();
          return err('התשלום עדיין בבדיקה. לא צריך לשלם שוב. כשיאושר נשלח מייל, ואם לא הגיע תוך שעה אפשר לכתוב לנו בווטסאפ.');
        }
      }
      bag = []; saveBag();
      location.hash = 'order-' + current;
    },
    onError: (e) => err(e?.message && /[א-ת]/.test(e.message) ? e.message.replace(/^.*?(?=[א-ת])/s, '') : 'התשלום לא הושלם. אפשר לנסות שוב.'),
  }).render('#paypal')).catch(() => err('לא הצלחנו לטעון את PayPal. אפשר לרענן ולנסות שוב.'));
}
let sdk;
const payButtons = () => (sdk ??= new Promise((ok, no) => {
  const s = document.createElement('script');
  s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(shop.paypal)}&currency=ILS&locale=he_IL&intent=capture&components=buttons`;
  s.onload = () => ok(window.paypal);
  s.onerror = () => { sdk = null; s.remove(); no(new Error('sdk')); };
  document.head.append(s);
}));

/* ---- order status ---- */
async function orderView(id) {
  view('ההזמנה', '<div class="page"><h1 tabindex="-1">ההזמנה</h1><p>טוענים את ההזמנה.</p></div>');
  let o;
  try { const r = await fetch(`${API}/api/order/${encodeURIComponent(id)}`); if (!r.ok) throw 0; o = await r.json(); }
  catch { return view('ההזמנה לא נמצאה', '<div class="page"><h1 tabindex="-1">ההזמנה לא נמצאה</h1><p style="margin-bottom:24px">אפשר לבדוק את הקישור מהמייל, או לכתוב לנו ב<a href="https://wa.me/972529434139">ווטסאפ</a>.</p></div>'); }
  const at = ['paid', 'production', 'shipped'].indexOf(o.step);
  view('הזמנה ' + o.no, `<div class="page"><h1 tabindex="-1">${at === 0 ? 'תודה, ההזמנה התקבלה' : at === 1 ? 'ההזמנה בהדפסה ומסגור' : at === 2 ? 'ההזמנה בדרך אליך' : 'ההזמנה בוטלה'}</h1>
    <p>מספר הזמנה <b dir="ltr">${esc(o.no)}</b>. ${at === 0 ? 'שמרו את הדף הזה, הוא מתעדכן לבד.' : ''}</p>
    ${at >= 0 ? `<ol class="track">${['התשלום התקבל', 'הדפסה ומסגור', 'נשלחה אליך'].map((t, n) => `<li class="${n <= at ? 'on' : ''}"${n === at ? ' aria-current="step"' : ''}>${t}</li>`).join('')}</ol>` : ''}
    ${o.tracking ? `<p style="margin-bottom:24px">${esc(o.carrier || 'מספר מעקב')}: <b dir="ltr">${esc(o.tracking)}</b>${/^https:\/\//.test(o.trackingUrl) ? ` <a href="${esc(o.trackingUrl)}">מעקב אחרי המשלוח</a>` : ''}</p>` : ''}
    <ul class="text">${o.items.map((i) => `<li>${esc(i.title)}, ${by(turn(i, size(i.size).frame))} ס״מ, מסגרת ${esc(shop.frames.find((f) => f.id === i.frame)?.she)}${i.qty > 1 ? `, ${i.qty} יחידות` : ''}</li>`).join('')}</ul>
    <p>סך הכול ${ils(o.total)}, כולל משלוח.</p></div>`);
}

/* ---- moving between views ---- */
function morph(fn) {
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion:reduce)').matches) document.startViewTransition(fn); else fn();
}
let first = true;
function view(title, html) {
  $('#home').hidden = !!html; $('#view').hidden = !html;
  $('#view').innerHTML = html ?? '';
  document.title = title ? `${title} | Cordovi Prints` : 'Cordovi Prints';
  if (html) { scrollTo({ top: 0, behavior: 'instant' }); if (!first) $('#view h1')?.focus({ preventScroll: true }); }
}
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const p = h.startsWith('p-') && photo(h.slice(2));
  const go = () => {
    if (p) photoView(p);
    else if (h === 'checkout') checkoutView();
    else if (h.startsWith('order-')) orderView(h.slice(6));
    else {
      const back = !$('#view').hidden;
      view();
      if (back || h) (h && document.getElementById(h) || $('#top')).scrollIntoView({ behavior: 'instant' });
    }
  };
  if (first) go(); else {
    const from = document.activeElement?.closest?.('.work,.hang a')?.querySelector('.piece');
    if (p && from) from.style.viewTransitionName = 'piece';
    if (p || !$('#view').hidden) morph(go); else go();
  }
  first = false;
}

/* Pictures are not offered for saving. The real protection is that only small copies are ever public. */
for (const type of ['contextmenu', 'dragstart']) addEventListener(type, (e) => { if (e.target.closest?.('.piece')) e.preventDefault(); });

shop = await load();
bag = readBag().filter(valid);
saveBag();
home();
const say = preview() ? 'תצוגה מקדימה. החנות עדיין לא פתוחה להזמנות.' : !shop.open ? 'החנות תיפתח להזמנות בקרוב.' : shop.mode === 'test' ? 'מצב בדיקה: אין חיוב אמיתי ואין משלוח.' : '';
$('#note').hidden = !say; $('#note').textContent = say;
addEventListener('hashchange', route);
route();
