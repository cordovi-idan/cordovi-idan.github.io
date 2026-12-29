/** What the shop, the terms pages, the admin screen and the server all need to agree on. */
const EU = 'AT BE BG HR CZ DK EE FI FR DE GR HU IE IT LV LT LU NL PL PT RO SK SI ES SE'.split(' '); // not Cyprus and Malta, where delivery costs more

/**
 * Where the shop delivers. Every market has its own currency, prices and supplier, and opens on its own.
 * ask: the countries a supplier's price is checked for, near and far.
 * vat: the average VAT inside the price, which goes to the state. In Israel it depends on the business.
 * fee: PayPal's share for a business in Israel (July 2026), with VAT. For abroad it includes the exchange into shekels.
 */
export const MARKETS = {
  il: { to: 'לישראל', currency: 'ILS', countries: ['IL'], ask: ['IL'], vat: 0, fee: [0.0401, 1.42] },
  us: { to: 'לארצות הברית', currency: 'USD', countries: ['US'], ask: ['US'], vat: 0, fee: [0.08, 0.36] },
  eu: { to: 'לאיחוד האירופי', currency: 'EUR', countries: EU, ask: ['DE', 'ES', 'GR'], vat: 0.21, fee: [0.08, 0.42] },
  uk: { to: 'לבריטניה', currency: 'GBP', countries: ['GB'], ask: ['GB'], vat: 0.2, fee: [0.08, 0.36] },
};
export const marketOf = (country) => Object.keys(MARKETS).find((m) => MARKETS[m].countries.includes(country));

/** Width by height. The invisible marks keep the two numbers in this order inside Hebrew text, where they would otherwise swap. */
export const by = (w, h) => `${w}\u200e×\u200e${h}`;
/** The size of a frame, or of the picture in it, as the buyer sees it hang: a landscape photo lies on its side, and America reads inches. */
export const dims = (size, shape, market, part = 'frame') => { const [a, b] = (market === 'us' ? size.inch : size)[part]; return shape === 'landscape' ? by(b, a) : by(a, b); };
export const unit = (market, he) => (market === 'us' ? (he ? 'אינץ׳' : 'in') : he ? 'ס״מ' : 'cm');

const SIGN = { ILS: '₪', USD: '$', EUR: '€', GBP: '£' };
export const money = (n, currency, he) => (he ? `${n.toLocaleString('en-US')} ${SIGN[currency]}` : SIGN[currency] + n.toLocaleString('en-US'));

/** What is left of one sale after the supplier, PayPal and VAT, before income tax. `licensed`: a business that pays VAT in Israel. */
export function kept(price, cost, market, licensed) {
  const { vat, fee: [part, fixed] } = MARKETS[market], fee = price * part + fixed;
  return Math.round(market === 'il' && licensed ? (price - cost - fee) / 1.18 : price / (1 + vat) - cost - fee);
}

const same = (countries, pattern) => Object.fromEntries(countries.split(' ').map((c) => [c, pattern]));
const ZIP = {
  IL: '\\d{7}', US: '\\d{5}(-\\d{4})?', GB: '[A-Za-z]{1,2}\\d[A-Za-z\\d]? ?\\d[A-Za-z]{2}', IE: '[A-Za-z]\\d[\\dWw] ?[A-Za-z\\d]{4}',
  NL: '\\d{4} ?[A-Za-z]{2}', PL: '\\d{2}-?\\d{3}', PT: '\\d{4}-?\\d{3}', RO: '\\d{6}',
  ...same('AT BE BG DK HU LV LU SI', '\\d{4}'), ...same('HR EE FI FR DE IT LT ES', '\\d{5}'), ...same('CZ GR SK SE', '\\d{3} ?\\d{2}'),
};
/** What a postcode looks like. In Europe some people write the country in front of it, as in D-10115. */
export const zip = (country) => (EU.includes(country) ? '(?:[A-Za-z]{1,2}-)?' : '') + ZIP[country];
export const phone = (country) => `\\+?(?=(\\D*\\d){${country === 'IL' ? '9,13' : '7,15'}}\\D*$)[\\d\\s\\(\\).\\-]+`;
/** A street needs a house number, except where some houses have a name instead. */
export const street = (country) => (['GB', 'IE'].includes(country) ? '.{3,}' : '(?=.*\\d).{3,}');

/** The states that the price covers: not Alaska and Hawaii, where delivery costs more. */
export const STATES = Object.fromEntries(('Alabama AL,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,District of Columbia DC,Florida FL,Georgia GA,Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY').split(',').map((s) => [s.slice(-2), s.slice(0, -3)]));

/** The seller's details, as the law wants them on the site and in every order mail. */
export const seller = (b, he) => (he
  ? [b.name, b.number && 'ע״מ ' + b.number, b.address, b.phone, b.email]
  : [b.nameEn || b.name, b.number && 'Business no. ' + b.number, b.addressEn || b.address, b.phone, b.email, b.euVat && 'EU VAT ' + b.euVat, b.ukVat && 'UK VAT ' + b.ukVat]).filter(Boolean).join(', ');
/** The same on a page. Every detail is a piece of its own, so that a phone number is not cut in the middle or read backwards. */
export const showSeller = (el, b, he) => el.replaceChildren(...seller(b, he).split(', ').filter(Boolean).flatMap((text, n) => [n ? ', ' : '', Object.assign(document.createElement('bdi'), { textContent: text })]));
