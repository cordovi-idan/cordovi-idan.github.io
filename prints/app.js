/* The shop, in the language of the page it runs in. It asks the order server for photos, prices and state. Without a server it shows the bundled catalogue as a preview. */
import { MARKETS, STATES, marketOf, zip, phone, street, dims, unit, money, showSeller } from './common.js';
import * as text from './text.js';

const en = document.documentElement.lang === 'en', t = en ? text.en : text.he;
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const keep = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

let shop;
const preview = () => shop.mode === 'preview';

async function load() {
  try {
    const r = await fetch('/api/shop');
    if (r.ok) return await r.json();
  } catch { /* no server here */ }
  const c = await (await fetch('catalog.json')).json();
  return {
    ...c, mode: 'preview', open: false, business: {},
    photos: c.photos.map((p) => ({ ...p, img: { 720: `img/${p.id}-720.webp`, 1000: `img/${p.id}-1000.webp` }, sizes: Object.fromEntries(Object.keys(c.prices).map((m) => [m, c.sizes.filter((s) => s.square === (p.shape === 'square')).map((s) => s.id)])) })),
  };
}

const photo = (id) => shop.photos.find((p) => p.id === id);
const size = (id) => shop.sizes.find((s) => s.id === id);
const title = (p) => (en && p.en?.title) || p.title;
const taken = (p) => (en ? p.en?.place : p.place) || '';
const alt = (p) => (en ? p.en?.alt || title(p) : p.alt);

/* ---- where the parcel goes: it decides the currency, the prices and what is for sale ---- */
let to, countries;
const here = () => marketOf(to);
const price = (s) => shop.prices[here()][s.id];
const cash = (n, currency = MARKETS[here()].currency) => money(n, currency, !en);
const sizesOf = (p) => (p.sizes[here()] ?? []).map(size);
const days = () => t.days(shop.days[here()]);
const names = new Intl.DisplayNames([en ? 'en' : 'he'], { type: 'region' });
const place = () => t.place(names.of(to), to);
function whereTo() {
  countries = Object.keys(shop.prices).flatMap((m) => MARKETS[m].countries).sort((a, b) => names.of(a).localeCompare(names.of(b)));
  to = [keep.get('cordovi-to'), shop.country, en ? 'US' : 'IL'].find((c) => countries.includes(c)) ?? countries[0];
}
/** Nothing to choose in a shop that sells to one country only. */
const picker = (id, label = t.to, cls = 'to') => (countries.length < 2 ? '' : `<label class="${cls}">${label}<select id="${id}" name="country" autocomplete="country" data-to>${countries.map((c) => `<option value="${c}"${c === to ? ' selected' : ''}>${esc(names.of(c))}</option>`).join('')}</select></label>`);
let again; // draws the open view once more, in its place
addEventListener('change', ({ target }) => {
  if (!target.matches('[data-to]')) return;
  to = target.value; keep.set('cordovi-to', to);
  saveBag(); drawHome(); again?.();
  $('#' + target.id)?.focus({ preventScroll: true });
});

/* The moulding is 2 cm wide and covers half a centimetre of the mat. */
const turn = (p, a) => (p.shape === 'landscape' ? [a[1], a[0]] : a);
const outer = (p, s) => turn(p, s.frame).map((n) => n + 3);
function piece(p, s, frame, { big, name } = {}) {
  const [w, h] = outer(p, s), [iw, ih] = turn(p, s.image);
  return `<span class="piece f-${frame}" style="--o:${w};--oh:${h};--b:${(200 / w).toFixed(3)};--m:${((shop.mat - 0.5) / w * 100).toFixed(3)}${name ? ';view-transition-name:piece' : ''}"><span class="mould"><span class="mat"><img src="${esc(p.img[big ? 1000 : 720])}" width="${iw * 20}" height="${ih * 20}" alt="${esc(alt(p))}"${big ? '' : ' loading="lazy"'}></span></span></span>`;
}

