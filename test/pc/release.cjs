// 진짜 프로그램 시험: 사람이 하듯 설치하고, 쓰던 버전이 새 버전으로 업데이트되는지 본다. 두 가지로 돌린다
//   node test/pc/release.cjs           발행한 것끼리: 바로 전 버전 → 지금 버전 (릴리스 페이지의 파일 그대로)
//   node test/pc/release.cjs mac-update <98> <99>   서명한 맥 앱끼리: 저절로 받아 설치하는지 (mac-update.yml)
//   node test/pc/release.cjs dist      발행하기 전에: 발행한 지금 버전 → 소스로 만든 설치 파일 (dist/ 를 이 컴퓨터에서 내준다)
// Windows: 설치 → 업데이트(단추) → 잠긴 파일 → 빠진 드라이브 → 업데이트(끌 때) → 모든 사용자용 설치 → 휴대용 → 지우기
// Mac: 받은 앱이 열리는지, 새 버전을 알려 주는지 (서명이 없어 스스로 설치하지는 않는다)
// 이 컴퓨터의 사용자 폴더를 실제로 쓰므로 GitHub 장비처럼 버리는 컴퓨터에서만 돌린다
const { ok, Z, T, Y, run, fs, path, MAC, END, NO_IME_CHECK } = require('./h.cjs');
const { _electron, chromium } = require('playwright');
const { spawn, spawnSync } = require('child_process');
const http = require('http');
if (!process.env.CI) throw new Error('버리는 컴퓨터(CI)에서만 돌리세요');
const WIN = process.platform === 'win32';
const REPO = 'Sungwoo-Yoo/daily-memo';
const PAIR = process.argv[2] === 'mac-update' ? process.argv.slice(3).map((d) => path.resolve(d)) : null;
const DIST = PAIR ? PAIR[1] : process.argv[2] ? path.resolve(process.argv[2]) : '';
const OUT = process.env.SHOTS || T('shots');
fs.mkdirSync(OUT, { recursive: true });

const headers = process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}` } : {};
async function get(url, file) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: file ? {} : headers });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      if (!file) return r.json();
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      return file;
    } catch (e) {
      if (i >= 4) throw e;
      await Z(i * 3000);
    }
  }
}
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...o });
const ps = (s) => sh('powershell', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${s}`]).stdout.trim();
const until = async (f, ms, step = 500) => {
  for (const t = Date.now(); Date.now() - t < ms; await Z(step)) if (await f()) return true;
  return !!(await f());
};
// 화면 전체 찍기 (설치 창 · 물음 창은 앱 화면이 아니라서)
const desk = (name) => {
  const f = path.join(OUT, name + '.jpg');
  if (MAC) sh('screencapture', ['-x', '-t', 'jpg', f], { timeout: 15000, killSignal: 'SIGKILL' });
  else
    ps(
      `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.SystemInformation]::VirtualScreen; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; ` +
        `$g=[Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.X,$b.Y,0,0,$i.Size); $i.Save('${f}',[Drawing.Imaging.ImageFormat]::Jpeg)`,
    );
};

const shot = (w, name) => w.screenshot({ path: path.join(OUT, name + '.jpg'), type: 'jpeg', quality: 80 });

