// Cadoul „Experiența TAF” ca PDF de printat (A6, față și spate), trimis pe e-mail celui care îl cumpără.
// Cele două fețe sunt poze gata făcute (panou: admin/public/cadou-pdf/fata.jpg și spate.jpg, 300 dpi, 105 × 148 mm).
// PDF-ul e scris de mână, fără bibliotecă: două pagini, fiecare cu o poză JPEG pe toată pagina.
import type { Env } from './env';

const A6 = { w: 297.64, h: 419.53 }; // 105 × 148 mm în puncte (1 pt = 1/72 inch)

/** Lățimea și înălțimea unei poze JPEG (din antetul SOF). */
function jpegSize(b: Uint8Array) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + len;
  }
  return null;
}

/** PDF cu câte o poză JPEG pe fiecare pagină A6. */
export function jpegPagesPdf(images: Uint8Array[]) {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (x: Uint8Array | string) => {
    const u = typeof x === 'string' ? enc.encode(x) : x;
    parts.push(u);
    size += u.length;
  };
  const obj = (n: number, body: () => void) => {
    offsets[n] = size;
    push(`${n} 0 obj\n`);
    body();
    push('\nendobj\n');
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const n = images.length;
  // 1 catalog, 2 pagini, apoi câte 3 obiecte pe pagină: pagina, conținutul, poza.
  const kids = images.map((_, k) => `${3 + k * 3} 0 R`).join(' ');
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
  images.forEach((img, k) => {
    const p = 3 + k * 3;
    const dim = jpegSize(img) ?? { w: 1240, h: 1748 };
    const draw = `q ${A6.w} 0 0 ${A6.h} 0 0 cm /Im0 Do Q`;
    obj(p, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A6.w} ${A6.h}] /Resources << /XObject << /Im0 ${p + 2} 0 R >> >> /Contents ${p + 1} 0 R >>`));
    obj(p + 1, () => push(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    obj(p + 2, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${dim.w} /Height ${dim.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`);
      push(img);
      push('\nendstream');
    });
  });
  const xref = size;
  const total = 3 + n * 3;
  let t = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let k = 1; k < total; k++) t += `${String(offsets[k]).padStart(10, '0')} 00000 n \n`;
  push(`${t}trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let o = 0;
  for (const u of parts) {
    out.set(u, o);
    o += u.length;
  }
  return out;
}

/** Cele două fețe ale cadoului, din fișierele panoului. */
export async function giftCardPdf(env: Env, base: string) {
  const get = async (path: string) => {
    const req = new Request(new URL(path, base));
    const r = env.ASSETS ? await env.ASSETS.fetch(req) : await fetch(req);
    if (!r.ok) throw new Error(`asset ${path}: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  return jpegPagesPdf([await get('/cadou-pdf/fata.jpg'), await get('/cadou-pdf/spate.jpg')]);
}
