// 아이폰 사파리: 창을 열었다 닫은 뒤에도 시계가 있는 줄의 색이 화면과 같은지 (시뮬레이터, 맥에서)
//   node .github/safari/bar.cjs            www/ 를 먼저 만들어 둔다 (node build.mjs)
// 예전 방식(반투명 막)도 같이 돌려 본다: 거기서 색이 남아야 이 시험이 제대로 보고 있는 것이다
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '../../mobile/www');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const T0 = Date.now();
const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(0) + 's', ...a);
const sim = (...a) => {
  const t = Date.now();
  try {
    return execFileSync('xcrun', ['simctl', ...a], { encoding: 'utf8', maxBuffer: 1e8, timeout: a[0] === 'bootstatus' ? 420000 : 90000 });
  } finally {
    if (Date.now() - t > 5000) log('느림:', a[0], a[2] || '', Date.now() - t);
  }
};
const Z = (n) => new Promise((f) => setTimeout(f, n));
const OLD = '<style>body.is-mobile dialog::backdrop{background:rgba(0,0,0,.35)!important}body.is-mobile #app>*{opacity:1!important}</style>';
async function play() {
  const Z = (n) => new Promise((f) => setTimeout(f, n));
  const step = async (n) => { await Z(1200); await fetch('/step?' + n); };
  while (!document.querySelector('#tabs') || !document.querySelector('#note-title').textContent) await Z(200);
  document.querySelector('[data-to=cal]').click();
  // 닫힌 창 안에서 숨김을 떼고 바로 재면 무엇이 나오는지 (예전에 설정 줄이 사라진 까닭)
  const f = document.querySelector('#settings fieldset[data-tab="todo"]');
  const see = () => getComputedStyle(f).display;
  const a = [see()];
  f.classList.add('off'); a.push(see());
  f.classList.remove('off'); a.push(see());
  await fetch('/note?' + a.join());
  await step('before');
  for (const n of [1, 2]) {
    document.querySelector('#pg-cal .pg-head h1 button').click();
    await step('open' + n);
    document.querySelector('#month-dlg .dialog-actions button').click();
    await step('closed' + n);
  }
  await fetch('/step?end');
}
function color(png, fx, fy) {
  const bmp = png.replace('.png', '.bmp');
  execFileSync('sips', ['-s', 'format', 'bmp', png, '--out', bmp], { stdio: 'ignore' });
  const b = fs.readFileSync(bmp);
  const w = b.readInt32LE(18), h = b.readInt32LE(22), bits = b.readUInt16LE(28);
  const H = Math.abs(h), x = Math.round(w * fx), y = Math.round(H * fy);
  const at = b.readUInt32LE(10) + (h > 0 ? H - 1 - y : y) * (Math.ceil((w * bits) / 32) * 4) + (x * bits) / 8;
  return [b[at + 2], b[at + 1], b[at]];
}
(async () => {
  let udid = (sim('list', 'devices', 'booted').match(/iPhone.*?\(([0-9A-F-]{36})\)/) || [])[1];
  if (!udid) {
    udid = sim('list', 'devices', 'available').match(/iPhone \d+ Pro \(([0-9A-F-]{36})\)/)[1];
    sim('boot', udid);
    sim('bootstatus', udid);
  }
  const seen = {};
  let run = '', done;
  const srv = http.createServer((q, s) => {
    const u = new URL(q.url, 'http://x');
    if (u.pathname === '/step') {
      const n = u.search.slice(1);
      log(run, n);
      if (n === 'end') done();
      else {
        const f = path.resolve(`bar-${run}-${n}.png`);
        sim('io', udid, 'screenshot', f);
        (seen[run] ||= {})[n] = [color(f, 0.02, 0.008), color(f, 0.02, 0.3)];
      }
      return s.end('ok');
    }
    if (u.pathname === '/note') return log(run, '닫힌 창 안 숨김 떼기:', u.search.slice(1)), s.end('ok');
    // 앱의 보안 설정(CSP)이 글 속 코드를 막으므로 파일로 준다
    if (u.pathname === '/play.js') return s.writeHead(200, { 'Content-Type': TYPES['.js'] }).end(`(${play})()`);
    const f = path.join(root, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
    if (!f.startsWith(root) || !fs.existsSync(f)) return s.writeHead(404).end();
    s.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    if (u.pathname !== '/') return fs.createReadStream(f).pipe(s);
    s.end(fs.readFileSync(f, 'utf8').replace('</body>', `${run.startsWith('old') ? OLD : ''}<script src="/play.js"></script></body>`));
  }).listen(5188, '127.0.0.1');
  const far = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  for (const mode of ['light', 'dark']) {
    sim('ui', udid, 'appearance', mode);
    for (const kind of ['old', 'new']) {
      run = `${kind}-${mode}`;
      const end = new Promise((f) => (done = f));
      // 막 켠 시뮬레이터는 느려서 사파리가 제때 열리지 않을 때가 있다 → 잠시 뒤 다시
      for (let n = 1; ; n++) {
        try {
          sim('openurl', udid, `http://localhost:5188/?${run}`);
          break;
        } catch (e) {
          log('사파리가 안 열림', n);
          if (n === 6) throw e;
          await Z(15000);
        }
      }
      if (!(await Promise.race([end.then(() => true), Z(100000)]))) {
        log(run, '끝나지 않음');
        sim('io', udid, 'screenshot', path.resolve(`bar-${run}-stuck.png`));
      }
    }
  }
  srv.close();
  let bad = 0;
  for (const [k, v] of Object.entries(seen)) {
    const base = v.before[0];
    const worst = Math.max(...['closed1', 'closed2'].map((n) => far(v[n]?.[0] || [999, 999, 999], base)));
    console.log(k, JSON.stringify(v), '닫은 뒤 차이', worst);
    if (k.startsWith('new') && worst > 4) bad++;
  }
  if (Object.keys(seen).length < 4) bad++;
  console.log(bad ? '✗ 시계 줄의 색이 남음' : '✓ 창을 닫으면 시계 줄의 색이 돌아옴');
  process.exit(bad ? 1 : 0);
})();
