import QRCode from 'qrcode';

// Voucherele de reducere de printat (ex. date doamnelor la salon, ca să le cumpere bărbaților voucherul de Crăciun).
// Fiecare cod din serie are voucherul lui, cu codul QR care deschide pagina de cadou cu codul deja completat.
// 4 vouchere pe o foaie A4 (fiecare cât o carte poștală, A6), cu linii de tăiat.

export type VoucherModel = 1 | 2 | 3 | 4;
export const VOUCHER_MODELS: Array<{ id: VoucherModel; name: string; hint: string }> = [
  { id: 1, name: 'Negru cu auriu', hint: 'elegant, ca aplicația' },
  { id: 2, name: 'Roșu de Crăciun', hint: 'festiv, cu fulgi' },
  { id: 3, name: 'Crem, minimal', hint: 'luminos, se printează ușor' },
  { id: 4, name: 'Verde, față-verso', hint: 'față: pachetul cu prețul redus (ex. 180 → 129,99 lei); spate: codul QR spre cumpărare, cu reducerea aplicată. Se printează față-verso' },
];

export type VoucherInfo = {
  shop: string;
  site: string; // ex. https://app.tafbarbers.ro
  packageName: string | null; // ex. Experiența TAF
  packageItems: string[]; // tuns, aranjarea bărbii…
  packageValue: number | null; // 180
  packagePrice: number | null; // 149.99
  expires: string | null; // 31.12.2026
};

type Code = { code: string; kind: 'percent' | 'fixed'; value: number };

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const money = (n: number) => (n % 1 ? n.toFixed(2).replace('.', ',') : String(n));

function texts(c: Code, i: VoucherInfo) {
  const off = c.kind === 'percent' ? `−${c.value}%` : `−${c.value} lei`;
  let pay = '';
  if (i.packagePrice) {
    const offLei = c.kind === 'percent' ? Math.round((i.packagePrice * c.value) / 100) : c.value;
    pay = money(Math.max(5, Math.round((i.packagePrice - offLei) * 100) / 100));
  }
  const what = i.packageName ? `la voucherul cadou ${i.packageName}` : 'la cardul cadou';
  return { off, pay, what };
}

