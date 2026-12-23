// 윈도우 설치 화면 그림을 만든다: 왼쪽 세로 그림(처음 · 마지막 화면)과 위쪽 로고(중간 화면).
// 크기 · 형식은 NSIS 가 정한 것: 164x314, 150x57, 24비트 BMP
// 실행: node build/make-installer.cjs <글꼴 폴더 (fonts.css 가 있는 곳: 서버 저장소의 site/fonts)>
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.resolve(process.argv[2] || path.join(__dirname, '../../daily-memo-server/site/fonts'));
const logo = fs.readFileSync(path.join(__dirname, 'logo.svg'), 'utf8');
const mark = logo.replace('fill="#d0542a"/><g', 'fill="none"/><g'); // 주황 바탕 뺀 그림

const base = `*{box-sizing:border-box;margin:0}body{overflow:hidden;word-break:keep-all;font-family:'IBM Plex Sans KR'}
  svg{display:block}h1,b.name{font-family:'Black Han Sans';font-weight:400}`;
const sidebar = `<style>${base}
  body{width:164px;height:314px;background:#c04a22;color:#fff;position:relative}
  .brand{position:absolute;left:12px;top:14px;display:flex;align-items:center;gap:2px}
  .brand svg{width:34px;height:34px}.brand b{font-size:15px;white-space:nowrap}
  h1{position:absolute;left:18px;top:66px;font-size:27px;line-height:1.24}
  .sheet{position:absolute;left:18px;top:196px;width:146px;height:130px;background:#fffefb;color:#23211e;border-radius:6px 0 0 0;padding:11px 0 0 13px;font-size:12px;line-height:23px}
  .sheet i{display:inline-block;width:12px;height:12px;border:1.5px solid #c04a22;border-radius:3px;margin-right:7px;vertical-align:-2px}
  .sheet i.on{background:#c04a22 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2 5l2.5 2.6L8.5 2.5' fill='none' stroke='%23fff' stroke-width='1.8'/%3E%3C/svg%3E") -1px -1px/12px}
  </style><div class="brand">${mark}<b class="name">Daily Memo</b></div>
  <h1>하루 한 장,<br>쓰고 넘기는<br>메모장</h1>
  <div class="sheet"><div><i class="on"></i>오늘 메모와 할 일</div><div><i class="on"></i>날짜별로 모아 보기</div><div><i class="on"></i>기기끼리 동기화</div><div><i class="on"></i>무료로 시작</div></div>`;
const header = `<style>${base}
  body{width:150px;height:57px;background:#fff;color:#23211e;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-right:12px}
  svg{width:32px;height:32px;flex:none}b{font-size:15px;white-space:nowrap}</style>${logo}<b class="name">Daily Memo</b>`;

// 24비트 BMP (아래 줄부터, BGR, 한 줄은 4바이트 단위)
function bmp(w, h, rgba) {
  const row = (w * 3 + 3) & ~3;
  const b = Buffer.alloc(54 + row * h);
  b.write('BM');
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18);
  b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(row * h, 34);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const d = 54 + (h - 1 - y) * row + x * 3;
      b[d] = rgba[s + 2];
      b[d + 1] = rgba[s + 1];
      b[d + 2] = rgba[s];
    }
  }
  return b;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  // 글꼴이 상대 주소라 글꼴 폴더에 있는 것처럼 연다
  await page.goto('file://' + path.join(FONTS, 'fonts.css'));
  const css = fs.readFileSync(path.join(FONTS, 'fonts.css'), 'utf8').replace(/url\((['"]?)([^)'"]+)\1\)/g, (m, q, u) => `url("file://${path.join(FONTS, path.basename(u))}")`);
  for (const [name, html, w, h] of [['installerSidebar', sidebar, 164, 314], ['installerHeader', header, 150, 57]]) {
    const tmp = path.join(require('os').tmpdir(), `dm-${name}.html`);
    fs.writeFileSync(tmp, `<!doctype html><meta charset="utf-8"><style>${css}</style><body>${html}</body>`);
    await page.setViewportSize({ width: w, height: h });
    await page.goto('file://' + tmp);
    await page.evaluate(() => document.fonts.ready);
    if (!(await page.evaluate(() => [...document.fonts].some((f) => f.family.includes('Black Han Sans') && f.status === 'loaded')))) throw new Error('글꼴을 읽지 못했습니다: ' + FONTS);
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: w, height: h } });
    const rgba = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + b64;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      return [...g.getImageData(0, 0, c.width, c.height).data];
    }, png.toString('base64'));
    fs.writeFileSync(path.join(__dirname, name + '.bmp'), bmp(w, h, rgba));
    fs.rmSync(tmp);
    console.log(`build/${name}.bmp ${w}x${h}`);
  }
  await browser.close();
})();
