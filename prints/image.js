/** Reads size and EXIF rotation from the first bytes of a JPEG or PNG. Never trusts what the browser said. */
export function readImage(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length > 24 && v.getUint32(0) === 0x89504e47) return { type: 'image/png', w: v.getUint32(16), h: v.getUint32(20), turned: false };
  if (bytes.length < 4 || v.getUint16(0) !== 0xffd8) return null;
  let p = 2, turned = false;
  while (p + 9 < bytes.length) {
    if (bytes[p] !== 0xff) return null;
    const m = bytes[p + 1];
    if (m === 0xff) { p++; continue; }
    const len = v.getUint16(p + 2);
    if (m === 0xe1 && p + 20 < bytes.length && v.getUint32(p + 4) === 0x45786966) turned ||= orientation(v, p + 10, bytes.length) > 1;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: 'image/jpeg', w: v.getUint16(p + 7), h: v.getUint16(p + 5), turned };
    p += 2 + len;
  }
  return null;
}
function orientation(v, t, end) {
  const le = v.getUint16(t) === 0x4949;
  const ifd = t + v.getUint32(t + 4, le);
  if (ifd + 2 > end) return 1;
  const n = v.getUint16(ifd, le);
  for (let i = 0, e = ifd + 2; i < n && e + 12 <= end; i++, e += 12) if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le);
  return 1;
}

/** The print shape a picture is closest to, and its pixels after a centred crop to that shape. */
export function fit(w, h) {
  const shapes = { portrait: 2 / 3, square: 1, landscape: 3 / 2 };
  const shape = Object.keys(shapes).sort((a, b) => Math.abs(Math.log(w / h / shapes[a])) - Math.abs(Math.log(w / h / shapes[b])))[0];
  const r = shapes[shape];
  const cw = Math.min(w, Math.round(h * r)), ch = Math.min(h, Math.round(w / r));
  return { shape, w: cw, h: ch, cropped: Math.round((1 - (cw * ch) / (w * h)) * 100) };
}
/** Width by height. The invisible marks keep the two numbers in this order inside Hebrew text, where they would otherwise swap. */
export const by = (w, h) => `${w}\u200e×\u200e${h}`;
/** A size such as "50x70" as the buyer sees it hang: turned on its side for a landscape photo. */
export const cm = (size, shape) => { const [a, b] = size.split('x'); return shape === 'landscape' ? by(b, a) : by(a, b); };
export const dpi = (size, px) => Math.floor(Math.min(px.w, px.h) / (size.image[0] / 2.54));

/* ---- who owns the picture, written into the file itself: EXIF, IPTC and XMP ---- */
const utf8 = (s) => new TextEncoder().encode(s);
const join = (...parts) => {
  const all = parts.map((p) => (typeof p === 'string' ? utf8(p) : p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
};
const be = (n, size) => Uint8Array.from({ length: size }, (_, i) => (n >>> (8 * (size - 1 - i))) & 255);

export function exif({ owner, notice }) {
  const tags = [[0x013b, utf8(owner + '\0')], [0x8298, utf8(notice + '\0')]];
  let at = 8 + 2 + tags.length * 12 + 4;
  const rows = tags.map(([tag, v]) => { const row = join(be(tag, 2), be(2, 2), be(v.length, 4), be(at, 4)); at += v.length; return row; });
  return join('MM', be(42, 2), be(8, 4), be(tags.length, 2), ...rows, be(0, 4), ...tags.map(([, v]) => v));
}
export function xmp({ owner, notice, terms, page }) {
  const x = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`), alt = (s) => `<rdf:Alt><rdf:li xml:lang="x-default">${x(s)}</rdf:li></rdf:Alt>`;
  return `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmpRights:Marked="True" xmpRights:WebStatement="${x(page)}" photoshop:Credit="${x(owner)}"><dc:creator><rdf:Seq><rdf:li>${x(owner)}</rdf:li></rdf:Seq></dc:creator><dc:rights>${alt(notice)}</dc:rights><xmpRights:UsageTerms>${alt(terms)}</xmpRights:UsageTerms></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
}
function iptc({ owner, notice }) {
  const row = (rec, id, v) => join([0x1c, rec, id], be(v.length, 2), v), text = (id, s) => row(2, id, utf8(s));
  const body = join(row(1, 90, join([0x1b, 0x25, 0x47])), text(80, owner), text(110, owner), text(116, notice));
  return join('Photoshop 3.0\0', '8BIM', be(0x0404, 2), [0, 0], be(body.length, 4), body, body.length % 2 ? [0] : []);
}
const crc = (bytes) => { let c = ~0; for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };

/**
 * The same picture, pixel for pixel, with the owner's rights in its metadata. Whatever was there before goes, including
 * the camera's serial number and the place it was taken. The colour profile stays. Returns the parts of the new file.
 */
export function stamp(bytes, rights) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), keep = [];
  if (v.getUint32(0) === 0x89504e47) {
    const chunk = (type, data) => { const c = join(type, data); return join(be(data.length, 4), c, be(crc(c), 4)); };
    let p = 33;
    for (let type; p + 12 < bytes.length && (type = String.fromCharCode(...bytes.subarray(p + 4, p + 8))) !== 'IDAT';) {
      const end = p + 12 + v.getUint32(p);
      if (!['eXIf', 'tEXt', 'zTXt', 'iTXt'].includes(type)) keep.push(bytes.subarray(p, end));
      p = end;
    }
    return [bytes.subarray(0, 33), chunk('eXIf', exif(rights)), chunk('tEXt', utf8('Author\0' + rights.owner)), chunk('tEXt', utf8('Copyright\0' + rights.notice)), chunk('iTXt', utf8('XML:com.adobe.xmp\0\0\0\0\0' + xmp(rights))), ...keep, bytes.subarray(p)];
  }
  const part = (marker, ...data) => { const d = join(...data); return join([0xff, marker], be(d.length + 2, 2), d); };
  let p = 2, jfif = [];
  while (p + 4 < bytes.length && bytes[p] === 0xff && bytes[p + 1] !== 0xda) {
    const m = bytes[p + 1];
    if (m === 0xff) { p++; continue; }
    const end = p + 2 + v.getUint16(p + 2), seg = bytes.subarray(p, end);
    if (m === 0xe0) jfif.push(seg);
    else if (m === 0xe2 ? String.fromCharCode(...seg.subarray(4, 15)) === 'ICC_PROFILE' : m !== 0xe1 && m !== 0xed) keep.push(seg);
    p = end;
  }
  return [bytes.subarray(0, 2), ...jfif, part(0xe1, 'Exif\0\0', exif(rights)), part(0xe1, 'http://ns.adobe.com/xap/1.0/\0', xmp(rights)), part(0xed, iptc(rights)), ...keep, bytes.subarray(p)];
}
/** The longest side of any picture the public can get. Enough for a screen, far too little for a print. */
export const PUBLIC = 1000;
