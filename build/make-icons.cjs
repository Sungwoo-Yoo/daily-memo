// 로고(build/logo.svg 의 그림)로 데스크톱·안드로이드 아이콘을 다시 만든다.
// 실행: node build/make-icons.cjs  (playwright 의 chromium 이 필요)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const BRAND = '#d0542a', SOFT = '#f2c9b6', PAPER = '#fbfaf7', PAPER_DARK = '#1b1d22';
// 64x64 칸 안의 그림 (배경 제외): 뒤로 비스듬한 장, 귀 접힌 앞장, 글줄 셋
const ART = `
  <rect x="20" y="15" width="30" height="38" rx="3" fill="${SOFT}" transform="rotate(8 35 34)"/>
  <path d="M18 13h17l9 9v28a3 3 0 0 1-3 3H18a3 3 0 0 1-3-3V16a3 3 0 0 1 3-3z" fill="${PAPER}"/>
  <path d="M35 13v6a3 3 0 0 0 3 3h6" fill="${SOFT}"/>
  <path d="M21 30h14M21 36h17M21 42h10" stroke="${BRAND}" stroke-width="3" stroke-linecap="round" fill="none"/>`;
// 그림을 가운데로 (그림 중심 ≈ 33.5, 34)
const centered = (s) => `<g transform="translate(32 32) scale(${s}) translate(-33.5 -34)">${ART}</g>`;
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;

// iOS 앱 아이콘: 모서리는 iOS 가 깎으므로 꽉 찬 사각형, 투명 채널 없이
const iosIcon = svg(`<rect width="64" height="64" fill="${BRAND}"/>${centered(1)}`);
const square = svg(`<rect width="64" height="64" rx="15" fill="${BRAND}"/>${centered(1)}`);
const round = svg(`<circle cx="32" cy="32" r="32" fill="${BRAND}"/>${centered(0.82)}`);
// 적응형 아이콘 앞면: 108dp 중 가운데 66dp 안전 영역에 들어가게
const fg = svg(centered(0.72));
// 메뉴 막대용 템플릿 (검정 + 투명)
const template = svg(`
  <defs><mask id="m"><rect width="64" height="64" fill="#fff"/>
    <path d="M21 30h14M21 36h17M21 42h10" stroke="#000" stroke-width="4.5" stroke-linecap="round"/></mask></defs>
  <g transform="translate(32 32) scale(1.25) translate(-33.5 -34)">
    <rect x="20" y="15" width="30" height="38" rx="3" fill="none" stroke="#000" stroke-width="3.5" transform="rotate(8 35 34)"/>
    <path d="M18 13h17l9 9v28a3 3 0 0 1-3 3H18a3 3 0 0 1-3-3V16a3 3 0 0 1 3-3z" fill="#000" mask="url(#m)"/>
  </g>`);