async function open(exe, args = []) {
  return start(exe, args).catch((e) => {
    desk('stuck'); // 무엇에 막혔는지 본다
    throw e;
  });
}
async function start(exe, args) {
  const app = await _electron.launch({ executablePath: exe, args });
  const w = await app.firstWindow();
  w.setDefaultTimeout(15000);
  w.errs = [];
  w.on('pageerror', (e) => w.errs.push(e.message));
  await w.waitForFunction(() => /일|메모/.test(document.querySelector('#note-title')?.textContent || ''));
  if (MAC) await w.evaluate(NO_IME_CHECK);
  await Z(500);
  return { app, w, ver: await app.evaluate(({ app }) => app.getVersion() + (app.isPackaged ? '' : ' (소스)')) };
}
// 우리가 직접 띄우지 않은 프로그램(휴대용, 물음 창을 거쳐 켜진 앱)의 화면에 붙는다
async function attach(port, ms = 60000) {
  let pg = null;
  await until(
    async () => {
      const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 }).catch(() => null);
      pg =
        b &&
        b
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => /index\.html/.test(p.url()));
      if (b && !pg) await b.close().catch(() => {});
      return pg;
    },
    ms,
    1000,
  );
  if (pg) await pg.waitForFunction(() => /일|메모/.test(document.querySelector('#note-title')?.textContent || ''));
  return pg;
}
const text = (w) => w.textContent('#editor');
const has = (w, re) => until(async () => re.test((await text(w)).replace(/\s/g, ' ')), 15000); // 그 글이 보일 때까지
// 글을 쓰고 저장될 때까지 기다린다 (저장하지 못하고 있으면 ms 까지만)
const add = async (w, t, ms = 20000) => {
  await w.click('#editor');
  await w.keyboard.press(END);
  await w.keyboard.type(t);
  await Z(700);
  await until(() => w.evaluate(() => !dirty && !flushing), ms);
};
// 새 버전을 찾아 다 받을 때까지
async function ready(w, want) {
  let st;
  for (let i = 1; i <= 5; i++) {
    st = await w.evaluate(() => api.update.state());
    if (st.state !== want) await w.evaluate(() => void api.update.check());
    await until(async () => {
      st = await w.evaluate(() => api.update.state());
      return st.state === want || st.state === 'error';
    }, 180000);
    if (st.state !== 'error') break;
    console.log('     업데이트를 확인하지 못함 (GitHub 이 잠깐 502 를 낼 때가 있다) → 다시:', st.error);
    await Z(i * 5000);
  }
  return st;
}

