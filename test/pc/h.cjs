// PC 프로그램 시험 도우미 (Windows · Mac · Linux). 소스에서 바로 띄우고, 사람이 하듯 누르고 쓴다
//   npm i --no-save playwright && node test/pc/run.cjs [이름…]
const { _electron } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP = path.resolve(__dirname, '../..');
const MAC = process.platform === 'darwin';
const END = MAC ? 'Meta+ArrowDown' : 'Control+End'; // 글 끝으로
const CMD = MAC ? 'Meta' : 'Control';
const WORD = MAC ? 'Shift+Alt+ArrowLeft' : 'Shift+Control+ArrowLeft'; // 앞 낱말 고르기
// 맥의 앱은 한글이 조합 없이 한 글자씩 들어오면 입력기가 어긋난 것으로 보고 화면을 다시 불러온다 (src/app.js 의 bindImeRecover).
// 시험 도구는 한글을 바로 그렇게 넣으므로 그 기능을 꺼 둔다
const NO_IME_CHECK = () => sessionStorage.setItem('dm-ime-reload-n', '2');
const TMP = fs.realpathSync.native(os.tmpdir()); // 윈도우의 짧은 이름(RUNNER~1), 맥의 /private 을 풀어 둔다

let n = 0;
let bad = 0;
const ok = (c, m, x) => {
  n++;
  if (!c) bad++;
  console.log(c ? '  ✓' : '  ✗', m, c || x === undefined ? '' : JSON.stringify(x).slice(0, 700));
};
const Z = (ms) => new Promise((r) => setTimeout(r, ms));
// 느린 컴퓨터도 있으니 정해 둔 시간이 아니라 될 때까지 기다린다
const until = async (f, ms = 15000) => {
  const go = async () => f();
  for (const t = Date.now(); Date.now() - t < ms; await Z(150)) if (await go().catch(() => false)) return true;
  return false;
};
// 될 때까지 기다렸다가 적는다. 끝내 안 되면 show() 로 그때 모습을 남긴다
const soon = async (f, m, show, ms) => {
  const c = await until(f, ms);
  ok(c, m, c || !show ? undefined : await (async () => show())().catch((e) => e.message));
};
const T = (p) => fs.mkdtempSync(path.join(TMP, 'dm-' + p));

// 앱을 켠다. home 을 주면 그 설정 · 메모로 이어서 켠다
async function start(home = T('h')) {
  // 여러 개를 함께 띄우므로 컴퓨터 전체에서 하나뿐인 빠른 메모 단축키는 끈다
  const set = path.join(home, 'ud', 'settings.json');
  if (!fs.existsSync(set)) {
    fs.mkdirSync(path.dirname(set), { recursive: true });
    fs.writeFileSync(set, JSON.stringify({ quickShortcut: '' }));
  }
  const app = await _electron.launch({
    executablePath: require(path.join(APP, 'node_modules/electron')),
    args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : []), '--user-data-dir=' + path.join(home, 'ud')],
    env: { ...process.env, HOME: MAC ? process.env.HOME : home, LANG: 'ko_KR.UTF-8' },
  });
  const w = await app.firstWindow();
  w.setDefaultTimeout(10000);
  w.errs = [];
  w.on('pageerror', (e) => {
    w.errs.push(e.message);
    console.log('  화면 오류', e.message);
  });
  app.process().stderr.on('data', (d) => /Error|exception/i.test(d) && !/ERROR:|dbus|Gtk|libva/i.test(d) && console.log('  주 프로세스:', String(d).slice(0, 300)));
  await w.waitForFunction(() => /일|메모/.test(document.querySelector('#note-title')?.textContent || ''));
  if (MAC) await w.evaluate(NO_IME_CHECK);
  await Z(300);
  return { app, w, home, notes: (await w.evaluate(() => window.api.settings.get())).dataDir };
}
// 오늘에서 k 일 뒤의 날짜
const Y = (k = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + k);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const end = () => {
  console.log(`${n - bad}/${n}`);
  process.exit(bad ? 1 : 0);
};
// limit 분이 지나면 어디까지 했는지 남기고 끝낸다
const run = (f, limit = 3) => {
  setTimeout(() => {
    ok(false, `${limit}분이 지나도 끝나지 않음`);
    end();
  }, limit * 60000).unref();
  return f()
    .then(end)
    .catch((e) => {
      n++;
      bad++;
      console.log('  ✗ 멈춤', e.stack.slice(0, 900));
      end();
    });
};
module.exports = { start, ok, soon, Z, until, T, Y, run, fs, path, APP, MAC, END, CMD, WORD, NO_IME_CHECK };