// 크게 보일 때 접힌 귀에 실금이 비치지 않게
const seamless = (s) => s.replace('<path d="M21 30', `<path d="M37 15l6.6 6.6" stroke="${SOFT}" stroke-width=".5"/>$&`);
const splash = (w, h, paper = PAPER) => {
  // 폰 화면 높이의 약 15% (앱 안에서 이어 보여 주는 로고 #launch 와 같은 크기: mobile/src/mobile.css)
  const s = Math.max(w, h) * 0.15;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${paper}"/>
    <svg x="${(w - s) / 2}" y="${(h - s) / 2}" width="${s}" height="${s}" viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="${BRAND}"/>${seamless(centered(1))}</svg></svg>`;
};

const jobs = [
  ['build/logo.svg', square],
  ['build/icon.png', square, 1024],
  ['assets/icon.png', square, 256],
  ['assets/tray.png', square, 32],
  ['assets/trayTemplate.png', template, 16],
  ['assets/trayTemplate@2x.png', template, 32],
];
// Microsoft Store (appx) 타일: 정사각 · 가로형 (주황 바탕 가운데 그림)
const wide = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${BRAND}"/>
  <svg x="${(w - h * 0.8) / 2}" y="${h * 0.1}" width="${h * 0.8}" height="${h * 0.8}" viewBox="0 0 64 64">${centered(1.1)}</svg></svg>`;
const tile = svg(`<rect width="64" height="64" fill="${BRAND}"/>${centered(0.9)}`);
jobs.push(
  ['build/appx/StoreLogo.png', square, 50],
  ['build/appx/Square44x44Logo.png', square, 44],
  ['build/appx/Square150x150Logo.png', tile, 150],
  ['build/appx/LargeTile.png', tile, 310],
  ['build/appx/Wide310x150Logo.png', wide(310, 150), [310, 150]],
);
// 리눅스: 크기별 아이콘 (hicolor 테마는 512 까지만 찾아서, 1024 하나만 있으면 rofi 같은 런처에 안 보인다)
for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) jobs.push([`build/icons/${n}x${n}.png`, square, n]);
const RES = 'mobile/android/app/src/main/res';
for (const [d, k] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
  jobs.push([`${RES}/mipmap-${d}/ic_launcher.png`, square, 48 * k]);
  jobs.push([`${RES}/mipmap-${d}/ic_launcher_round.png`, round, 48 * k]);
  jobs.push([`${RES}/mipmap-${d}/ic_launcher_foreground.png`, fg, 108 * k]);
}
const IOS = 'mobile/ios/App/App/Assets.xcassets';
jobs.push([`${IOS}/AppIcon.appiconset/AppIcon-512@2x.png`, iosIcon, 1024, 'opaque']);
for (const f of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png'])
  jobs.push([`${IOS}/Splash.imageset/${f}`, null, [2732, 2732], 'opaque'],
    [`${IOS}/Splash.imageset/${f.replace('splash', 'splash-dark')}`, splash(2732, 2732, PAPER_DARK), [2732, 2732], 'opaque']);
const splashDir = path.join(ROOT, RES);
if (fs.existsSync(splashDir)) {
  for (const dir of fs.readdirSync(splashDir).filter((d) => d.startsWith('drawable'))) {
    const f = path.join(splashDir, dir, 'splash.png');
    if (!fs.existsSync(f)) continue;
    const b = fs.readFileSync(f);
    const wh = [b.readUInt32BE(16), b.readUInt32BE(20)];
    jobs.push([path.relative(ROOT, f), dir.includes('-night') ? splash(...wh, PAPER_DARK) : null, wh]);
  }
}

// 투명 채널 없는 RGB PNG (App Store 는 아이콘에 투명 채널이 있으면 받지 않는다)
function rgbPng(w, h, rgba) {
  const zlib = require('zlib');
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3, o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = rgba[i]; raw[o + 1] = rgba[i + 1]; raw[o + 2] = rgba[i + 2];
    }
  }
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [out, src, size, mode] of jobs) {
    const file = path.join(ROOT, out);
    if (!fs.existsSync(path.dirname(file))) continue;
    if (!size) { fs.writeFileSync(file, src + '\n'); continue; }
    const [w, h] = Array.isArray(size) ? size : [size, size];
    const body = src ? (/^<svg[^>]* width=/.test(src) ? src : src.replace('<svg ', `<svg width="${w}" height="${h}" `)) : splash(w, h);
    if (mode === 'opaque') {
      const rgba = await page.evaluate(async ({ body, w, h }) => {
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(body);
        await img.decode();
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h);
        // 큰 그림(2732²)도 넘길 수 있게 RGB 만 골라 base64 로
        const d = g.getImageData(0, 0, w, h).data;
        const rgb = new Uint8Array(w * h * 3);
        for (let i = 0, o = 0; i < d.length; i += 4) { rgb[o++] = d[i]; rgb[o++] = d[i + 1]; rgb[o++] = d[i + 2]; }
        let bin = '';
        for (let i = 0; i < rgb.length; i += 0x8000) bin += String.fromCharCode.apply(null, rgb.subarray(i, i + 0x8000));
        return btoa(bin);
      }, { body: body.includes('xmlns') ? body : body.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '), w, h });
      fs.writeFileSync(file, rgbPng(w, h, Buffer.from(rgba, 'base64')));
      console.log(out, `${w}x${h} (RGB)`);
      continue;
    }
    await page.setViewportSize({ width: w, height: h });
    await page.setContent(`<html><body style="margin:0;background:transparent">${body}</body></html>`);
    fs.writeFileSync(file, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } }));
    console.log(out, `${w}x${h}`);
  }
  await browser.close();
})();