async function windows(prev, cur, dir, feed) {
  const setup = (v) => path.join(dir, `DailyMemo-Setup-${v}.exe`);
  const nowOn = feed || Number(cur.split('.')[2]) >= 14; // 1.2.14 부터 업데이트할 때 묻지 않는다
  const MINE = path.join(process.env.LOCALAPPDATA, 'Programs', 'Daily Memo', 'Daily Memo.exe'); // 나만 쓰기
  const ALL = path.join(process.env.ProgramFiles, 'Daily Memo', 'Daily Memo.exe'); // 모든 사용자
  const find = () => [MINE, ALL].find((x) => fs.existsSync(x)) || '';
  const install = (v, ...args) => {
    const t = Date.now();
    const r = sh(setup(v), ['/S', ...args], { timeout: 180000 });
    // 소스로 만든 것을 시험할 때는 새 버전을 이 컴퓨터에서 받게 한다
    if (feed && v === prev && find())
      fs.writeFileSync(path.join(path.dirname(find()), 'resources', 'app-update.yml'), `provider: generic\nurl: ${feed}\nupdaterCacheDirName: daily-memo-updater\n`);
    return `${Math.round((Date.now() - t) / 1000)}초, 끝 ${r.status}`;
  };
  const ver = () => (find() ? ps(`(Get-Item '${find()}').VersionInfo.ProductVersion`).replace(/\.0$/, '') : '없음');
  const procs = () => Number(ps(`@(Get-Process 'Daily Memo' -ErrorAction SilentlyContinue).Count`)) || 0;
  const title = () =>
    ps(`(Get-Process 'Daily Memo' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle }) -join '|'`);
  const kill = async () => {
    sh('taskkill', ['/F', '/T', '/IM', 'Daily Memo.exe']);
    await until(() => !procs(), 10000);
  };

  // 설치 창이 사람을 기다리고 있으면 (다음 · 마침 단추가 켜져 있으면) 찍고 눌러 준다. 몇 번 눌러야 했는지 돌려준다
  const press = () =>
    ps(
      `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h,int i); [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h); ` +
        `[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);'; ` +
        `$p=Get-Process 'DailyMemo-Setup-*' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; ` +
        `if ($p) { $b=[W.U]::GetDlgItem($p.MainWindowHandle,1); if ([W.U]::IsWindowVisible($b) -and [W.U]::IsWindowEnabled($b)) { [void][W.U]::PostMessage($b,0xF5,[IntPtr]::Zero,[IntPtr]::Zero); 'pressed' } else { 'busy' } }`,
    );
  const clicks = async (done, ms = 120000) => {
    let n = 0;
    await until(
      async () => {
        if (await done()) return true;
        const f = `3-wizard-${n + 1}`;
        desk(f);
        if (press() === 'pressed') n++;
        else fs.rmSync(path.join(OUT, f + '.jpg'), { force: true });
        return false;
      },
      ms,
      1000,
    );
    return n;
  };

  // ---------------------------------------------------------------- 설치
  let how = install(prev);
  ok(find() && ver() === prev, `${prev} 설치 (${how})`, [find(), ver()]);
  const exe = find();
  console.log('    ', exe);
  let { app, w, ver: v } = await open(exe);
  ok(v === prev, `${prev} 이 켜짐`, v);
  const notes = (await w.evaluate(() => api.settings.get())).dataDir;
  const file = path.join(notes, 'daily', `${Y()}.html`);
  console.log('    ', notes);
  await add(w, '업데이트 전에 쓴 메모');
  ok(fs.existsSync(file) && /업데이트 전에 쓴 메모/.test(fs.readFileSync(file, 'utf8')), '메모가 저장됨');
  desk('1-prev');

  // ---------------------------------------------------------------- 업데이트: 단추
  let st = await ready(w, 'ready');
  ok(st.state === 'ready' && st.version === cur, `${cur} 을 찾아 다 받음`, st);
  console.log('    ', await w.textContent('#update-text'));
  await shot(w, '2-ready');
  await add(w, ' 누르기 직전에 쓴 글');
  await w.click('#update-go');
  const gone = app.process();
  await until(() => gone.exitCode !== null || gone.signalCode !== null, 20000);
  await Z(1200);
  desk('3-installing');
  const t0 = Date.now();
  const n = await clicks(() => ver() === cur && /Daily Memo/.test(title()));
  ok(ver() === cur, `프로그램이 ${cur} 으로 바뀜 (${Math.round((Date.now() - t0) / 1000)}초)`, ver());
  ok(/Daily Memo/.test(title()), '설치가 끝나면 앱이 다시 켜짐', [procs(), title()]);
  if (nowOn) ok(n === 0, `설치하는 동안 아무것도 묻지 않음 (누른 횟수 ${n})`);
  else console.log(`     1.2.13 까지는 설치 창에서 단추를 눌러야 했다: ${n}번`);
  await Z(3000);
  desk('4-restarted');
  await kill();
  ({ app, w, ver: v } = await open(exe));
  ok(v === cur, `${cur} 이 켜짐`, v);
  ok(await has(w, /업데이트 전에 쓴 메모 누르기 직전에 쓴 글/), '쓰던 메모가 그대로 있음', await text(w));
  await add(w, ' 업데이트한 뒤에 쓴 글');
  ok(/업데이트한 뒤에 쓴 글/.test(fs.readFileSync(file, 'utf8')) && /저장됨/.test(await w.textContent('#save-state')), '이어서 쓰고 저장됨');
  st = await ready(w, 'latest');
  ok(st.state === 'latest', '새 버전에서는 최신이라고 함', st);
  await shot(w, '5-new');
  ok(!w.errs.length, '화면 오류 없음', w.errs);

  // ---------------------------------------------------------------- 다른 프로그램(백신, 원드라이브)이 메모 파일을 잡고 있을 때
  const lock = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${file}','Open','ReadWrite','None'); 'locked'; Start-Sleep 7; $f.Close()`]);
  await new Promise((r) => lock.stdout.once('data', r));
  await add(w, ' 잠긴 동안 쓴 글', 1500);
  const during = await w.textContent('#save-state');
  await shot(w, '6-locked');
  await new Promise((r) => lock.once('exit', r));
  ok(
    await until(() => /잠긴 동안 쓴 글/.test(fs.readFileSync(file, 'utf8')), 30000),
    `다른 프로그램이 파일을 잡고 있어도, 놓으면 저장됨 (그동안: ${during})`,
    fs.readFileSync(file, 'utf8').slice(-200),
  );
  ok(!fs.readdirSync(path.dirname(file)).some((x) => /tmp-/.test(x)), '임시 파일이 남지 않음', fs.readdirSync(path.dirname(file)));
  if (nowOn) ok(/다른 프로그램이 파일을 쓰고 있어요/.test(during), '그동안 까닭을 알아볼 수 있게 알려 줌', during);

  // ---------------------------------------------------------------- 메모 폴더가 있는 드라이브가 빠졌을 때
  const usb = T('usb');
  const cloud = T('cloud');
  sh('subst', ['X:', usb]);
  let r = await w.evaluate((d) => api.settings.set({ dataDir: d, copyData: true }), 'X:\\메모');
  ok(!r.error && fs.existsSync(`X:\\메모\\daily\\${Y()}.html`), '메모 폴더를 외장 드라이브(X:)로 옮김', r.error);
  await w.evaluate((f) => api.settings.set({ sync: { enabled: true, type: 'folder', folder: f, encryption: { enabled: false }, intervalMin: 5 } }), cloud);
  await w.evaluate(() => api.sync.now());
  const remote = () => fs.readdirSync(cloud, { recursive: true }).filter((x) => /\.(html|md)$/.test(x)).length;
  await until(() => remote() > 0, 15000);
  const had = remote();
  await app.close().catch(() => {});
  await kill();
  sh('subst', ['X:', '/D']);
  spawn(exe, ['--remote-debugging-port=9334'], { detached: true, stdio: 'ignore' }).unref();
  await until(() => /Daily Memo/.test(title()), 20000);
  await Z(2500);
  desk('7-no-drive');
  ok(had > 0 && remote() === had, `드라이브가 빠진 채 켜도 동기화한 곳의 메모가 지워지지 않음 (${had} → ${remote()})`);
  sh('subst', ['X:', usb]);
  ps(
    `Add-Type -AssemblyName Microsoft.VisualBasic,System.Windows.Forms; $p=(Get-Process 'Daily Memo' | Where-Object { $_.MainWindowTitle } | Select-Object -First 1).Id; [Microsoft.VisualBasic.Interaction]::AppActivate($p); Start-Sleep -Milliseconds 500; [Windows.Forms.SendKeys]::SendWait('{ENTER}')`,
  );
  const back = await attach(9334, 40000);
  desk('8-drive-back');
  ok(back && (await has(back, /업데이트 전에 쓴 메모/)), '다시 연결하고 "다시 시도" 를 누르면 앱이 열리고 메모가 보임', [procs(), title()]);
  await kill();
  ({ app, w } = await open(exe));
  ok((await has(w, /업데이트 전에 쓴 메모/)) && remote() === had, '드라이브의 메모가 그대로 보임', (await text(w)).slice(0, 120));
  await w.evaluate((d) => api.settings.set({ dataDir: d, sync: { enabled: false } }), notes);
  await app.close().catch(() => {});
  await kill();
  sh('subst', ['X:', '/D']);

  // ---------------------------------------------------------------- 업데이트: 앱을 끌 때
  how = install(prev);
  ok(ver() === prev, `예전 버전을 다시 설치 (${how})`, ver());
  ({ app, w, ver: v } = await open(exe));
  st = await ready(w, 'ready');
  ok(v === prev && st.version === cur, '다시 새 버전을 받음', [v, st]);
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  ok(await until(() => ver() === cur, 90000), `앱을 끄면 저절로 ${cur} 이 설치됨`, ver());
  await Z(4000);
  ok(!procs(), '끈 앱이 저절로 다시 켜지지는 않음', procs());
  ({ app, w, ver: v } = await open(exe));
  ok(v === cur && (await has(w, /업데이트한 뒤에 쓴 글/)), '다시 켜면 새 버전이고 메모도 그대로', v);
  await app.close().catch(() => {});
  await kill();

  // ---------------------------------------------------------------- 모든 사용자용으로 설치한 컴퓨터
  sh(path.join(path.dirname(exe), 'Uninstall Daily Memo.exe'), ['/S'], { timeout: 120000 });
  await until(() => !find(), 60000);
  how = install(prev, '/allusers');
  ok(find() === ALL && ver() === prev, `모든 사용자용으로 설치 (${how})`, [find(), ver()]);
  ({ app, w, ver: v } = await open(ALL));
  st = await ready(w, 'ready');
  await w.click('#update-go');
  const n2 = await clicks(() => ver() === cur && /Daily Memo/.test(title()));
  ok(find() === ALL && ver() === cur, `모든 사용자용 그대로 ${cur} 으로 바뀜 (누른 횟수 ${n2})`, [find(), ver()]);
  if (nowOn) ok(n2 === 0, '여기서도 아무것도 묻지 않음');
  await kill();

  // ---------------------------------------------------------------- 설치 없이 쓰는 파일
  const ud = T('port');
  const port = spawn(path.join(dir, `DailyMemo-Portable-${cur}.exe`), ['--remote-debugging-port=9333', `--user-data-dir=${ud}`], { stdio: 'ignore' });
  const pg = await attach(9333);
  ok(pg, '휴대용 프로그램이 켜짐');
  if (pg) {
    const s = await pg.evaluate(() => api.settings.get());
    ok(s.version === cur && !s.canAutoInstall, '휴대용은 스스로 설치하지 않음', [s.version, s.canAutoInstall]);
    await add(pg, '휴대용에서 쓴 글');
    ok(fs.readFileSync(path.join(s.dataDir, 'daily', `${Y()}.html`), 'utf8').includes('휴대용에서 쓴 글'), '휴대용에서 쓴 메모도 저장됨');
  }
  await kill();
  port.kill();

  // ---------------------------------------------------------------- 지우기
  sh(path.join(path.dirname(find()), 'Uninstall Daily Memo.exe'), ['/S'], { timeout: 120000 });
  ok(await until(() => !find(), 60000), '프로그램을 지움');
  ok(fs.existsSync(file) && /업데이트한 뒤에 쓴 글/.test(fs.readFileSync(file, 'utf8')), '프로그램을 지워도 메모는 남음');
}

