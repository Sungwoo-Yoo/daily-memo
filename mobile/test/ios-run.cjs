// iOS 시뮬레이터에서 앱 시험 (CI: .github/workflows/mobile.yml 의 ios 작업, Mac 에서 실행)
//   node test/ios-run.cjs <App.app 경로> [iphone|ipad]   시뮬레이터에 설치 → 켜기 → 끄고 다시 켜기
//   node test/ios-run.cjs --boot iphone ipad              (빌드하는 동안) 시뮬레이터를 미리 켜 둔다
//   node test/ios-run.cjs --web <www 주소>   (개발용) 같은 시험을 브라우저로
// 앱 안의 test/ios-selftest.js 가 시험하고 결과를 여기(:18081)로 보낸다. WebDAV 서버는 :18080
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const WEB = process.argv[2] === '--web';
const BOOT = process.argv[2] === '--boot';
const TARGET = WEB ? process.argv[3] : process.argv[2];
let KIND = (WEB ? process.argv[4] : process.argv[3]) || 'iphone';
const BUNDLE = 'org.dailymemo.app';
const SHOT = `ios-${KIND}.png`;
if (!TARGET && !BOOT) throw new Error('App.app 경로 (또는 --web 주소) 가 필요해요');

const lines = [];
const note = (m) => { lines.push('… ' + m); console.log('…', m); };
const finish = (code, extra = []) => {
  const all = [...lines.filter((l) => !l.startsWith('…')), ...extra];
  const pass = all.filter((l) => l.startsWith('✓')).length;
  const fail = all.filter((l) => !l.startsWith('✓')).length + (code && !all.some((l) => !l.startsWith('✓')) ? 1 : 0);
  console.log(`::${fail ? 'error' : 'notice'} title=ios-${KIND} ${pass} passed ${fail} failed::` + (all.join(' / ') || lines.join(' / ')));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
};
setTimeout(() => { lines.push('✗ 시간 초과 (14분)'); finish(1); }, 14 * 60 * 1000).unref();

// ---------------------------------------------------------------- WebDAV (+ 브라우저 시험이면 CORS 를 붙이는 앞단)
const { v2: webdav } = require('webdav-server');
const um = new webdav.SimpleUserManager();
const user = um.addUser('me', 'pw-secret', false);
const pm = new webdav.SimplePathPrivilegeManager();
pm.setRights(user, '/', ['all']);
const DAV_PORT = WEB ? 18079 : 18080;
const dav = new webdav.WebDAVServer({ port: DAV_PORT, hostname: '127.0.0.1', httpAuthentication: new webdav.HTTPBasicAuthentication(um, 'r'), privilegeManager: pm });
dav.start(() => {});
const cors = (res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', '*');
  res.setHeader('access-control-allow-methods', 'GET,PUT,POST,DELETE,PROPFIND,MKCOL,MOVE,COPY,OPTIONS,HEAD');
  res.setHeader('access-control-expose-headers', '*');
};
if (WEB) {
  http.createServer((req, res) => {
    if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); return res.end(); }
    const up = http.request({ host: '127.0.0.1', port: DAV_PORT, path: req.url, method: req.method, headers: req.headers }, (u) => {
      const h = Object.fromEntries(Object.entries(u.headers).filter(([k]) => !k.startsWith('access-control-') && k !== 'www-authenticate'));
      cors(res);
      res.writeHead(u.statusCode, h);
      u.pipe(res);
    });
    req.pipe(up);
  }).listen(18080, '127.0.0.1');
}

