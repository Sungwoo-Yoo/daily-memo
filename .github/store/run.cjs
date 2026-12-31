// App Store 스크린샷 찍기 (Mac): node run.cjs <App.app> <iphone|ipad> <저장할 폴더>
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');
const [APP, KIND, OUT] = process.argv.slice(2);
const BUNDLE = 'org.dailymemo.app';
// 애플이 받는 가장 큰 화면: iPhone 6.9" 1320×2868, iPad 13" 2064×2752
const WANT = KIND === 'ipad' ? [/^iPad Pro 13/, /^iPad Air 13/] : [/^iPhone \d+ Pro Max$/];
const sim = (...a) => execFileSync('xcrun', ['simctl', ...a], { encoding: 'utf8', timeout: 240000 });
const Z = (ms) => new Promise((r) => setTimeout(r, ms));
let phase = 'seed';
let udid = '';
let done = null;
http
  .createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      if (req.url === '/shot') {
        const f = path.join(OUT, `${KIND}-${b.replace(/[^\w-]/g, '')}.png`);
        try {
          sim('io', udid, 'screenshot', f);
          console.log('찍음', f);
        } catch (e) {
          console.log('못 찍음', f, String(e.message).split('\n')[0]);
        }
      } else if (req.url === '/done') done = b;
      else if (req.url === '/log') console.log('앱', b);
      res.end(req.url === '/phase' ? phase : '');
    });
  })
  .listen(18081, '127.0.0.1');
(async () => {
  const all = Object.entries(JSON.parse(sim('list', 'devices', 'available', '-j')).devices)
    .filter(([rt]) => /iOS/.test(rt))
    .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
    .flatMap(([, ds]) => ds);
  const d = WANT.map((re) => all.find((x) => re.test(x.name))).find(Boolean);
  if (!d) throw new Error('시뮬레이터가 없어요: ' + all.map((x) => x.name).join(', '));
  udid = d.udid;
  console.log(d.name, udid);
  sim('boot', udid);
  sim('bootstatus', udid, '-b');
  // 위쪽 상태 표시줄도 한국어로
  sim('spawn', udid, 'defaults', 'write', 'Apple Global Domain', 'AppleLanguages', '-array', 'ko-KR');
  sim('spawn', udid, 'defaults', 'write', 'Apple Global Domain', 'AppleLocale', '-string', 'ko_KR');
  sim('shutdown', udid);
  sim('boot', udid);
  sim('bootstatus', udid, '-b');
  sim('status_bar', udid, 'override', '--time', '9:41', '--batteryState', 'charged', '--batteryLevel', '100', '--wifiBars', '3', '--cellularMode', 'active', '--cellularBars', '4', '--operatorName', '');
  sim('install', udid, APP);
  for (phase of ['seed', 'shots']) {
    for (let i = 0; i < 3 && !done; i++) {
      try {
        sim('launch', '--terminate-running-process', udid, BUNDLE);
      } catch (e) {
        console.log('다시 켬', String(e.message).split('\n')[0]);
      }
      for (let t = 0; t < 180 && !done; t++) await Z(1000);
    }
    console.log(phase, '→', done);
    if (!done || done.startsWith('error')) process.exit(1);
    done = null;
  }
  sim('shutdown', udid);
  process.exit(0);
})().catch((e) => {
  console.log(e.stack);
  process.exit(1);
});