async function mac(prev, cur, dir, feed) {
  const nowOn = feed || Number(cur.split('.')[2]) >= 14; // 1.2.14 부터 로그인하지 않으면 키체인을 건드리지 않는다
  const key = (what) => sh('security', [`${what}-generic-password`, '-s', 'Daily Memo Safe Storage'], { timeout: 20000 }).status === 0;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const app1 = (v) => {
    const d = T('app');
    sh('ditto', ['-x', '-k', path.join(dir, `DailyMemo-${v}-mac-${arch}.zip`), d]);
    return path.join(d, 'Daily Memo.app');
  };
  const auto = !feed && Number(prev.split('.')[2]) >= 15; // 서명한 1.2.15 부터 맥도 스스로 바뀐다
  const at = '/Applications/Daily Memo.app';
  let old = app1(prev);
  if (auto) {
    sh('ditto', [old, at]);
    old = at;
  }
  const now = app1(cur);
  for (const a of [old, now]) ok(sh('codesign', ['--verify', '--deep', '--strict', a]).status === 0, '앱 서명이 깨지지 않음');
  let { app, w, ver: v } = await open(path.join(old, 'Contents/MacOS/Daily Memo'));
  ok(v === prev, `${prev} 이 켜짐`, v);
  await add(w, '업데이트 전에 쓴 메모');
  if (auto) {
    const exe = path.join(at, 'Contents/MacOS/Daily Memo');
    const ver = () => sh('defaults', ['read', path.join(at, 'Contents/Info'), 'CFBundleShortVersionString']).stdout.trim();
    const pid = () => sh('pgrep', ['-f', exe]).stdout.trim();
    const st = await ready(w, 'ready');
    ok(st.state === 'ready' && st.version === cur, `${cur} 을 저절로 받아 둠`, st);
    await shot(w, 'mac-1-prev');
    await w.click('#update-go');
    ok(await until(() => ver() === cur, 90000), `단추를 누르면 ${cur} 으로 바뀜`, ver());
    ok(await until(() => !!pid(), 30000), '앱이 저절로 다시 켜짐');
    await Z(4000);
    sh('pkill', ['-f', exe]);
    await until(() => !pid(), 10000);
    ok(sh('codesign', ['--verify', '--deep', '--strict', at]).status === 0, '바뀐 앱의 서명이 온전함');
    ({ app, w, ver: v } = await open(exe));
    ok(v === cur && (await has(w, /업데이트 전에 쓴 메모/)), '바뀐 뒤에도 메모가 그대로', v);
  } else if (!feed) {
    const st = await ready(w, 'available');
    ok(st.state === 'available' && st.version === cur, `${cur} 이 나왔다고 알려 줌`, st);
    console.log('    ', await w.textContent('#update-text'), '/', await w.textContent('#update-go'));
  }
  if (!auto) await shot(w, 'mac-1-prev');
  await app.close();
  // 서명이 없는 앱은 버전마다 다른 앱으로 보여서, 키체인을 열면 맥이 "키체인 암호" 를 묻고 답할 때까지 앱이 멈춘다
  console.log('     예전 버전이 만든 키체인 항목:', key('find') ? '있음' : '없음');
  if (!nowOn) return console.log('     1.2.13 까지는 여기서 암호를 물으며 멈춘다 → 1.2.14 에서 고침');
  const exe = path.join(now, 'Contents/MacOS/Daily Memo');
  ({ app, w, ver: v } = await open(exe));
  ok(v === cur && (await has(w, /업데이트 전에 쓴 메모/)), `${cur} 로 바꿔도 메모가 그대로`, [v, await text(w)]);
  await add(w, ' 바꾼 뒤에 쓴 글');
  ok(/저장됨/.test(await w.textContent('#save-state')), '이어서 쓰고 저장됨');
  const st = await ready(w, 'latest');
  ok(st.state === 'latest', '새 버전에서는 최신이라고 함', st);
  desk('mac-2-new');
  await shot(w, 'mac-3-new');
  ok(!w.errs.length, '화면 오류 없음', w.errs);
  await app.close();
  key('delete');
  ({ app, w } = await open(exe));
  await w.evaluate(() => api.settings.set({ fontSize: 17 }));
  await app.close();
  ok(!key('find'), '로그인하지 않으면 키체인을 건드리지 않음 (암호를 묻지 않는다)');
}