// ---------------------------------------------------------------- 결과 받는 곳
let phase = '1';
let lastLog = 0; // 앱이 마지막으로 소식을 보낸 때
const logs = [];
const waiters = {};
const reports = {};
let udid = '';
http.createServer((req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.url === '/phase') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(phase); }
  if (req.url === '/log' && req.method === 'POST') {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => { res.writeHead(204); res.end(); lastLog = Date.now(); logs.push(b); console.log('  앱', b.slice(0, 300)); });
    return;
  }
  // 앱을 내렸다가 다시 올린다 (홈 화면으로 가는 명령이 없어 다른 앱을 연다)
  if (req.url === '/home' && req.method === 'POST') {
    res.writeHead(204); res.end();
    const open = (id, next) => execFile('xcrun', ['simctl', 'launch', udid, id], { timeout: 60000 }, () => next && setTimeout(next, 4000));
    return open('com.apple.Preferences', () => open(BUNDLE));
  }
  // 앱이 부탁한 순간의 화면 (자판까지 찍힌다)
  if (req.url === '/shot' && req.method === 'POST') {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      try { if (udid) simctl('io', udid, 'screenshot', `ios-${KIND}-${b.replace(/[^\w-]/g, '')}.png`); } catch (e) { console.log('  캡처 실패', String(e.message).split('\n')[0]); }
      res.writeHead(204); res.end();
    });
    return;
  }
  if (req.url === '/report' && req.method === 'POST') {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      res.writeHead(204); res.end();
      try {
        const r = JSON.parse(b);
        reports[r.phase] = r;
        console.log('  보고', r.phase, r.results.join(' | '));
        if (waiters[r.phase]) waiters[r.phase](r);
      } catch (e) { console.log('  잘못된 보고', b.slice(0, 200)); }
    });
    return;
  }
  res.writeHead(404); res.end();
}).listen(18081, '127.0.0.1');
const waitReport = (p, ms) => new Promise((res) => {
  if (reports[p]) return res(reports[p]);
  waiters[p] = res;
  setTimeout(() => res(null), ms);
});

