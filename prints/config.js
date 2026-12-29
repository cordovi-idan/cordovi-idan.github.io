// The address of the order server, for the copy of this site on GitHub Pages, for example:
// https://cordovi-prints.example.workers.dev
// Empty means that the copy on GitHub is a preview only. The server's own copy ignores this.
const SERVER = '';
window.SHOP_API = location.hostname.endsWith('.github.io') ? SERVER : '';