// 서명한 앱끼리: 단추로, 그리고 끄기만 해도 새 버전이 되는지
async function macUpdate() {
  const { port } = new URL(require('./mac-update.config.cjs').publish.url);
  await serve(Number(port));
  const at = '/Applications/Daily Memo.app';
  const exe = path.join(at, 'Contents/MacOS/Daily Memo');
  const ver = () => sh('defaults', ['read', path.join(at, 'Contents/Info'), 'CFBundleShortVersionString']).stdout.trim();
  const pid = () => sh('pgrep', ['-f', exe]).stdout.trim();
  const log = path.join(process.env.HOME, 'Library/Application Support/Daily Memo/logs/update.log');
  const why = () =>
    [
      ver(),
      fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-600) : '기록 없음',
      sh('sh', [
        '-c',
        `tail -n 40 ~/Library/Caches/*.ShipIt/ShipIt_stderr.log; ls -la ~/Library/Caches/*.ShipIt; launchctl list | grep -i shipit; pgrep -fl 'ShipIt|Daily Memo'`,
      ]).stdout,
    ].join('\n');
  const put = async () => {
    sh('pkill', ['-f', exe]);
    await until(() => !pid(), 10000);
    fs.rmSync(at, { recursive: true, force: true });
    const z = fs.readdirSync(PAIR[0]).find((f) => /-x64\.zip$/.test(f));
    ok(sh('ditto', ['-x', '-k', path.join(PAIR[0], z), '/Applications']).status === 0 && ver() === '98.0.0', '98 을 응용 프로그램 폴더에 둠', ver());
  };
  let app, w, st;
  const onQuit = async (wait) => {
    await put();
    ({ app, w } = await open(exe));
    st = await ready(w, 'ready');
    ok(st.state === 'ready', '98 에서 받아 둠', st);
    await Z(wait);
    await app.close();
    const t = Date.now();
    const done = await until(() => ver() === '99.0.0', 180000);
    if (!done) console.log(why());
    ok(done, `받고 ${wait / 1000}초 뒤에 끄기만 해도 새 버전으로 바뀜 (${Math.round((Date.now() - t) / 1000)}초)`);
  };
  await onQuit(20000);
  await put();
  ({ app, w } = await open(exe));
  await add(w, '업데이트 전에 쓴 메모');
  st = await ready(w, 'ready');
  ok(st.state === 'ready' && st.version === '99.0.0', '새 버전을 저절로 받아 둠', st);
  console.log('    ', await w.textContent('#update-text'), '/', await w.textContent('#update-go'));
  await add(w, ' 누르기 직전에 쓴 글');
  await w.click('#update-go');
  ok(await until(() => ver() === '99.0.0', 90000), '단추를 누르면 새 버전으로 바뀜', why());
  ok(await until(() => !!pid(), 30000), '앱이 저절로 다시 켜짐');
  await Z(4000);
  desk('mac-update');
  sh('pkill', ['-f', exe]);
  await until(() => !pid(), 10000);
  ok(sh('codesign', ['--verify', '--deep', '--strict', at]).status === 0, '바뀐 앱의 서명이 온전함');
  ({ app, w } = await open(exe));
  ok(/업데이트 전에 쓴 메모 누르기 직전에 쓴 글/.test((await text(w)).replace(/\s/g, ' ')), '메모가 그대로', await text(w));
  st = await ready(w, 'latest');
  ok(st.state === 'latest', '새 버전에서는 최신이라고 함', st);
  await app.close();

  await onQuit(20000); // 한 번 업데이트한 다음에도
}