// ---------------------------------------------------------------- 시뮬레이터
const simctl = (...a) => execFileSync('xcrun', ['simctl', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
function pickDevice() {
  const all = JSON.parse(simctl('list', 'devices', 'available', '-j')).devices;
  const list = Object.entries(all)
    .filter(([rt]) => /iOS/.test(rt))
    .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
    .flatMap(([rt, ds]) => ds.map((d) => ({ ...d, rt })));
  // 아이패드는 mini 를 빼고 (세로 744pt 라 휴대폰 화면이 된다) Air → 기본 → Pro 순
  const prefs = KIND === 'ipad'
    ? [/^iPad Air/, /^iPad( \(|$)/, /^iPad Pro/]
    : [/^iPhone \d+$/, /^iPhone \d+ Pro$/, /^iPhone/];
  let d;
  for (const re of prefs) if ((d = list.find((x) => re.test(x.name)))) break;
  if (!d) throw new Error(KIND + ' 시뮬레이터가 없어요');
  return d;
}

(async () => {
  if (BOOT) {
    for (const k of process.argv.slice(3)) {
      KIND = k;
      const d = pickDevice();
      console.log('켜기', d.name, d.udid);
      if (d.state !== 'Booted') simctl('boot', d.udid);
    }
    process.exit(0);
  }
  let r1, r2, r3;
  if (WEB) {
    const { chromium, devices } = require('playwright');
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ ...devices[KIND === 'ipad' ? 'iPad (gen 7)' : 'iPhone 13'] });
    let page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && console.log('  console', m.text()));
    await page.goto(TARGET);
    r1 = await waitReport('1', 120000);
    phase = '2';
    await page.close();
    page = await ctx.newPage();
    await page.goto(TARGET);
    r2 = await waitReport('2', 120000);
    await page.screenshot({ path: SHOT });
    await browser.close();
  } else {
    const d = pickDevice();
    udid = d.udid;
    note(`시뮬레이터 ${d.name} (${d.rt.split('.').pop()})`);
    if (d.state !== 'Booted') simctl('boot', d.udid);
    simctl('bootstatus', d.udid, '-b');
    note('설치');
    simctl('install', d.udid, TARGET);
    // 시뮬레이터에서는 launch 가 성공해도 앱이 실제로 뜨지 않거나, launch 자체가 멈추는 일이 있다:
    // launch 는 60초 안에 끝나야 하고, 90초 동안 앱 소식이 없으면 다시 띄운다 (두 번까지).
    // 첫 실행과 다시 켜기 모두 같은 방법으로.
    const launchUntil = async (key, label, maxMs, args = []) => {
      for (let i = 1; i <= 3; i++) {
        lastLog = 0;
        if (i > 1) { try { simctl('terminate', d.udid, BUNDLE); } catch {} await new Promise((r) => setTimeout(r, 2000)); }
        note(label + (i > 1 ? ` (다시 ${i - 1})` : ''));
        try {
          execFileSync('xcrun', ['simctl', 'launch', d.udid, BUNDLE, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
        } catch (e) {
          // 명령만 멈추고 앱은 뒤늦게 뜨기도 한다 → 바로 포기하지 않고 아래에서 소식을 기다린다
          note('launch 실패/멈춤: ' + String(e.message).split('\n')[0]);
        }
        const quiet = await new Promise((res) => {
          const t0 = Date.now();
          const iv = setInterval(() => {
            if (reports[key]) { clearInterval(iv); res(false); }
            else if (!lastLog && Date.now() - t0 > 90000) { clearInterval(iv); res(true); }
            else if (lastLog && Date.now() - t0 > maxMs) { clearInterval(iv); res(false); }
          }, 500);
        });
        if (!quiet) return reports[key] || null;
      }
      return null;
    };
    r1 = await launchUntil('1', '첫 실행', 6 * 60 * 1000);
    phase = '2';
    await new Promise((r) => setTimeout(r, 1000));
    try { simctl('terminate', d.udid, BUNDLE); } catch {}
    await new Promise((r) => setTimeout(r, 2000));
    r2 = await launchUntil('2', '다시 켜기', 4 * 60 * 1000);
    // 앱 폴더: 설정 파일은 있고, 비밀번호는 어디에도 평문으로 남지 않아야 한다 (키체인은 앱 폴더 밖)
    const box = simctl('get_app_container', d.udid, BUNDLE, 'data').trim();
    const settingsFile = ['Documents', 'Library'].map((p) => path.join(box, p, 'settings.json')).find((f) => fs.existsSync(f));
    const raw = settingsFile ? fs.readFileSync(settingsFile, 'utf8') : '';
    lines.push((raw.includes('"webdav"') && !raw.includes('pw-secret') && !raw.includes('같은비번') ? '✓ ' : '✗ ') + 'settings.json 에 비밀번호 없음 (' + (settingsFile ? path.relative(box, settingsFile) : '파일 없음') + ')');
    let leaked = '';
    try { leaked = execFileSync('grep', ['-rl', '-e', 'pw-secret', '-e', '같은비번', box], { encoding: 'utf8' }).trim(); } catch {}
    lines.push((leaked ? '✗ ' : '✓ ') + '앱 폴더에 비밀번호 평문 없음' + (leaked ? ': ' + leaked : ''));
    // 화면 캡처 (화면이 다 그려지도록 잠깐 기다린 뒤)
    await new Promise((r) => setTimeout(r, 1500));
    try { simctl('io', d.udid, 'screenshot', SHOT); note('캡처 ' + SHOT); } catch (e) { lines.push('✗ 캡처 실패: ' + e.message); }
    // 빠른 메모: 바로가기로 켠 것처럼 입력창을 띄우고, 추가한 글이 오늘 메모에 들어오는지 (SceneDelegate 의 DEBUG 시험용)
    phase = '3';
    try { simctl('terminate', d.udid, BUNDLE); } catch {}
    await new Promise((r) => setTimeout(r, 2000));
    // 입력창 화면: 언제 뜰지 몰라 여러 장 찍는다 (launch 가 멈춰도 찍히게 따로 돌린다)
    require('child_process').spawn('sh', ['-c', 'for i in 1 2 3 4 5 6 7 8; do sleep 6; xcrun simctl io "$0" screenshot "ios-$1-quick$i.png"; done', d.udid, KIND], { stdio: 'ignore' }).unref();
    r3 = await launchUntil('3', '빠른 메모', 3 * 60 * 1000, ['-dmQuickTest', '시뮬레이터 빠른 메모']);
    // 쓰는 도중에 꺼짐: 큰 메모 12개를 쉬지 않고 고치는 중에 끈다 → 켜면 모두 온전하고 같은 판이어야 한다
    if (KIND === 'iphone') {
      const root = settingsFile ? path.dirname(settingsFile) : box;
      let midway = 0, broken = 0;
      for (let k = 0; k < 6; k++) {
        phase = '4';
        try { simctl('terminate', d.udid, BUNDLE); } catch {}
        await new Promise((r) => setTimeout(r, 1000));
        const n = logs.length;
        for (let i = 0; i < 3 && !logs.slice(n).some((l) => l.includes('쓰는 중')); i++) {
          try { execFileSync('xcrun', ['simctl', 'launch', '--terminate-running-process', d.udid, BUNDLE], { stdio: 'ignore', timeout: 60000 }); } catch {}
          for (let t = 0; t < 120 && !logs.slice(n).some((l) => l.includes('쓰는 중')); t++) await new Promise((r) => setTimeout(r, 250));
        }
        await new Promise((r) => setTimeout(r, 2300 + Math.floor(Math.random() * 2500))); // 쉬지 않고 고치면 2초마다 기기에 쓴다
        try { simctl('terminate', d.udid, BUNDLE); } catch {}
        await new Promise((r) => setTimeout(r, 700));
        if (fs.readdirSync(root).some((f) => f.startsWith('.fslog'))) midway++;
        const raw = fs.readdirSync(path.join(root, 'notes', 'pinned')).filter((f) => f.startsWith('kill')).map((f) => fs.readFileSync(path.join(root, 'notes', 'pinned', f), 'utf8'));
        if (raw.some((t) => { const m = /V(\d+)_[^_]*_E(\d+)/.exec(t); return !m || m[1] !== m[2]; })) broken++;
      }
      phase = '5';
      const r5 = await launchUntil('5', '꺼진 뒤 확인', 2 * 60 * 1000);
      const seen = logs.filter((l) => l.includes('꺼진 뒤 ')).map((l) => l.split('꺼진 뒤 ')[1].trim());
      while (seen[0] === '없음') seen.shift(); // 처음 켰을 때
      lines.push((r5 && seen.length >= 6 && seen.every((x) => /^\d+$/.test(x)) ? '✓ ' : '✗ ') + `쓰는 도중에 꺼져도 메모가 온전함: 6번 중 쓰는 도중 ${midway}번, 반쪽 파일이 남은 것 ${broken}번 → ` + seen.map((x) => (/^\d+$/.test(x) ? `${x % 1000}번째` : x)).join(' · '));
      phase = '3';
    }
    // 소셜 로그인: 앱 밖의 사파리에서 열리고, 거기 가 있는 사이 앱이 꺼져도 켜면 이어진다
    if (KIND === 'iphone') {
      const login = require('./fake-login.cjs')(18082);
      phase = 'login';
      try { simctl('terminate', d.udid, BUNDLE); } catch {}
      await new Promise((r) => setTimeout(r, 2000));
      await launchUntil('login', '브라우저로 로그인', 60 * 1000);
      for (let i = 0; i < 60 && !login.start; i++) await new Promise((r) => setTimeout(r, 500));
      const ua = login.start ? login.start.ua : '';
      lines.push((/Version\/[\d.]+ .*Safari\//.test(ua) ? '✓ ' : '✗ ') + `소셜 로그인은 앱 밖의 사파리에서 열림 (${(/Version\/[\d.]+/.exec(ua) || [ua || '열리지 않음'])[0]}, 앱이 물은 횟수 ${login.polls})`);
      await new Promise((r) => setTimeout(r, 4000));
      try { simctl('io', d.udid, 'screenshot', 'ios-iphone-login1.png'); } catch {}
      try { simctl('terminate', d.udid, BUNDLE); } catch {}
      login.done = true;
      phase = 'login2';
      await new Promise((r) => setTimeout(r, 1500));
      const r = await launchUntil('login2', '로그인하고 돌아옴', 90 * 1000);
      lines.push(...(r ? r.results : ['✗ 로그인하고 돌아온 뒤 보고가 오지 않음']));
      login.server.close();
      phase = '3';
    }
    // 진짜 자판을 띄워 본다 (아이패드는 앱이 스스로 눕힐 수 없어 세로만)
    for (const [key, label, args] of [['kb', '자판', []], ['kbl', '자판 (가로)', ['-dmLandscape', 'YES']]].slice(0, KIND === 'iphone' ? 2 : 1)) {
      phase = key;
      try { simctl('terminate', d.udid, BUNDLE); } catch {}
      await new Promise((r) => setTimeout(r, 2000));
      const r = await launchUntil(key, label, 6 * 60 * 1000, args); // 느린 장비에서는 3분을 넘긴다
      lines.push(...(r ? r.results : [`✗ ${label}: 보고가 오지 않음`]));
    }
    phase = '3';
    // 어두운 화면으로 켤 때 흰 화면이 끼지 않는지: 켜기 전부터 녹화해서 바뀐 장면마다 평균 밝기를 본다
    // (screenshot 은 launch 가 끝난 뒤에야 찍혀 켜지는 순간을 놓친다. 밝은 바탕은 약 250, 어두운 바탕은 약 30)
    if (KIND === 'iphone') {
      let frames = [];
      let why = '';
      try {
        try { simctl('terminate', d.udid, BUNDLE); } catch {}
        simctl('ui', d.udid, 'appearance', 'dark');
        await new Promise((r) => setTimeout(r, 4000));
        const rec = require('child_process').spawn('xcrun', ['simctl', 'io', d.udid, 'recordVideo', '--codec', 'h264', '--force', 'dark.mp4'], { stdio: 'ignore' });
        const done = new Promise((r) => rec.on('exit', r));
        await new Promise((r) => setTimeout(r, 4000));
        delete reports['3'];
        execFileSync('xcrun', ['simctl', 'launch', d.udid, BUNDLE], { stdio: 'ignore', timeout: 90000 });
        // 메모 화면이 다 뜰 때까지 (앱이 소식을 보낼 때까지) 녹화한다
        if (!(await waitReport('3', 60000))) why = ' 앱이 다 켜지지 않음';
        await new Promise((r) => setTimeout(r, 1500));
        rec.kill('SIGINT');
        await Promise.race([done, new Promise((r) => setTimeout(r, 20000))]);
        const out = execFileSync('swift', [path.join(__dirname, 'ios-frames.swift'), 'dark.mp4', 'ios-dark'], { encoding: 'utf8', timeout: 180000 });
        frames = out.trim().split('\n').map((l) => l.split(' ').map(Number)).filter((x) => x.length === 4);
      } catch (e) { why = ' ' + String(e.stderr || e.message).split('\n').slice(0, 3).join(' | '); }
      const white = frames.filter(([, ...rgb]) => Math.min(...rgb) > 200);
      const mark = frames.some(([, ...rgb]) => Math.max(...rgb) - 26 < 14 && Math.min(...rgb) > 24); // 어두운 바탕에 심볼만
      lines.push((frames.length > 2 && !white.length && mark && !why ? '✓ ' : '✗ ') + `어두운 화면으로 켤 때 흰 화면 없음 (장면 ${frames.length}개, 시작 화면 ${mark ? '보임' : '못 찾음'}: ${frames.slice(0, 40).map((x) => x[0] + 's=' + Math.round((x[1] + x[2] + x[3]) / 3)).join(' ')})${why}`);
    }
    if (!r1 || !r2 || !r3) {
      try {
        const log = execFileSync('xcrun', ['simctl', 'spawn', d.udid, 'log', 'show', '--last', '10m', '--style', 'compact', '--predicate', 'process == "App"'], { encoding: 'utf8', maxBuffer: 64 << 20 });
        console.log(log.split('\n').slice(-80).join('\n'));
      } catch {}
    }
  }
  lines.unshift(...(r1 ? r1.results : ['✗ 첫 실행 보고가 오지 않음']));
  lines.splice(r1 ? r1.results.length : 1, 0, ...(r2 ? r2.results : ['✗ 다시 켠 뒤 보고가 오지 않음']));
  if (!WEB) lines.push(...(r3 ? r3.results : ['✗ 빠른 메모 보고가 오지 않음']));
  finish(0);
})().catch((e) => { lines.push('✗ ' + (e.stack || e.message).split('\n').slice(0, 3).join(' | ')); finish(1); });
