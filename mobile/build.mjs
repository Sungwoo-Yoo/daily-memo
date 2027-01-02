// 휴대폰 앱 묶기: 데스크톱 화면(../src)을 www/ 로 복사하고, window.api(휴대폰용)를 mobile.js 로 묶는다
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');
const OUT = path.join(here, process.argv.includes('--web') ? 'www-web' : 'www');
const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
const shim = (f) => path.join(here, 'src', 'shims', f);
const dev = process.argv.includes('--dev');
// --web: 서버의 /app/ 에서 쓰는 구독자용 웹 버전 (www-web/)
const WEB = process.argv.includes('--web');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 1) 화면 파일 복사 (빠른 메모 창은 휴대폰에 없다)
for (const f of ['app.js', 'styles.css']) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
for (const d of ['js', 'vendor']) fs.cpSync(path.join(SRC, d), path.join(OUT, d), { recursive: true });
fs.copyFileSync(path.join(here, 'src', 'mobile.css'), path.join(OUT, 'mobile.css'));
fs.copyFileSync(path.join(here, 'src', 'first-theme.js'), path.join(OUT, 'first-theme.js'));
fs.cpSync(path.join(here, 'src', 'fonts'), path.join(OUT, 'fonts'), { recursive: true }); // 큰 날짜 숫자
if (WEB) {
  fs.copyFileSync(path.join(here, 'src', 'web.css'), path.join(OUT, 'web.css'));
  fs.copyFileSync(path.join(here, 'src', 'sw.js'), path.join(OUT, 'sw.js'));
  // 탭 아이콘, 휴대폰 "홈 화면에 추가" 아이콘
  fs.copyFileSync(path.join(here, '..', 'build', 'logo.svg'), path.join(OUT, 'logo.svg'));
  fs.copyFileSync(path.join(here, 'src', 'apple-touch-icon.png'), path.join(OUT, 'apple-touch-icon.png'));
}

// 2) index.html: 휴대폰 화면 설정, 클라우드 연결 허용, mobile.js 를 맨 먼저
let html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const csp =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: wss: http: ws:";
html = html.replace(/<meta http-equiv="Content-Security-Policy"[\s\S]*?\/>/, `<meta http-equiv="Content-Security-Policy" content="${csp}" />`);
if (!html.includes(csp)) throw new Error('index.html 의 CSP 를 찾지 못했어요');
html = html.replace(
  '<meta charset="UTF-8" />',
  '<meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content" />'
);
html = html.replace('<link rel="stylesheet" href="styles.css" />', '<link rel="stylesheet" href="styles.css" />\n  <link rel="stylesheet" href="mobile.css" />');
// 웹 주소를 메신저에 보냈을 때 로고가 보이게 (그림은 소개 사이트의 것)
const OG = `
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Daily Memo" />
  <meta property="og:title" content="Daily Memo 웹" />
  <meta property="og:description" content="브라우저에서 바로 쓰는 메모장" />
  <meta property="og:image" content="https://dailymemo.org/img/og.png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />`;
const ICONS = `
  <link rel="icon" href="logo.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="apple-touch-icon.png" />
  <meta name="apple-mobile-web-app-title" content="Daily Memo 웹" />`;
if (WEB) {
  // 웹: 보안 정책(CSP)은 서버의 Caddy 가 헤더로 보낸다 (이미지 저장소 주소를 서버 설정에서 넣어야 해서)
  html = html.replace(`<meta http-equiv="Content-Security-Policy" content="${csp}" />`, '');
  if (html.includes('Content-Security-Policy')) throw new Error('웹 빌드에서 CSP meta 를 빼지 못했어요');
  html = html.replace('<link rel="stylesheet" href="mobile.css" />', '<link rel="stylesheet" href="mobile.css" />\n  <link rel="stylesheet" href="web.css" />');
  html = html.replace('<title>Daily Memo</title>', '<title>Daily Memo 웹</title>\n  <meta name="robots" content="noindex" />' + ICONS + OG);
}
const firstScript = html.indexOf('<script');
if (firstScript < 0) throw new Error('index.html 에 script 가 없어요');
html = html.slice(0, firstScript) + '<script src="mobile.js"></script>\n' + html.slice(firstScript);
// 밝기는 화면을 그리기 전에 (head 의 맨 앞쪽)
html = html.replace('<link rel="stylesheet" href="styles.css" />', '<script src="first-theme.js"></script>\n  <link rel="stylesheet" href="styles.css" />');
if (!html.includes('first-theme.js')) throw new Error('index.html 에 styles.css 가 없어요');
// 앱: 시작 그림의 빈 종이를 이어받아 글줄이 써지는 화면 (src/launch.js 가 치운다)
if (!WEB) {
  const { mark } = createRequire(import.meta.url)('../build/launch-mark.cjs');
  const v = { front: 'var(--launch-front)', back: 'var(--launch-back)', line: 'var(--launch-line)' };
  html = html.replace('<body>', () => `<body>\n<div id="launch" aria-hidden="true">${mark(v, true)}</div>`);
  if (!html.includes('id="launch"')) throw new Error('index.html 에 <body> 가 없어요');
}
// CI 의 iOS 시뮬레이터 시험용 묶음에만 (test/ios-selftest.js)
if (process.env.DM_SELFTEST) {
  fs.writeFileSync(path.join(OUT, 'selftest.js'), ['md-views.cjs', 'phone-tour.cjs', 'ios-selftest.js'].map((f) => fs.readFileSync(path.join(here, 'test', f), 'utf8')).join('\n'));
  html = html.replace('</body>', '<script src="selftest.js"></script>\n</body>');
  if (!html.includes('selftest.js')) throw new Error('index.html 에 </body> 가 없어요');
}
fs.writeFileSync(path.join(OUT, 'index.html'), html);

// 3) mobile.js: lib/*.js(데스크톱과 같은 저장·동기화 코드)를 Node 대신 휴대폰 기능으로 돌린다
await build({
  entryPoints: [path.join(here, 'src', 'main.js')],
  outfile: path.join(OUT, 'mobile.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome100', 'safari15'],
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  legalComments: 'none',
  nodePaths: [path.join(here, 'node_modules'), path.join(here, '..', 'node_modules')],
  alias: {
    fs: shim('fs.js'),
    crypto: shim('crypto.js'),
    os: shim('os.js'),
    process: shim('process.js'),
    path: 'path-browserify',
    events: 'events',
    buffer: 'buffer',
  },
  inject: [shim('globals.js')],
  define: { __APP_VERSION__: JSON.stringify(pkg.version), __WEB__: JSON.stringify(WEB), __STORE__: JSON.stringify(!WEB && process.env.DM_STORE === '1'), global: 'globalThis' },
  logLevel: 'warning',
});
console.log(WEB ? 'www-web/ 준비 완료' : 'www/ 준비 완료', (fs.statSync(path.join(OUT, 'mobile.js')).size / 1024).toFixed(0) + 'KB');