const CSS = `@page{size:A4;margin:8mm}*{box-sizing:border-box}body{margin:0;font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sheet{display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:136mm;gap:0;width:194mm;margin:0 auto;page-break-after:always}
.cell{padding:4mm;border:0.2mm dashed #bbb}
.v{height:100%;border-radius:5mm;overflow:hidden;display:flex;flex-direction:column;align-items:center;text-align:center;padding:7mm 6mm 5mm;position:relative}
.k{font-weight:800;letter-spacing:.6mm;font-size:8.5pt}.shop{font-family:Georgia,serif;font-style:italic;font-size:17pt;margin-top:1mm}
.t{font-weight:800;font-size:15pt;line-height:1.15;margin:2.5mm 0 1mm}.off{font-weight:900;font-size:38pt;line-height:1;margin:2mm 0 0}.what{font-size:9.5pt}
.pay{font-size:10pt;margin-top:1.5mm}.pay s{opacity:.65}.pay b{font-size:12pt}
.inc{display:flex;flex-wrap:wrap;justify-content:center;gap:1.5mm;margin:4mm 2mm 0;max-width:80mm}.inc span{font-size:8.5pt;padding:.8mm 2.5mm;border-radius:10mm;border:0.3mm solid currentColor;opacity:.9}
.code{margin-top:auto;display:flex;align-items:center;gap:4mm;text-align:left}.code img{width:25mm;height:25mm;border-radius:2mm;background:#fff;padding:1mm}
.cd{white-space:nowrap;font-family:ui-monospace,Menlo,monospace;font-weight:800;font-size:11.5pt;letter-spacing:.4mm;padding:1.5mm 3mm;border-radius:2mm;display:inline-block}
.how{font-size:7.5pt;line-height:1.35;margin-top:1.5mm;max-width:52mm}.exp{font-size:7pt;opacity:.75;margin-top:1mm}
/* 1: negru cu auriu */
.m1{background:radial-gradient(ellipse at 50% 0%,#3a2708 0%,#0b0b0b 62%,#000 100%);color:#eee;border:0.8mm solid #F9A11B}
.m1 .k,.m1 .shop,.m1 .off{color:#F9A11B}.m1 .cd{border:0.4mm dashed #F9A11B;color:#F9A11B}
/* 2: roșu de Crăciun */
.m2{background:radial-gradient(ellipse at 50% 0%,#b3261e 0%,#7a0f0c 55%,#4a0806 100%);color:#fff7ec;border:0.8mm solid #e9c46a}
.m2:before{content:"❄  ✦  ❄  ✦  ❄  ✦  ❄";position:absolute;top:2mm;left:0;right:0;font-size:8pt;letter-spacing:2mm;color:#e9c46a;opacity:.7}
.m2 .k,.m2 .shop{color:#f6d68b}.m2 .off{color:#fff}.m2 .cd{background:#fff7ec;color:#7a0f0c}
.m1 .inc span{color:#F9A11B}.m2 .inc span{color:#f6d68b}.m3 .inc span{color:#9a7424}
/* 3: crem, minimal */
.m3{background:#fbf6ec;color:#1b1b1b;border:0.5mm solid #c9a24a}
.m3 .k{color:#9a7424}.m3 .shop{color:#1b1b1b}.m3 .off{color:#b07a12}.m3 .cd{border:0.4mm solid #1b1b1b}.m3 .t{font-family:Georgia,serif;font-weight:700}
@media screen{body{background:#ddd;padding:10mm 0}.sheet{background:#fff;margin-bottom:10mm;box-shadow:0 2mm 8mm rgba(0,0,0,.2)}.bar{position:sticky;top:0;text-align:center;padding:3mm;background:#111;color:#eee;font-size:11pt}.bar button{margin-left:4mm;padding:2mm 6mm;font-weight:700;border-radius:2mm;border:0;background:#F9A11B;cursor:pointer}}
@media print{.bar{display:none}}`;

