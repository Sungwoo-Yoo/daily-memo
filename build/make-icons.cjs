// 로고(build/logo.svg 의 그림)로 데스크톱·안드로이드 아이콘을 다시 만든다.
// 실행: node build/make-icons.cjs  (playwright 의 chromium 이 필요)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const BRAND = '#d0542a', SOFT = '#f2c9b6', PAPER = '#fbfaf7';
// 64x64 칸 안의 그림 (배경 제외): 뒤로 비스듬한 장, 귀 접힌 앞장, 글줄 셋
const ART = `
  <rect x="20" y="15" width="30" height="38" rx="3" fill="${SOFT}" transform="rotate(8 35 34)"/>
  <path d="M18 13h17l9 9v28a3 3 0 0 1-3 3H18a3 3 0 0 1-3-3V16a3 3 0 0 1 3-3z" fill="${PAPER}"/>
  <path d="M35 13v6a3 3 0 0 0 3 3h6" fill="${SOFT}"/>
  <path d="M21 30h14M21 36h17M21 42h10" stroke="${BRAND}" stroke-width="3" stroke-linecap="round" fill="none"/>`;
// 그림을 가운데로 (그림 중심 ≈ 33.5, 34)
const centered = (s) => `<g transform="translate(32 32) scale(${s}) translate(-33.5 -34)">${ART}</g>`;
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;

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
const splash = (w, h) => {
  const s = Math.min(w, h) * 0.3;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${PAPER}"/>
    <svg x="${(w - s) / 2}" y="${(h - s) / 2}" width="${s}" height="${s}" viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="${BRAND}"/>${centered(1)}</svg></svg>`;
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
const splashDir = path.join(ROOT, RES);
if (fs.existsSync(splashDir)) {
  for (const dir of fs.readdirSync(splashDir).filter((d) => d.startsWith('drawable'))) {
    const f = path.join(splashDir, dir, 'splash.png');
    if (!fs.existsSync(f)) continue;
    const b = fs.readFileSync(f);
    jobs.push([path.relative(ROOT, f), null, [b.readUInt32BE(16), b.readUInt32BE(20)]]);
  }
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [out, src, size] of jobs) {
    const file = path.join(ROOT, out);
    if (!fs.existsSync(path.dirname(file))) continue;
    if (!size) { fs.writeFileSync(file, src + '\n'); continue; }
    const [w, h] = Array.isArray(size) ? size : [size, size];
    const body = src ? (/^<svg[^>]* width=/.test(src) ? src : src.replace('<svg ', `<svg width="${w}" height="${h}" `)) : splash(w, h);
    await page.setViewportSize({ width: w, height: h });
    await page.setContent(`<html><body style="margin:0;background:transparent">${body}</body></html>`);
    fs.writeFileSync(file, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } }));
    console.log(out, `${w}x${h}`);
  }
  await browser.close();
})();
