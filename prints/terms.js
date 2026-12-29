/* Puts the seller's details and the open markets into the terms. Without an order server the printed text stands. */
import { showSeller } from './common.js';

const all = (s, fn) => document.querySelectorAll(s).forEach(fn);
addEventListener('hashchange', () => all('[data-lang]', (a) => { a.hash = location.hash; }));
all('[data-lang]', (a) => { a.hash = location.hash; });
try {
  const s = await (await fetch('/api/shop')).json(), b = s.business;
  if (b.name) all('[data-seller]', (e) => showSeller(e, b, document.documentElement.lang === 'he'));
  if (b.euPerson) all('[data-person]', (e) => { e.textContent = b.euPerson; });
  all('[data-days]', (e) => { e.textContent = s.days[e.dataset.days]; });
  all('[data-market]', (e) => { e.hidden = !s.prices[e.dataset.market]; });
} catch { /* no server here */ }