async function card(m: VoucherModel, c: Code, i: VoucherInfo) {
  const url = `${i.site}/cadou?cod=${encodeURIComponent(c.code)}`;
  const qr = await QRCode.toDataURL(url, { width: 400, margin: 1, errorCorrectionLevel: 'M' });
  const t = texts(c, i);
  const site = i.site.replace(/^https?:\/\//, '');
  return `<div class="cell"><div class="v m${m}">
<div class="k">${m === 2 ? 'DE CRĂCIUN, PENTRU EL' : 'PENTRU EL · DE CRĂCIUN'}</div><div class="shop">${esc(i.shop)}</div>
<div class="t">${i.packageName ? `Fă-i cadou ${esc(i.packageName)}` : 'Fă-i cadou o vizită la noi'}</div>
<div class="off">${esc(t.off)}</div><div class="what">${esc(t.what)}</div>
${t.pay && i.packageValue && i.packagePrice ? `<div class="pay">în loc de <s>${money(i.packagePrice)} lei</s> plătești doar <b>${t.pay} lei</b></div><div class="exp">valoarea pachetului la salon: ${money(i.packageValue)} lei</div>` : ''}
${i.packageItems.length ? `<div class="inc">${i.packageItems.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
<div class="code"><img src="${qr}" alt=""><div><div class="cd">${esc(c.code)}</div>
<div class="how">Scanează codul sau intră pe ${esc(site)}/cadou și scrie codul. Voucherul ajunge pe loc, gata de dăruit.</div>
${i.expires ? `<div class="exp">Codul e valabil până pe ${esc(i.expires)}.</div>` : ''}</div></div></div></div>`;
}

// Modelele 4 și 5: voucherul-cadou de pus în plic, sub brad. Fața e un cadou (fără reducere sau preț), cu un mesaj scris
// (4) sau cu rânduri de completat de mână (5). Pe spate: codul QR; când îl scanează, pagina de cadou se deschide cu reducerea aplicată.
// Foaia 1 are fețele, foaia 2 spatele, cu coloanele inversate, ca la printarea față-verso (întoarcere pe latura lungă) să cadă una peste alta.
const GIFT_CSS = `.g{height:100%;border-radius:4mm;overflow:hidden;position:relative;display:flex;flex-direction:column;align-items:center;text-align:center;color:#f7ecd2;
background:radial-gradient(ellipse at 50% 30%,#1d4a37 0%,#0f2c20 55%,#081a12 100%);border:0.7mm solid #d4af5a}
.g:after{content:"";position:absolute;inset:2.2mm;border:0.25mm solid rgba(212,175,90,.55);border-radius:2.6mm;pointer-events:none}
.g .rib-v{position:absolute;top:0;height:38mm;left:50%;width:7mm;margin-left:-3.5mm;background:linear-gradient(90deg,#9e7b2f,#e8cd85 45%,#f6e3a6 50%,#e8cd85 55%,#9e7b2f)}
.g .rib-h{position:absolute;left:0;right:0;top:31mm;height:7mm;background:linear-gradient(180deg,#9e7b2f,#e8cd85 45%,#f6e3a6 50%,#e8cd85 55%,#9e7b2f)}
.g .bow{position:absolute;top:17mm;left:50%;width:44mm;margin-left:-22mm}
.g .stars{position:absolute;inset:0;pointer-events:none;color:#e8cd85;font-size:6pt;opacity:.6}
.g .stars i{position:absolute;font-style:normal}
.g .body{position:relative;margin-top:52mm;width:100%;padding:0 9mm;display:flex;flex-direction:column;align-items:center;flex:1}
.g .pre{font-size:7.5pt;letter-spacing:1.2mm;color:#e8cd85;font-weight:700}
.g .big{font-family:"Great Vibes","Snell Roundhand","Apple Chancery",Georgia,serif;font-style:italic;font-size:30pt;line-height:1.05;color:#f6e3a6;margin:1mm 0 2mm}
.g .msg{font-family:Georgia,serif;font-style:italic;font-size:10.5pt;line-height:1.45;color:#f7ecd2;max-width:76mm}
.g .sig{font-family:"Great Vibes",Georgia,serif;font-style:italic;font-size:15pt;color:#f6e3a6;margin-top:2.5mm}
.g .ln{width:100%;display:flex;align-items:flex-end;gap:2mm;font-family:Georgia,serif;font-style:italic;font-size:10pt;color:#e8cd85;margin-top:3.2mm;text-align:left}
.g .ln span{flex:1;border-bottom:0.3mm solid rgba(232,205,133,.7);height:5mm}
.g .foot{margin-top:auto;margin-bottom:5mm;font-family:Georgia,serif;font-style:italic;font-size:9pt;color:#e8cd85;letter-spacing:.3mm}
.g.back .body{margin-top:12mm}
.g.back .logo{font-family:Georgia,serif;font-style:italic;font-size:19pt;color:#f6e3a6}
.g.back .k{font-size:8pt;letter-spacing:1.6mm;color:#e8cd85;font-weight:700;margin-top:1mm}
.g.back .pk{font-family:Georgia,serif;font-size:19pt;font-weight:700;margin-top:6mm;color:#fff}
.g .pn2{font-family:Georgia,serif;font-weight:700;font-size:25pt;color:#fff;line-height:1.15;margin:2mm 0 2.5mm}.tipo .pn2{font-size:28pt}.g .old{font-family:Georgia,serif;font-size:15pt;text-decoration:line-through;color:#e8cd85;opacity:.8;margin-top:5mm}.g .now{font-weight:800;font-size:34pt;color:#fff;line-height:1.05;margin-top:.5mm}.g .cu{font-family:Georgia,serif;font-style:italic;color:#e8cd85;font-size:11pt;margin-top:1mm}
.g.back .how{font-size:8pt;line-height:1.4;margin-top:1.5mm;max-width:72mm;color:#f7ecd2;opacity:.9}.g.back .cd{margin-top:3mm;font-family:ui-monospace,Menlo,monospace;font-weight:800;font-size:10pt;letter-spacing:.4mm;padding:1mm 3mm;border:0.35mm dashed #d4af5a;border-radius:2mm;color:#f6e3a6}
.g.back .sub{font-family:"Great Vibes",Georgia,serif;font-style:italic;font-size:17pt;color:#f6e3a6;margin-top:1.5mm}
.g.back .qr{margin-top:8mm;background:#fff;border-radius:3mm;padding:2mm;border:0.6mm solid #d4af5a}
.g.back .qr img{width:38mm;height:38mm;display:block}
.g.back .scan{font-family:Georgia,serif;font-style:italic;font-size:12pt;color:#f6e3a6;margin-top:4mm}
.g.back .how{font-size:7.5pt;line-height:1.4;margin-top:1.2mm;max-width:72mm;color:#f7ecd2;opacity:.9}
.g.back .cd{margin-top:2.5mm;font-family:ui-monospace,Menlo,monospace;font-weight:800;font-size:10.5pt;letter-spacing:.4mm;padding:1.2mm 3mm;border:0.35mm dashed #d4af5a;border-radius:2mm;color:#f6e3a6}
.g.back .exp{font-size:7pt;opacity:.7;margin-top:auto;margin-bottom:5mm}
/* Pentru tipografie: câte o carte pe pagină, A6 (105 × 148 mm) + 3 mm margine de tăiere (bleed) = 111 × 154 mm,
   fără colțuri rotunjite; rama aurie stă la 6 mm de marginea paginii (3 mm în interiorul tăieturii). Pagini: față, spate 1, față, spate 2… */
.tipo{display:none}body.pro .sheet{display:none}body.pro .tipo{display:block}
.tipo .cell{width:111mm;height:154mm;padding:0;border:0;overflow:hidden;break-after:page;page-break-after:always}.tipo .cell:last-child{break-after:auto;page-break-after:auto}
.tipo .g{border:0;border-radius:0}.tipo .g:before{content:"";position:absolute;inset:6mm;border:0.7mm solid #d4af5a;pointer-events:none}
.tipo .g:after{inset:7.6mm;border-radius:0}
.tipo .rib-v{height:45mm;width:8mm;margin-left:-4mm}.tipo .rib-h{top:37mm;height:8mm}.tipo .bow{top:22mm;width:50mm;margin-left:-25mm}
.tipo .body{margin-top:62mm;padding:0 14mm}.tipo .g.back .body{margin-top:19mm}
.tipo .big{font-size:33pt}.tipo .now{font-size:38pt}.tipo .msg{font-size:11.5pt;max-width:82mm}.tipo .sig{font-size:17pt}
.tipo .foot,.tipo .g.back .exp{margin-bottom:12mm}.tipo .g.back .qr img{width:40mm;height:40mm}.tipo .g.back .pk{font-size:21pt}
@media print{body.pro{background:#0c2219}}@media screen{body.pro .tipo .cell{margin:0 auto 8mm;box-shadow:0 2mm 8mm rgba(0,0,0,.3)}}`;

// Culoarea aurie a fundei, o singură dată în pagină (nu ascunsă), ca funda să fie aurie și când foile A4 sunt ascunse.
const BOW_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="gb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6e3a6"/><stop offset=".5" stop-color="#d4af5a"/><stop offset="1" stop-color="#8f6d25"/></linearGradient></defs></svg>`;
const BOW = `<svg class="bow" viewBox="0 0 120 60" xmlns="http://www.w3.org/2000/svg">
<path d="M60 30 C40 2 6 4 10 24 C13 38 40 38 60 30Z" fill="url(#gb)" stroke="#7a5b1c" stroke-width="1"/><path d="M60 30 C80 2 114 4 110 24 C107 38 80 38 60 30Z" fill="url(#gb)" stroke="#7a5b1c" stroke-width="1"/>
<path d="M56 32 L40 58 L48 55 L52 60 L60 34Z" fill="url(#gb)" stroke="#7a5b1c" stroke-width="1"/><path d="M64 32 L80 58 L72 55 L68 60 L60 34Z" fill="url(#gb)" stroke="#7a5b1c" stroke-width="1"/>
<ellipse cx="60" cy="30" rx="8" ry="7" fill="url(#gb)" stroke="#7a5b1c" stroke-width="1"/></svg>`;
const STARS = '<div class="stars">' + [[8, 10], [86, 14], [14, 44], [90, 48], [6, 78], [92, 86], [18, 96], [86, 116]].map(([x, y]) => `<i style="left:${x}%;top:${y}mm">✦</i>`).join('') + '</div>';

/** Fața voucherului verde de reducere (aceeași pentru toată seria): pachetul și prețul cu reducere. */
function discountFront(c: Code, i: VoucherInfo) {
  const t = texts(c, i);
  const price = t.pay && i.packageValue ? `<div class="old">${money(i.packageValue)} lei</div><div class="now">${t.pay} lei</div><div class="cu">cu acest voucher</div>` : `<div class="now">${esc(t.off)}</div><div class="cu">${esc(t.what)}</div>`;
  return `<div class="cell"><div class="g"><div class="rib-v"></div><div class="rib-h"></div>${STARS}${BOW}<div class="body">
<div class="pre">DE CRĂCIUN, PENTRU EL</div><div class="pn2">${esc(i.packageName || 'Un cadou pentru el')}</div>
<div class="msg">Un răsfăț doar pentru el, la ${esc(i.shop)}.</div>${price}
<div class="foot">Întoarce cartea ✦</div></div></div></div>`;
}

/** Spatele: codul QR duce la pagina de cumpărare, cu reducerea codului aplicată singură. */
async function discountBack(c: Code, i: VoucherInfo) {
  const url = `${i.site}/cadou?cod=${encodeURIComponent(c.code)}`;
  const qr = await QRCode.toDataURL(url, { width: 500, margin: 1, errorCorrectionLevel: 'M' });
  return `<div class="cell"><div class="g back">${STARS}<div class="body">
<div class="logo">${esc(i.shop)}</div><div class="k">VOUCHER DE CRĂCIUN</div>
<div class="pk">${esc(i.packageName || 'Card cadou')}</div>
<div class="qr"><img src="${qr}" alt=""></div>
<div class="scan">Scanează și cumpără cadoul</div>
<div class="how">Reducerea se aplică singură. Primești cadoul pe e-mail, gata de printat și pus sub brad.</div>
<div class="cd">${esc(c.code)}</div>
${i.expires ? `<div class="exp">Valabil până pe ${esc(i.expires)}.</div>` : '<div class="exp"></div>'}
</div></div></div>`;
}

/** Deschide fereastra de printare. Fereastra se deschide înainte de calcule, ca browserul să nu o blocheze. */
export async function printPromoVouchers(model: VoucherModel, codes: Code[], infoOrLoad: VoucherInfo | Promise<VoucherInfo>) {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.write('<p style="font-family:sans-serif;padding:20px">Se pregătesc voucherele…</p>');
  // Datele pachetului (prețurile) se citesc din panou abia după ce s-a deschis fereastra, ca browserul să n-o blocheze.
  const info = await infoOrLoad;
  if (model === 4 && !(info.packageValue && info.packagePrice)) {
    w.document.open();
    w.document.write('<p style="font-family:sans-serif;padding:20px;font-size:18px">Lipsesc prețurile pachetului. Mergi în Marketing → Campanie de sezon, completează <b>Valoarea pachetului</b> (180) și <b>Prețul de ofertă</b> (149,99), apasă Salvează, apoi printează din nou.</p>');
    w.document.close();
    return true;
  }
  if (model === 4) {
    const backs = await Promise.all(codes.map((c) => discountBack(c, info)));
    const front = codes.length ? discountFront(codes[0], info) : '';
    const sheets: string[] = [];
    for (let k = 0; k < codes.length; k += 4) {
      const n = Math.min(4, codes.length - k);
      const b = backs.slice(k, k + 4);
      // Spatele în oglindă pe orizontală: [1,2,3,4] → [2,1,4,3]; un loc gol rămâne gol, ca să nu se mute celelalte.
      const mirrored = [b[1] ?? '<div class="cell"></div>', b[0], b[3] ?? '<div class="cell"></div>', b[2] ?? '<div class="cell"></div>'].slice(0, n <= 2 ? 2 : 4);
      sheets.push(`<div class="sheet">${Array(n).fill(front).join('')}</div>`, `<div class="sheet">${mirrored.join('')}</div>`);
    }
    // Fișierul pentru tipografie: fața, apoi spatele cu codul QR al fiecărui voucher (față-verso, câte o carte pe pagină).
    const tipo = backs.map((b) => front + b).join('');
    const pro =
      `<script>var A4='@page{size:A4;margin:8mm}',T6='@page{size:111mm 154mm;margin:0}';function pg(a,b){var s=document.querySelector('style');s.textContent=s.textContent.replace(a,b)}` +
      `function tipo(){document.body.classList.add('pro');pg(A4,T6);setTimeout(function(){print()},300)}` +
      `addEventListener('afterprint',function(){if(document.body.classList.contains('pro')){document.body.classList.remove('pro');pg(T6,A4)}})</script>`;
    w.document.open();
    w.document.write(
      `<!doctype html><html lang="ro"><head><meta charset="utf-8"><title>Vouchere cadou · ${esc(info.shop)}</title>` +
        `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Great+Vibes&display=swap" rel="stylesheet">` +
        `<style>${CSS}${GIFT_CSS}</style></head><body>${BOW_DEFS}` +
        `<div class="bar">${codes.length} ${codes.length === 1 ? 'voucher' : 'vouchere'}, câte 4 pe foaie A4. Printează <b>față-verso</b> (întoarcere pe latura lungă), apoi taie pe liniile punctate.<button onclick="print()">Printează</button>` +
        `<button onclick="tipo()" title="PDF pentru tipografie: A6 cu 3 mm margine de tăiere, câte o carte pe pagină (față, spate, față, spate…). La printare alege „Salvează ca PDF”.">PDF pentru tipografie</button></div>${sheets.join('')}<div class="tipo">${tipo}</div>${pro}</body></html>`,
    );
    w.document.close();
    return true;
  }
  const cards = await Promise.all(codes.map((c) => card(model, c, info)));
  const sheets: string[] = [];
  for (let k = 0; k < cards.length; k += 4) sheets.push(`<div class="sheet">${cards.slice(k, k + 4).join('')}</div>`);
  w.document.open();
  w.document.write(
    `<!doctype html><html lang="ro"><head><meta charset="utf-8"><title>Vouchere reducere · ${esc(info.shop)}</title><style>${CSS}</style></head><body>` +
      `<div class="bar">${codes.length} ${codes.length === 1 ? 'voucher' : 'vouchere'}, câte 4 pe foaie A4. Taie pe liniile punctate.<button onclick="print()">Printează</button></div>${sheets.join('')}</body></html>`,
  );
  w.document.close();
  return true;
}
