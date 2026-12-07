// Cadoul „Experiența TAF” ca PDF de printat (A6, față și spate), trimis pe e-mail celui care îl cumpără.
// Cele două fețe sunt poze gata făcute (panou: admin/public/cadou-pdf/fata.jpg și spate.jpg, 300 dpi, 105 × 148 mm).
// PDF-ul e scris de mână, fără bibliotecă: două pagini, fiecare cu o poză JPEG pe toată pagina. Pe față se scrie peste poză
// mesajul celei care cumpără și numele ei, cu fontul de mână din admin/public/cadou-pdf/scris.ttf (Great Vibes, OFL, doar literele latine și românești).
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

/** Fontul TrueType citit cât ne trebuie: literă → glifă, lățimi, mărimi. */
export type TtfFont = { data: Uint8Array; upm: number; gid: (cp: number) => number; adv: (g: number) => number; bbox: number[]; asc: number; desc: number };

export function parseTtf(data: Uint8Array): TtfFont {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tables: Record<string, number> = {};
  const n = v.getUint16(4);
  for (let i = 0; i < n; i++) {
    const r = 12 + i * 16;
    tables[String.fromCharCode(data[r], data[r + 1], data[r + 2], data[r + 3])] = v.getUint32(r + 8);
  }
  const head = tables.head, hhea = tables.hhea, hmtx = tables.hmtx, cmap = tables.cmap;
  const upm = v.getUint16(head + 18);
  const bbox = [v.getInt16(head + 36), v.getInt16(head + 38), v.getInt16(head + 40), v.getInt16(head + 42)];
  const asc = v.getInt16(hhea + 4), desc = v.getInt16(hhea + 6), nh = v.getUint16(hhea + 34);
  // cmap format 4 (Unicode BMP)
  let sub = -1;
  for (let i = 0, k = v.getUint16(cmap + 2); i < k; i++) {
    const r = cmap + 4 + i * 8, pid = v.getUint16(r), eid = v.getUint16(r + 2), off = cmap + v.getUint32(r + 4);
    if (v.getUint16(off) === 4 && (pid === 0 || (pid === 3 && eid === 1))) sub = off;
  }
  const map = new Map<number, number>();
  if (sub >= 0) {
    const segX2 = v.getUint16(sub + 6), ends = sub + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ros = deltas + segX2;
    for (let s = 0; s < segX2 / 2; s++) {
      const end = v.getUint16(ends + s * 2), start = v.getUint16(starts + s * 2), delta = v.getInt16(deltas + s * 2), ro = v.getUint16(ros + s * 2);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g = 0;
        if (ro === 0) g = (c + delta) & 0xffff;
        else {
          const gi = v.getUint16(ros + s * 2 + ro + (c - start) * 2);
          g = gi ? (gi + delta) & 0xffff : 0;
        }
        if (g) map.set(c, g);
      }
    }
  }
  return { data, upm, bbox, asc, desc, gid: (cp) => map.get(cp) ?? 0, adv: (g) => v.getUint16(hmtx + Math.min(g, nh - 1) * 4) };
}

/** Un rând de text de scris pe o pagină: centrat pe x, cu linia de bază la y (puncte, de jos), mărimea în puncte. */
export type TextLine = { text: string; x: number; y: number; size: number };

const textWidth = (f: TtfFont, t: string, size: number) => [...t].reduce((w, ch) => w + f.adv(f.gid(ch.codePointAt(0) ?? 0)), 0) * size / f.upm;
/** Păstrează doar literele pe care le are fontul (fără emoji), cu spațiile strânse. */
export const fontSafe = (f: TtfFont, t: string) => [...t.replace(/\s+/g, ' ')].filter((ch) => ch === ' ' || f.gid(ch.codePointAt(0) ?? 0)).join('').replace(/ +/g, ' ').trim();

/** Rupe textul în rânduri care încap în lățime. */
export function wrapText(f: TtfFont, t: string, size: number, maxW: number) {
  const lines: string[] = [];
  let cur = '';
  for (const w of t.split(' ')) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && textWidth(f, next, size) > maxW) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Mesajul și semnătura, așezate centrat în zona liberă de pe fața cadoului (sub „Pentru tine”). */
export function frontText(f: TtfFont, message: string, signature: string): TextLine[] {
  const msg = fontSafe(f, message) || 'Cu drag!';
  const sig = fontSafe(f, signature);
  const top = A6.h - 205, bottom = A6.h - 372, maxW = 228; // zona liberă, în puncte de jos
  for (const size of [26, 23, 20, 18, 16, 14, 12, 11]) {
    const lines = wrapText(f, msg, size, maxW);
    const lh = size * 1.25, sigSize = Math.max(14, Math.min(22, size * 0.9));
    const h = lines.length * lh + (sig ? sigSize * 1.6 : 0);
    if (h > top - bottom && size > 11) continue;
    let y = top - (top - bottom - h) / 2 - size;
    const out: TextLine[] = [];
    for (const l of lines) {
      out.push({ text: l, x: (A6.w - textWidth(f, l, size)) / 2, y, size });
      y -= lh;
    }
    if (sig) {
      const s = `– ${sig}`;
      y -= sigSize * 0.35;
      out.push({ text: s, x: (A6.w - textWidth(f, s, sigSize)) / 2, y, size: sigSize });
    }
    return out;
  }
  return [];
}