/* ---- home ---- */
const filters = { all: () => true, bw: (p) => p.tone === 'bw', color: (p) => p.tone === 'color', portrait: (p) => p.shape === 'portrait', landscape: (p) => p.shape === 'landscape', square: (p) => p.shape === 'square' };
function home() {
  $('#filter').insertAdjacentHTML('beforeend', Object.keys(filters).filter((k) => shop.photos.some(filters[k])).map((k) => `<label><input type="radio" name="f" value="${k}"${k === 'all' ? ' checked' : ''}>${t.filters[k]}</label>`).join(''));
  $('#filter').onchange = drawHome;
  showSeller($('#business'), shop.business, !en);
  $('#where').textContent = new Intl.ListFormat(en ? 'en' : 'he').format(Object.keys(shop.prices).map((m) => t.where[m])) + '.';
  drawHome();
}
function drawHome() {
  const sale = shop.photos.filter((p) => sizesOf(p).length);
  // Two tall pictures with two smaller ones between them. These four if they are for sale, otherwise whatever is.
  const line = [...new Set([...['atrium', 'last-light', 'wing', 'hatira'].map(photo).filter((p) => sale.includes(p)), ...sale])];
  const tall = line.filter((p) => p.shape === 'portrait'), rest = line.filter((p) => p.shape !== 'portrait');
  const hang = (p, big, f = 'black') => p && { p, f, s: size(p.shape === 'square' ? '50x50' : big && p.shape === 'portrait' ? '70x100' : '50x70') };
  const hung = [hang(tall.shift() ?? rest.shift(), true), hang(rest.shift() ?? tall.shift()), hang(rest.shift() ?? tall.shift(), false, 'white'), hang(tall.shift() ?? rest.shift(), true)].filter(Boolean);
  const [one, two, three, four] = hung.map(({ p, s, f }) => `<a href="#p-${esc(p.id)}" style="--o:${outer(p, s)[0]}">${piece(p, s, f, { big: true })}</a>`);
  $('#hang').innerHTML = (one ?? '') + (two ? `<div class="pair">${two}${three ?? ''}</div>` : '') + (four ?? '');

  $('#wall').innerHTML = sale.filter(filters[$('#filter :checked').value]).map((p) => {
    const z = sizesOf(p), s = z[Math.min(1, z.length - 1)], [w, h] = outer(p, s), from = t.from(cash(Math.min(...z.map(price))));
    return `<a class="work" href="#p-${esc(p.id)}" style="--r:${(w / h).toFixed(4)}">${piece(p, s, 'black')}<span class="label"><b>${esc(title(p))}</b><span>${taken(p) ? `${esc(taken(p))}, ${from[0].toLowerCase()}${from.slice(1)}` : from}</span></span></a>`;
  }).join('') || `<p>${t.empty}</p>`;
  $('#to').innerHTML = picker('to-home');
  $('[data-delivery]').textContent = days();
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
/** What European law wants next to a product: who made it, who answers for it in the EU, and how to use it safely. */
const safety = (p) => { const b = shop.business; return here() === 'eu' && (b.nameEn || preview()) ? `<details><summary>${t.safety}</summary><p>${t.maker}: ${esc([b.nameEn, b.addressEn, b.email].filter(Boolean).join(', ') || 'Cordovi Prints')}. ${t.person}: ${esc(b.euPerson ?? 'Prodigi B.V.')}. ${esc(title(p))}, ${esc(p.id)}. ${t.care}</p></details>` : ''; };
function photoView(p, stay) {
  const sold = sizesOf(p), all = sold.length ? sold : shop.sizes.filter((z) => z.square === (p.shape === 'square')); // a shared link may lead to a photo that is not sold in this country
  let s = all.find((z) => z.id === pick.size) ?? all[Math.min(1, all.length - 1)], room = stay && $('#stage')?.classList.contains('at-home');
  const next = shop.photos[(shop.photos.indexOf(p) + 1) % shop.photos.length], cm = unit(here(), !en);
  again = () => photoView(p, true);
  view(title(p), `<div class="photo">
    <div class="buy">
      <div><h1 tabindex="-1">${esc(title(p))}</h1>${taken(p) ? `<p class="place">${esc(taken(p))}</p>` : ''}</div>
      ${sold.length ? `<fieldset id="sizes"><legend>${t.photo.size}</legend>${sold.map((z) => `<label class="opt"><input type="radio" name="size" value="${z.id}"${z === s ? ' checked' : ''}><span><b>${dims(z, p.shape, here())} ${cm}</b><small>${t.photo.itself} ${dims(z, p.shape, here(), 'image')}</small></span><span>${cash(price(z))}</span></label>`).join('')}</fieldset>` : `<p class="warn">${t.photo.gone}</p>`}
      <fieldset id="frames"><legend>${t.photo.frame}</legend><div class="sws">${shop.frames.map((f) => `<label class="sw"><input type="radio" name="frame" value="${f.id}"${f.id === pick.frame ? ' checked' : ''}><i class="i-${f.id}"></i>${esc(en ? f.en : f.name)}</label>`).join('')}</div></fieldset>
      <div class="price"><span id="price"></span>${picker('to-photo')}${sold.length ? `<small>${t.includes(MARKETS[here()].vat)} ${days()}.</small>` : ''}</div>
      <div class="go"><button class="btn" id="add" type="button"${sold.length ? '' : ' disabled'}>${t.photo.add}</button>
      <div class="links">${self === top ? `<button type="button" id="copy">${t.photo.copy}</button>` : ''}<a href="#p-${esc(next.id)}">${t.photo.next}</a><a href="#gallery">${t.photo.all}</a></div></div>
      ${safety(p)}
    </div>
    <div class="stage" id="stage"></div>
  </div>`, stay);
  const draw = () => {
    pick.size = s.id;
    $('#price').textContent = sold.length ? cash(price(s)) : '';
    $('#stage').className = 'stage ' + (room ? 'at-home' : 'close');
    $('#stage').innerHTML = `<div class="tabs"><button type="button" aria-pressed="${!room}">${t.photo.close}</button><button type="button" aria-pressed="${!!room}">${t.photo.wall}</button></div>` + (room ? `<div class="room">${ROOM}${piece(p, s, pick.frame, { big: true, name: true })}</div>` : piece(p, s, pick.frame, { big: true, name: true }));
    [...$('#stage').querySelectorAll('.tabs button')].forEach((b, n) => { b.onclick = () => { if (!!room === !!n) return; room = !!n; morph(draw); $(`.tabs button:nth-child(${n + 1})`).focus(); }; });
  };
  if (sold.length) $('#sizes').onchange = (e) => { s = size(e.target.value); morph(draw); };
  $('#frames').onchange = (e) => { pick.frame = e.target.value; draw(); };
  $('#add').onclick = () => { add({ photo: p.id, size: s.id, frame: pick.frame }); openCart(); };
  if ($('#copy')) $('#copy').onclick = async (e) => { // not there when the shop is shown inside another page, whose address it cannot know
    const link = preview() ? location.href : `${location.origin}/s/${p.id}${en ? '/en' : ''}`;
    try { await navigator.clipboard.writeText(link); e.target.textContent = t.photo.copied; } catch { e.target.textContent = link; }
  };
  draw();
}

/* ---- bag ---- */
let bag = [];
const known = (i) => photo(i.photo) && size(i.size) && shop.frames.some((f) => f.id === i.frame) && i.qty > 0;
/** The items that are sold in the chosen country. The others wait in the bag. */
const mine = () => bag.filter((i) => sizesOf(photo(i.photo)).some((z) => z.id === i.size));
const saveBag = () => { keep.set('cordovi-bag', JSON.stringify(bag)); $('#count').textContent = mine().reduce((n, i) => n + i.qty, 0); };
const total = () => mine().reduce((n, i) => n + i.qty * price(size(i.size)), 0);
function add(item) {
  const same = bag.find((i) => i.photo === item.photo && i.size === item.size && i.frame === item.frame);
  if (same) same.qty = Math.min(5, same.qty + 1); else if (bag.length < 10) bag.push({ ...item, qty: 1 });
  saveBag();
}
const line = (i, edit) => {
  const p = photo(i.photo), s = size(i.size), n = bag.indexOf(i), name = esc(title(p));
  return `<li class="line">${piece(p, s, i.frame)}<div><b>${name}</b><small>${dims(s, p.shape, here())} ${unit(here(), !en)}, ${esc(t.frame(shop.frames.find((f) => f.id === i.frame)))}${!edit && i.qty > 1 ? `, ${t.qty(i.qty)}` : ''}</small>
  ${edit ? `<div class="qty"><button type="button" data-n="${n}" data-d="-1" aria-label="${i.qty > 1 ? t.bag.less : t.bag.remove}: ${name}">−</button><output>${i.qty}</output><button type="button" data-n="${n}" data-d="1" aria-label="${t.bag.more}: ${name}"${i.qty > 4 ? ' disabled' : ''}>+</button></div>` : ''}</div><span>${cash(price(s) * i.qty)}</span></li>`;
};
const left = () => (mine().length < bag.length ? `<p class="warn">${t.bag.left}</p>` : '');
function drawCart() {
  const items = mine();
  $('#lines').innerHTML = items.map((i) => line(i, true)).join('') || `<li style="padding:32px 0">${t.bag.empty}</li>`;
  $('#cartfoot').innerHTML = left() + (items.length ? `<div class="sum"><span>${t.bag.total}</span><span>${cash(total())}</span></div><p>${t.bag.delivery(esc(place()))}</p><a class="btn" href="#checkout" data-close>${t.bag.go}</a>` : `<button class="btn" type="button" data-close>${t.bag.back}</button>`);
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
let said; // the last thing the server refused, in words for the customer
const post = async (path, body) => {
  let r;
  said = t.pay.offline;
  try { r = await fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw new Error(said); }
  const j = await r.json().catch(() => ({}));
  said = r.ok && r.status !== 202 ? '' : (en ? j.en : j.error) || t.pay.wrong;
  if (said) throw Object.assign(new Error(said), { restart: j.restart, status: r.status });
  return j;
};
/** Shows what is wrong with a form, and takes the person there. */
function checked(form, err) {
  const bad = [...form.elements].find((e) => !e.checkValidity());
  for (const e of form.elements) e.classList.toggle('bad', !e.checkValidity());
  err(!bad ? '' : bad.type === 'checkbox' ? t.form.needTerms : t.form.check(bad.closest('label').firstChild.textContent));
  bad?.focus();
  return !bad;
}
const watch = (form, err) => { form.oninput = (e) => { if (e.target.checkValidity()) e.target.classList.remove('bad'); err(''); }; };
const shout = (m) => { $('#err').hidden = !m; $('#err').textContent = m || ''; };

function checkoutView(f = {}, stay) {
  if (!bag.length) return view(t.bag.none, `<div class="page"><h1 tabindex="-1">${t.bag.none}</h1><a class="btn" href="#gallery">${t.photo.all}</a></div>`);
  again = () => checkoutView(Object.fromEntries(new FormData($('#form'))), true);
  const items = mine(), w = t.form, latin = here() !== 'il' || shop.madeAbroad ? w.latin : '';
  const input = (name, label, attrs, cls = '') => `<label${cls && ` class="${cls}"`}>${label}<input id="c-${name}" name="${name}" value="${esc(f[name])}" ${attrs}></label>`;
  view(w.title, `<div class="page"><h1 tabindex="-1">${w.title}</h1><div class="pay">
  <form class="form" id="form" novalidate>
    ${picker('c-country', w.country, 'w')}
    ${input('name', w.name + latin, 'autocomplete="name" required minlength="2"')}
    ${input('phone', w.phone, `type="tel" dir="ltr" autocomplete="tel" required pattern="${phone(to)}"`)}
    ${input('email', w.email, 'type="email" dir="ltr" autocomplete="email" required', 'w')}
    ${input('street', w.street + latin, `autocomplete="address-line1" required pattern="${street(to)}"`, 'm')}
    ${input('unit', w.unit, 'autocomplete="address-line2"', 'n')}
    ${input('city', w.city + latin, 'autocomplete="address-level2" required minlength="2"')}
    ${to === 'US' ? `<label>${w.state}<select id="c-state" name="state" autocomplete="address-level1" required><option value="">${w.pick}</option>${Object.entries(STATES).map(([k, n]) => `<option value="${k}"${k === f.state ? ' selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}
    ${input('zip', w.zip(to), `dir="ltr" autocomplete="postal-code" required pattern="${zip(to)}"${to === 'IL' ? ' inputmode="numeric"' : ''}`)}
    ${input('note', w.note, 'maxlength="200"', 'w')}
    <label class="check"><input type="checkbox" id="c-terms" name="terms" required${f.terms ? ' checked' : ''}><span>${w.terms}</span></label>
  </form>
  <aside class="side" aria-label="${w.summary}"><ul class="lines">${items.map((i) => line(i)).join('')}</ul>${left()}
    <div class="sum"><span>${t.bag.total}</span><span>${cash(total())}</span></div><p>${t.bag.delivery(esc(place()))} ${days()}.</p>
    ${here() === 'il' && shop.madeAbroad ? `<p class="warn">${w.customs}</p>` : ''}
    <p class="warn" id="err" role="alert" hidden></p><div id="paypal"></div></aside></div></div>`, stay);
  const box = $('#paypal'), form = $('#form'), currency = MARKETS[here()].currency;
  if (!shop.open || !shop.paypal || !items.length) {
    box.innerHTML = `<button class="btn" type="button" disabled style="width:100%">${w.pay}</button>`;
    return items.length && shout(preview() ? w.preview : w.closed);
  }
  watch(form, shout);
  let current;
  payButtons(currency).then((paypal) => box.isConnected && paypal.Buttons({
    style: { color: 'black', shape: 'rect', label: 'pay', height: 50 },
    onClick: (d, a) => (checked(form, shout) ? a.resolve() : a.reject()),
    createOrder: async () => {
      const c = Object.fromEntries(new FormData(form));
      const r = await post('checkout', { items, customer: { ...c, country: to }, terms: c.terms === 'on', total: total(), lang: en ? 'en' : 'he' });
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
          box.remove();
          return shout(t.pay.pending);
        }
      }
      bag = bag.filter((i) => !items.includes(i)); saveBag();
      location.hash = 'order-' + current;
    },
    onError: () => { shout(said || t.pay.failed); said = ''; },
  }).render(box)).catch(() => shout(t.pay.load));
}
/** PayPal's script knows one currency, so every currency has a copy of its own. */
const sdk = {};
const payButtons = (currency) => (sdk[currency] ??= new Promise((ok, no) => {
  const s = document.createElement('script'), name = 'paypal_' + currency;
  s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(shop.paypal)}&currency=${currency}&locale=${en ? 'en_US' : 'he_IL'}&intent=capture&components=buttons`;
  s.dataset.namespace = name;
  s.onload = () => ok(window[name]);
  s.onerror = () => { delete sdk[currency]; s.remove(); no(new Error('sdk')); };
  document.head.append(s);
}));

/* ---- order status, and cancelling an order ---- */
const when = (at) => new Date(at).toLocaleString(en ? 'en-GB' : 'he-IL', { dateStyle: 'long', timeStyle: 'short' });
async function orderView(id) {
  const w = t.order;
  view(w.title, `<div class="page"><h1 tabindex="-1">${w.title}</h1><p>${w.loading}</p></div>`);
  let o;
  try { const r = await fetch(`/api/order/${encodeURIComponent(id)}`); if (!r.ok) throw 0; o = await r.json(); }
  catch { return view(w.missing, `<div class="page"><h1 tabindex="-1">${w.missing}</h1><p style="margin-bottom:24px">${w.help}</p></div>`); }
  const at = ['paid', 'production', 'shipped'].indexOf(o.step);
  view(`${w.title} ${o.no}`, `<div class="page"><h1 tabindex="-1">${w.heads.at(at)}</h1>
    <p>${w.no} <b dir="ltr">${esc(o.no)}</b>. ${at === 0 ? w.keep : ''}</p>
    ${at >= 0 ? `<ol class="track">${w.steps.map((s, n) => `<li class="${n <= at ? 'on' : ''}"${n === at ? ' aria-current="step"' : ''}>${s}</li>`).join('')}</ol>` : ''}
    ${o.tracking ? `<p style="margin-bottom:24px">${esc(o.carrier || w.tracking)}: <b dir="ltr">${esc(o.tracking)}</b>${/^https:\/\//.test(o.trackingUrl) ? ` <a href="${esc(o.trackingUrl)}">${w.follow}</a>` : ''}</p>` : ''}
    <ul class="text">${o.items.map((i) => `<li>${esc(title({ title: i.title, en: { title: i.en } }))}, ${dims(size(i.size), i.shape, o.market)} ${unit(o.market, !en)}, ${esc(t.frame(shop.frames.find((f) => f.id === i.frame)))}${i.qty > 1 ? `, ${t.qty(i.qty)}` : ''}</li>`).join('')}</ul>
    <p>${w.total(cash(o.total, o.currency))}</p>
    ${o.cancel ? `<p class="warn" style="margin-top:28px">${w.notice(when(o.cancel))}</p>` : at >= 0 ? `<p style="margin-top:28px"><a href="#cancel-${esc(o.no)}">${t.cancel.title}</a></p>` : ''}</div>`);
}
function cancelView(no = '') {
  const w = t.cancel;
  view(w.title, `<div class="page"><h1 tabindex="-1">${w.title}</h1><p class="text">${w.intro} <a href="terms${en ? '-en' : ''}.html#cancel">${w.terms}</a></p>
  <form class="form narrow" id="form" novalidate>
    <label class="w">${t.form.name}<input name="name" autocomplete="name" required minlength="2"></label>
    <label class="w">${w.no}<input name="no" dir="ltr" autocomplete="off" required pattern="\\s*[Cc]?\\d{4,9}\\s*" value="${esc(no)}"></label>
    <label class="w">${w.email}<input name="email" type="email" dir="ltr" autocomplete="email" required></label>
    <p class="warn w" id="err" role="alert" hidden></p>
    <button class="btn w">${w.send}</button>
  </form></div>`);
  const form = $('#form');
  watch(form, shout);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!checked(form, shout)) return;
    if (preview()) return shout(w.preview);
    const b = $('button', form);
    b.disabled = true;
    try {
      const r = await post('cancel', Object.fromEntries(new FormData(form)));
      view(w.sent, `<div class="page"><h1 tabindex="-1">${w.sent}</h1><p class="text">${esc(w.done(r.no, when(r.at)))}</p></div>`);
    } catch (x) { shout(x.message); b.disabled = false; }
  };
}

/* ---- moving between views ---- */
function morph(fn) {
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion:reduce)').matches) document.startViewTransition(fn); else fn();
}
let first = true;
function view(name, html, stay) {
  $('#home').hidden = !!html; $('#view').hidden = !html;
  $('#view').innerHTML = html ?? '';
  document.title = name ? `${name} | Cordovi Prints` : document.documentElement.dataset.title;
  if (html && !stay) { scrollTo({ top: 0, behavior: 'instant' }); if (!first) $('#view h1')?.focus({ preventScroll: true }); }
}
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const p = h.startsWith('p-') && photo(h.slice(2));
  const go = () => {
    again = null;
    if (p) photoView(p);
    else if (h === 'checkout') checkoutView();
    else if (h.startsWith('order-')) orderView(h.slice(6));
    else if (/^cancel(-|$)/.test(h)) cancelView(h.slice(7));
    else {
      const back = !$('#view').hidden;
      view();
      if (back || h) (h && document.getElementById(h) || $('#top')).scrollIntoView({ behavior: 'instant' });
    }
  };
  for (const a of document.querySelectorAll('[data-lang]')) a.hash = location.hash; // the other language opens at the same place
  if (first) go(); else {
    const from = document.activeElement?.closest?.('.work,.hang a')?.querySelector('.piece');
    if (p && from) from.style.viewTransitionName = 'piece';
    if (p || !$('#view').hidden) morph(go); else go();
  }
  first = false;
}

/* Pictures are not offered for saving. The real protection is that only small copies are ever public. */
for (const type of ['contextmenu', 'dragstart']) addEventListener(type, (e) => { if (e.target.closest?.('.piece')) e.preventDefault(); });

document.documentElement.dataset.title = document.title;
shop = await load();
whereTo();
try { bag = (JSON.parse(keep.get('cordovi-bag')) ?? []).filter(known); } catch { /* not a bag */ }
saveBag();
home();
const say = preview() ? t.note.preview : !shop.open ? t.note.closed : shop.mode === 'test' ? t.note.test : '';
$('#note').hidden = !say; $('#note').textContent = say;
addEventListener('hashchange', route);
route();