// dist/ 의 새 버전을 이 컴퓨터에서 내준다 (릴리스 페이지 대신)
async function serve(port = 0) {
  const srv = http.createServer((q, r) => {
    const f = path.join(DIST, path.basename(decodeURIComponent(q.url.split('?')[0])));
    if (!fs.existsSync(f)) return r.writeHead(404).end();
    const size = fs.statSync(f).size;
    const m = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || '');
    if (!m) return fs.createReadStream(f).pipe(r.writeHead(200, { 'content-length': size }));
    const [a, b] = [+m[1], m[2] ? +m[2] : size - 1];
    fs.createReadStream(f, { start: a, end: b }).pipe(r.writeHead(206, { 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }));
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return `http://127.0.0.1:${srv.address().port}/`;
}

run(async () => {
  if (PAIR) return macUpdate();
  const rel = (await get(`https://api.github.com/repos/${REPO}/releases?per_page=60`)).filter((r) => /^v\d/.test(r.tag_name) && !r.draft && r.assets.length > 5);
  const dir = T('dl');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const names = (v) => (WIN ? [`DailyMemo-Setup-${v}.exe`, `DailyMemo-Portable-${v}.exe`] : [`DailyMemo-${v}-mac-${arch}.zip`]);
  const load = (v) => Promise.all(names(v).map((f) => get(`https://github.com/${REPO}/releases/download/v${v}/${f}`, path.join(dir, f))));
  let [cur, prev] = [rel[0], rel[1]].map((r) => r.tag_name.slice(1));
  let feed = '';
  if (DIST) {
    prev = cur;
    cur = /^version: (.+)$/m.exec(fs.readFileSync(path.join(DIST, MAC ? 'latest-mac.yml' : 'latest.yml'), 'utf8'))[1].trim();
    for (const f of names(cur)) fs.copyFileSync(path.join(DIST, f), path.join(dir, f));
    feed = await serve();
  } else await load(cur);
  await load(prev);
  console.log(`   ${prev} → ${cur}${feed ? ' (소스로 만든 것)' : ''}`);
  await (WIN ? windows : mac)(prev, cur, dir, feed);
}, 16);