/** PDF cu câte o poză JPEG pe fiecare pagină A6; peste prima pagină pot veni rânduri de text cu fontul dat. */
export function jpegPagesPdf(images: Uint8Array[], overlay?: { font: TtfFont; lines: TextLine[]; rgb: [number, number, number] }) {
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
  const fontObj = 3 + n * 3; // fontul: Type0, CIDFont, descriptor, fișierul
  const hasText = !!overlay && overlay.lines.length > 0;
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
  images.forEach((img, k) => {
    const p = 3 + k * 3;
    const dim = jpegSize(img) ?? { w: 1240, h: 1748 };
    let draw = `q ${A6.w} 0 0 ${A6.h} 0 0 cm /Im0 Do Q`;
    const withText = hasText && k === 0;
    if (withText && overlay) {
      const [r, g, b] = overlay.rgb;
      draw += `\nBT ${r} ${g} ${b} rg`;
      for (const l of overlay.lines) {
        const hex = [...l.text].map((ch) => overlay.font.gid(ch.codePointAt(0) ?? 0).toString(16).padStart(4, '0')).join('');
        draw += `\n/F1 ${l.size.toFixed(2)} Tf 1 0 0 1 ${l.x.toFixed(2)} ${l.y.toFixed(2)} Tm <${hex}> Tj`;
      }
      draw += '\nET';
    }
    const fontRes = withText ? ` /Font << /F1 ${fontObj} 0 R >>` : '';
    obj(p, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A6.w} ${A6.h}] /Resources << /XObject << /Im0 ${p + 2} 0 R >>${fontRes} >> /Contents ${p + 1} 0 R >>`));
    obj(p + 1, () => push(`<< /Length ${enc.encode(draw).length} >>\nstream\n${draw}\nendstream`));
    obj(p + 2, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${dim.w} /Height ${dim.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`);
      push(img);
      push('\nendstream');
    });
  });
  if (hasText && overlay) {
    const f = overlay.font;
    const sc = (x: number) => Math.round((x * 1000) / f.upm);
    const used = [...new Set(overlay.lines.flatMap((l) => [...l.text].map((ch) => f.gid(ch.codePointAt(0) ?? 0))))].sort((a, b) => a - b);
    const w = used.map((g) => `${g} [${sc(f.adv(g))}]`).join(' ');
    obj(fontObj, () => push(`<< /Type /Font /Subtype /Type0 /BaseFont /GreatVibes /Encoding /Identity-H /DescendantFonts [${fontObj + 1} 0 R] >>`));
    obj(fontObj + 1, () => push(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /GreatVibes /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${fontObj + 2} 0 R /CIDToGIDMap /Identity /DW 500 /W [${w}] >>`));
    obj(fontObj + 2, () => push(`<< /Type /FontDescriptor /FontName /GreatVibes /Flags 36 /FontBBox [${f.bbox.map(sc).join(' ')}] /ItalicAngle 0 /Ascent ${sc(f.asc)} /Descent ${sc(f.desc)} /CapHeight ${sc(f.asc)} /StemV 80 /FontFile2 ${fontObj + 3} 0 R >>`));
    obj(fontObj + 3, () => {
      push(`<< /Length ${f.data.length} /Length1 ${f.data.length} >>\nstream\n`);
      push(f.data);
      push('\nendstream');
    });
  }
  const xref = size;
  const total = 3 + n * 3 + (hasText ? 4 : 0);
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

/** Cele două fețe ale cadoului, din fișierele panoului; pe față, mesajul celei care cumpără și numele ei. */
export async function giftCardPdf(env: Env, base: string, text: { message?: string | null; from?: string | null } = {}) {
  const get = async (path: string) => {
    const req = new Request(new URL(path, base));
    const r = env.ASSETS ? await env.ASSETS.fetch(req) : await fetch(req);
    if (!r.ok) throw new Error(`asset ${path}: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const font = parseTtf(await get('/cadou-pdf/scris.ttf'));
  const lines = frontText(font, text.message ?? '', text.from ?? '');
  return jpegPagesPdf([await get('/cadou-pdf/fata.jpg'), await get('/cadou-pdf/spate.jpg')], { font, lines, rgb: [0.965, 0.89, 0.651] });
}
