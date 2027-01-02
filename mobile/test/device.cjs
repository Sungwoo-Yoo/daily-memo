// Android 에뮬레이터에서 실제 APK 시험 (CI: .github/workflows/mobile.yml)
//  - 앱이 뜨고 window.api 가 동작하는지, 메모가 기기 저장소에 남는지
//  - 기기 HTTP(NativePlugin.request)로 WebDAV 동기화 (PROPFIND/MKCOL), 보안 저장소
// 결과는 GitHub 주석(::notice / ::error)으로도 남긴다
const { _android: android } = require('playwright');
const fs = require('fs');
const DAV = process.env.DAV_URL || 'http://10.0.2.2:18080/';
let pass = 0, fail = 0;
const results = [];
// 어디서 멈췄는지 알 수 있게: 18분이 넘으면 지금까지 결과를 남기고 끝낸다
const step = (m) => { results.push('… ' + m); console.log('…', m); };
setTimeout(() => {
  for (const line of results) console.log((line.startsWith('✗') ? '::error title=device::' : '::notice title=device::') + line);
  console.log('::error title=device::시간 초과 (18분)');
  process.exit(1);
}, 18 * 60 * 1000).unref();
const ok = (c, m) => {
  results.push((c ? '✓ ' : '✗ ') + m);
  if (c) pass++; else fail++;
  console.log(c ? '  ✓' : '  ✗', m);
};

(async () => {
  step('기기 찾기');
  const [device] = await android.devices();
  if (!device) throw new Error('기기 없음');
  console.log('기기', device.model(), device.serial());
  // 에뮬레이터가 막 켜졌을 때 WebView 를 못 찾고 멈추는 일이 있어, 앱을 다시 띄우며 세 번까지
  const connect = async (label) => {
    for (let i = 1; i <= 3; i++) {
      step(`${label} (${i})`);
      const pid = (await device.shell('pidof org.dailymemo.app').catch(() => '')).toString().trim();
      console.log('  앱 pid', pid || '없음');
      // 찾은 뒤 page() 에서 끝없이 멈춘 적도 있어 둘을 함께 기다린다
      const p = await Promise.race([
        device.webView({ pkg: 'org.dailymemo.app' }, { timeout: 60000 }).then((wv) => wv.page()).catch(() => null),
        new Promise((r) => setTimeout(() => r(null), 70000)),
      ]);
      if (p) return p;
      await device.shell('am force-stop org.dailymemo.app');
      await new Promise((r) => setTimeout(r, 2000));
      await device.shell('am start -n org.dailymemo.app/.MainActivity');
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error(label + ': WebView 를 찾지 못함');
  };
  const page = await connect('WebView 연결');
  page.on('pageerror', (e) => results.push('pageerror: ' + e.message));
  await page.waitForSelector('#note-title', { state: 'attached', timeout: 60000 });
  await page.waitForFunction(() => /일/.test(document.querySelector('#note-title').textContent), null, { timeout: 60000 });

  ok(await page.evaluate(() => window.api.platform === 'android' && document.body.classList.contains('is-mobile')), '앱 시작 (android)');
  // 상태 표시줄 · 하단 버튼 영역과 겹치지 않는지 (앱이 여백을 주거나, 기기가 WebView 를 줄여 주거나)
  const sa = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('#app'));
    return { top: parseFloat(cs.paddingTop), bottom: parseFloat(cs.paddingBottom), varTop: getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-top'), screenH: screen.height, innerH: innerHeight };
  });
  ok(sa.top >= 20 || sa.screenH - sa.innerH >= 20, '상태 표시줄과 겹치지 않음 ' + JSON.stringify(sa));
  ok(await page.evaluate(() => !!window.MEMO_ASSET_BASE && window.MEMO_ASSET_BASE.includes('_capacitor_file_')), '이미지 주소: ' + (await page.evaluate(() => window.MEMO_ASSET_BASE)));

  // 메모 저장 → 앱 껐다 켜기
  await page.evaluate(() => { const e = document.querySelector('#editor'); e.focus(); document.execCommand('insertText', false, '에뮬레이터에서 쓴 메모'); });
  await page.waitForTimeout(1500);
  ok(/저장됨/.test(await page.textContent('#save-state')), '자동 저장');

  // 이미지 저장 → 화면에서 실제로 보이는지 (기기 파일 주소)
  const name = await page.evaluate(async () => {
    const c = new OffscreenCanvas(40, 30); const g = c.getContext('2d'); g.fillStyle = '#d0542a'; g.fillRect(0, 0, 40, 30);
    const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    return window.api.saveAsset(b, 'png');
  });
  const loaded = await page.evaluate((n) => new Promise((res) => { const i = new Image(); i.onload = () => res(i.naturalWidth); i.onerror = () => res(-1); i.src = window.MEMO_ASSET_BASE + n; }), name);
  ok(loaded === 40, '첨부 이미지 표시 (' + loaded + ')');

  // 보안 저장소 + 기기 HTTP 로 WebDAV 동기화
  const cfg = { enabled: true, type: 'webdav', webdav: { url: DAV, username: 'me', password: 'pw-secret' }, encryption: { enabled: true, passphrase: '같은비번' }, intervalMin: 5 };
  const r = await page.evaluate((c) => new Promise((res) => {
    window.api.sync.onStatus((s) => s.state !== 'syncing' && res(s));
    window.api.settings.set({ sync: c });
    setTimeout(() => res({ error: 'timeout' }), 60000);
  }), cfg);
  ok(r && !r.error && r.pushed >= 2, 'WebDAV 동기화 (기기 HTTP) ' + JSON.stringify(r && { pushed: r.pushed, pulled: r.pulled, error: r.error }));
  const t = await page.evaluate(() => window.api.sync.test({ type: 'webdav', webdav: { url: 'http://10.0.2.2:18080/', username: 'me', password: 'wrong' } }));
  ok(t && !t.ok && /인증|401|비밀번호가 맞지/.test(t.error || ''), '틀린 비밀번호는 거절: ' + (t && t.error));

  // 다시 켜기: 메모·설정(보안 저장소의 비밀번호) 유지
  await page.evaluate(() => window.api.sync.now());
  await page.waitForTimeout(1500);
  step('앱 다시 켜기');
  await device.shell('am force-stop org.dailymemo.app');
  // 강제 종료 소식(PACKAGE_RESTARTED)이 다 전해진 다음에 켠다. 막 부팅한 에뮬레이터에서는 20초 넘게 늦기도 하는데,
  // 안드로이드는 그때 이 앱의 알람을 모두 지우므로 아래에서 새로 예약한 알림까지 사라진다
  const waited = Date.now();
  const barrier = await Promise.race([
    device.shell('am wait-for-broadcast-barrier').then((b) => b.toString().trim().split('\n').pop(), (e) => e.message),
    new Promise((r) => setTimeout(() => r('시간 초과'), 120000)),
  ]);
  console.log(`  강제 종료 소식 기다림 ${Date.now() - waited}ms ${barrier.slice(0, 120)}`);
  await new Promise((r) => setTimeout(r, 2000));
  await device.shell('am start -n org.dailymemo.app/.MainActivity');
  let page2 = await connect('WebView 다시 연결');
  const appPid = async () => (await device.shell('pidof org.dailymemo.app').catch(() => '')).toString().trim();
  let pid2 = await appPid();
  await page2.waitForFunction(() => document.querySelector('#editor') && /에뮬레이터에서 쓴 메모/.test(document.querySelector('#editor').textContent), null, { timeout: 60000 }).catch(() => {});
  ok((await page2.textContent('#editor')).includes('에뮬레이터에서 쓴 메모'), '앱을 다시 켜도 메모 유지');
  const s = await page2.evaluate(() => window.api.settings.get());
  ok(s.sync.enabled && s.sync.webdav.password === 'pw-secret' && s.sync.encryption.passphrase === '같은비번', '보안 저장소의 비밀번호 유지');
  const raw = (await device.shell('run-as org.dailymemo.app cat files/settings.json')).toString();
  ok(raw.includes('"webdav"') && !raw.includes('pw-secret') && !raw.includes('같은비번'), 'settings.json 에 비밀번호 없음');
  const prefs = (await device.shell('run-as org.dailymemo.app cat shared_prefs/daily-memo-secure.xml')).toString();
  ok(prefs.length > 50 && !prefs.includes('pw-secret'), '보안 저장소는 암호화되어 있음');
  // 켜자마자 한 동기화: 수정 시각이 그대로라 다시 올리는 것이 없어야 한다
  await page2.waitForFunction(() => window.__dm && window.__dm.syncHistory.length > 0, null, { timeout: 60000 }).catch(() => {});
  const r2 = await page2.evaluate(() => window.__dm.syncHistory[0]);
  ok(r2 && !r2.error && r2.pushed === 0 && r2.pulled === 0, '다시 켠 뒤 동기화: 바뀐 것 없음 ' + JSON.stringify(r2 && { pushed: r2.pushed, pulled: r2.pulled, error: r2.error }));

  step('할 일 알림');
  // 알림 · 정확한 알람 권한은 사람이 누르는 대신 미리 허용해 둔다
  await device.shell('pm grant org.dailymemo.app android.permission.POST_NOTIFICATIONS').catch(() => {});
  await device.shell('appops set org.dailymemo.app SCHEDULE_EXACT_ALARM allow').catch(() => {});
  const setAlarm = () => page2.evaluate(async () => {
    const pad = (n) => String(n).padStart(2, '0');
    const d = new Date(Date.now() + 120000); // 2분 뒤 (분 단위라 1~2분 뒤에 울림)
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const r = await window.api.todos.get();
    const todos = [...(r.ok === false ? [] : r).filter((x) => x.id !== 'alarm-test'), { id: 'alarm-test', text: '에뮬레이터 알림 시험', time, date, done: false, created: Date.now() }];
    await window.api.todos.set(todos);
    await window.api.settings.set({ alarms: true });
    await new Promise((res) => setTimeout(res, 3000));
    const s = await window.api.settings.get();
    return { time, alarms: s.alarms };
  }).catch((e) => ({ error: e.message }));
  let al = await setAlarm();
  // 막 부팅한 에뮬레이터의 구글 서비스가 꺼지면, 거기서 글꼴을 빌려 쓰던 앱도 안드로이드가 함께 끈다 (앱 잘못이 아님)
  // → 기록에 그 까닭이 적혀 있을 때만 앱을 다시 켜고 한 번 더 한다
  if (al.error && page2.isClosed() && /am_kill[^\n]*org\.dailymemo\.app[^\n]*depends on provider com\.google\./.test((await device.shell('logcat -d -b events').catch(() => '')).toString())) {
    console.log('  구글 서비스가 꺼지며 앱도 꺼졌음 → 다시 켜고 한 번 더');
    await device.shell('am start -n org.dailymemo.app/.MainActivity');
    await new Promise((r) => setTimeout(r, 3000));
    page2 = await connect('함께 꺼진 앱 다시 연결');
    await page2.waitForSelector('#note-title', { state: 'attached', timeout: 60000 });
    pid2 = await appPid();
    al = await setAlarm();
  }
  let alarmDump = '';
  // 지난 기록이 아니라 지금 걸려 있는 알람을 본다
  const pendingAlarm = () => /RTC_WAKEUP[^\n]*org\.dailymemo\.app/.test(alarmDump);
  for (let i = 0; i < 15 && !pendingAlarm(); i++) {
    if (i) await new Promise((r) => setTimeout(r, 2000));
    alarmDump = (await device.shell('dumpsys alarm').catch(() => '')).toString();
  }
  ok(al.alarms === true && pendingAlarm(), '할 일 알림 예약 ' + JSON.stringify(al));
  // 예약이 끝난 다음에 앱을 내린다 (에뮬레이터가 느리면 예약 전에 내려가 알림이 안 뜬 적이 있다)
  // 앱을 내려도 그 시간에 알림이 뜨는지
  await device.shell('input keyevent KEYCODE_HOME');
  let shown = false;
  const trail = []; // 예약이 언제 사라졌는지, 그때 앱이 살아 있었는지
  const polls = []; // 실패했을 때 보려고: 알림 목록을 제대로 읽었는지 (adb 가 끊겨도 '안 뜸' 으로 보인다)
  for (let i = 0; i < 30 && !shown; i++) {
    await new Promise((r) => setTimeout(r, 6000));
    const dump = (await device.shell('dumpsys notification --noredact').catch((e) => 'ERR ' + e.message)).toString();
    polls.push(dump.startsWith('ERR') ? dump.slice(0, 60) : dump.length);
    shown = dump.includes('에뮬레이터 알림 시험');
    if (shown) break;
    const [now, pid, alarms] = (await device.shell('date +%T; echo =; pidof org.dailymemo.app; echo =; dumpsys alarm').catch(() => '==')).toString().split('=\n');
    trail.push(`${(now || '').trim()} 앱 ${(pid || '').trim() || '꺼짐'} · 예약 ${/RTC_WAKEUP[^\n]*org\.dailymemo\.app/.test(alarms || '') ? '있음' : '없음'}`);
  }
  const ev = (await device.shell('logcat -d -v time -b system,events').catch(() => '')).toString().split('\n').filter((l) => /dailymemo/.test(l) && /force.?stop|am_kill|am_proc_start|am_proc_died/i.test(l));
  console.log('--- 앱 시작 · 종료\n' + ev.map((l) => l.slice(0, 200)).join('\n'));
  ok(shown, '앱을 내려도 시간에 알림이 뜸');
  if (!shown) {
    const pick = (s, re) => s.split('\n').filter((l) => re.test(l)).slice(-60).map((l) => l.slice(0, 220)).join('\n');
    const sh = async (c) => (await device.shell(c).catch((e) => e.message)).toString();
    const grep = async (c, re) => console.log(`--- ${c}\n` + pick(await sh(c), re));
    console.log('--- 알림 목록 크기 ' + polls.join(' '));
    console.log('--- 시간별\n' + trail.join('\n'));
    // 강제 종료 소식(PACKAGE_RESTARTED)이 늦게 도착하면 그 앱의 알람이 기록 없이 지워진다
    const bc = (await sh('dumpsys activity broadcasts history')).split('\n');
    bc.forEach((l, i) => { if (/PACKAGE_RESTARTED|QUERY_PACKAGE_RESTART|BOOT_COMPLETED/.test(l)) console.log('· ' + bc.slice(i, i + 12).map((x) => x.trim().slice(0, 150)).join(' | ')); });
    const uid = (/(?:userId|appId|uid)=(\d+)/.exec(await sh('dumpsys package org.dailymemo.app')) || [])[1] || '';
    const short = 'u0a' + (Number(uid) - 10000);
    const full = await sh('dumpsys alarm');
    const at = full.search(/Removal history/i);
    console.log(`--- dumpsys alarm 크기 ${full.length} uid ${uid} ${short}`);
    console.log('--- 지워진 알람 기록\n' + (at < 0 ? '없음' : (new RegExp(`\\n    ${short}:\\n[\\s\\S]*?(?=\\n    \\S|\\n\\n)`).exec(full.slice(at)) || ['이 앱의 기록 없음'])[0]));
    await grep('logcat -d -v time -b system,main,events', /dailymemo|AlarmManager|u0a\d+.*alarm|am_(pss|proc|uid|freeze|kill)|TimeDetector|time_zone|setCurrentTime/i);
    console.log('--- uid 로 찾기\n' + pick(full, new RegExp(`${short}|${uid}`)));
    await grep('logcat -d -v time -s AlarmManager NotificationService AndroidRuntime ActivityManager:W BroadcastQueue', /./);
    console.log('--- 예약했을 때\n' + pick(alarmDump, /dailymemo/));
    await grep('dumpsys alarm', /dailymemo/);
    await grep('dumpsys notification --noredact', /dailymemo/);
    await grep('logcat -d -v time', /LocalNotif|Capacitor\/LN|TimedNotif|dailymemo.*(alarm|broadcast|freez|kill|ANR)|(Alarm|ActivityManager|Broadcast).*dailymemo/i);
    await grep('appops get org.dailymemo.app', /./);
    await grep('date', /./);
    await grep('dumpsys activity activities', /ResumedActivity/);
  }
  step('빠른 메모');
  // 앱이 뒤에 있을 때 다른 앱에서 공유 → 입력창 → 추가 → 앱을 올리면 오늘 메모에
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 알림을 기다리는 동안 에뮬레이터의 구글 서비스가 꺼지며 앱까지 함께 꺼진 적이 있다 → 다시 켜서 '뒤에 있는 앱' 으로 만든다
  if (page2.isClosed() || (await appPid()) !== pid2) {
    console.log('  기다리는 사이 앱이 꺼졌음 → 다시 켬');
    await device.shell('am start -n org.dailymemo.app/.MainActivity');
    await sleep(3000);
    page2 = await connect('꺼진 앱 다시 연결');
    await page2.waitForSelector('#note-title', { state: 'attached', timeout: 60000 });
    await sleep(2000);
    await device.shell('input keyevent KEYCODE_HOME');
    await sleep(1000);
  }
  const ui = async () => {
    await device.shell('uiautomator dump /sdcard/u.xml').catch(() => '');
    return (await device.shell('cat /sdcard/u.xml').catch(() => '')).toString();
  };
  const tap = async (id) => {
    for (let i = 0; i < 10; i++) {
      const m = new RegExp(`resource-id="org\\.dailymemo\\.app:id/${id}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(await ui());
      if (m) {
        await device.shell(`input tap ${(+m[1] + +m[3]) / 2 | 0} ${(+m[2] + +m[4]) / 2 | 0}`);
        return true;
      }
      await sleep(1500);
    }
    return false;
  };
  const quick = async (args) => { await device.shell('am start -W ' + args); await sleep(2500); };
  await quick(`-a android.intent.action.SEND -t text/plain --es android.intent.extra.SUBJECT 'QuickTitle' --es android.intent.extra.TEXT 'https://example.com/a?b=1' -n org.dailymemo.app/.QuickMemoActivity`);
  fs.writeFileSync('device-quick.png', await device.screenshot());
  const shareUi = await ui();
  ok(shareUi.includes('QuickTitle') && shareUi.includes('example.com'), '공유한 글이 입력창에');
  ok(await tap('quick_save'), '추가 누름');
  await sleep(1500);
  await device.shell('am start -n org.dailymemo.app/.MainActivity');
  const has = (p, t) => p.waitForFunction((x) => document.querySelector('#editor').textContent.includes(x), t, { timeout: 20000 }).then(() => true, () => false);
  const count = (p, t) => p.evaluate((x) => document.querySelector('#editor').textContent.split(x).length - 1, t);
  ok(await has(page2, '· 안드로이드 QuickTitle'), '뒤에 있던 앱: 오늘 메모에 시각 · 기기와 함께 추가됨');
  // 앱이 꺼져 있을 때: 글자를 직접 입력 → 앱을 켜면 오늘 메모에, 한 번만
  await device.shell('am force-stop org.dailymemo.app');
  await sleep(1500);
  await quick('-a org.dailymemo.app.QUICK -n org.dailymemo.app/.QuickMemoActivity');
  await device.shell('input text ColdQuick');
  await sleep(1000);
  fs.writeFileSync('device-quick2.png', await device.screenshot());
  // IME_ACTION_SEND(4) 이고 IME_FLAG_NO_ENTER_ACTION(0x40000000) 이 없어야 엔터 자리에 보내기가 나온다
  const ime = [...(await device.shell('dumpsys input_method')).toString().matchAll(/imeOptions=0x([0-9a-f]+)/gi)].map((m) => parseInt(m[1], 16)).filter(Boolean);
  ok(ime.some((x) => (x & 0xff) === 4 && !(x & 0x40000000)), '자판의 엔터 자리가 보내기 ' + ime.map((x) => x.toString(16)));
  await device.shell('input keyevent 66');
  await sleep(1500);
  const inbox = (await device.shell('run-as org.dailymemo.app ls no_backup/quick-inbox')).toString();
  ok(/\.json/.test(inbox), '앱을 켜기 전에는 기기에 보관 ' + inbox.trim());
  await device.shell('am start -n org.dailymemo.app/.MainActivity');
  const page3 = await connect('빠른 메모 뒤 WebView 연결');
  await page3.waitForSelector('#note-title', { state: 'attached', timeout: 60000 });
  ok(await has(page3, '· 안드로이드 ColdQuick') && (await count(page3, 'ColdQuick')) === 1 && (await count(page3, 'QuickTitle')) === 1, '꺼져 있던 앱: 켜면 한 번만 추가됨');
  await sleep(1000);
  ok(!/\.json/.test((await device.shell('run-as org.dailymemo.app ls no_backup/quick-inbox')).toString()), '합친 뒤에는 보관함이 빔');
  ok((await device.shell('dumpsys appwidget')).toString().includes('org.dailymemo.app/.QuickWidget') || (await device.shell('dumpsys appwidget')).toString().includes('org.dailymemo.app.QuickWidget'), '위젯 목록에 있음');
  ok((await device.shell('dumpsys shortcut org.dailymemo.app')).toString().includes('id=quick'), '아이콘 길게 누르기 메뉴에 있음');
  await page3.waitForTimeout(1000);

  step('마무리');
  // 위(큰 날짜)·아래(메뉴)가 시스템 막대에 가리지 않는지 눈으로 확인용
  const sb = await page3.evaluate(() => { const r = document.querySelector('#day-head').getBoundingClientRect(); const f = document.querySelector('#tabs'); return { top: r.top, footBottom: f.getBoundingClientRect().bottom, innerH: innerHeight, pad: getComputedStyle(f).paddingBottom }; }).catch(() => null);
  console.log('  날짜와 메뉴', JSON.stringify(sb));
  fs.writeFileSync('device-screenshot.png', await device.screenshot());

  step('자판');
  // 진짜 자판: 켤 때 저절로 올라오지 않고, 로그인 칸 · 단추와 쓰는 줄이 자판 위에 보이고, 단추 · 빈 곳 · 뒤로 가기로 내려간다 (src/ui.js)
  {
    /* global openCloud, clProv:writable, CLOUD_SERVER, pullTodos, renderTodos, todayStr, typing */
    const p = page3;
    const sh = async (c) => (await device.shell(c).catch(() => '')).toString();
    const imeUp = async () => /mInputShown=true/.test(await sh('dumpsys input_method'));
    const ime = async (want) => {
      for (let i = 0; i < 25; i++) {
        if ((await imeUp()) === want) { await sleep(900); return (await imeUp()) === want; }
        await sleep(300);
      }
      return false;
    };
    // 요즘 휴대폰 크기로 (360×780dp). 에뮬레이터의 기본 화면은 320×640 으로 아주 작다
    await sh('wm size 720x1560');
    await sh('wm density 320');
    await p.waitForFunction(() => innerWidth === 360, null, { timeout: 20000 }).catch(() => {});
    await sleep(3000);
    const dpr = await p.evaluate(() => devicePixelRatio);
    // 웹 화면이 기기 화면의 어디에서 시작하는지 (px)
    let off = { x: 0, y: 0 };
    const locate = async () => {
      const m = /class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(await ui());
      if (m) off = { x: +m[1], y: +m[2] };
      return m ? m.slice(1).join() : '못 찾음';
    };
    // 자판이 덮기 시작하는 높이 (웹 화면 기준 CSS px)
    const kbTop = async () => {
      const m = /type=(?:ITYPE_)?ime[^\n]*?frame=\[(-?\d+),(-?\d+)\]\[(\d+),(\d+)\][^\n]*?visible=true/i.exec(await sh('dumpsys window'));
      return m ? Math.round((+m[2] - off.y) / dpr) : -1;
    };
    const boxes = (...sels) => p.evaluate((l) => l.map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { s, t: Math.round(r.top), b: Math.round(r.bottom), x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; }), sels);
    const press = async (sel, dx = 0, dy = 0) => {
      const [r] = await boxes(sel);
      await device.shell(`input tap ${Math.round(off.x + (r.x + dx) * dpr)} ${Math.round(off.y + (r.y + dy) * dpr)}`);
      await sleep(400);
    };
    const kb = () => p.evaluate(() => document.body.className.split(' ').filter((c) => c.startsWith('kb')).join(' '));
    const shot = async (n) => fs.writeFileSync(`device-kb-${n}.png`, await device.screenshot());
    // 이 칸들이 모두 자판 위에 보이는지
    const above = async (label, ...sels) => {
      const top = await kbTop(), l = await boxes(...sels);
      ok(top > 0 && l.every((r) => r.h > 0 && r.t >= -1 && r.b <= top + 1), `${label}: ` + l.map((r) => `${r.s} ${r.t}~${r.b}`).join(', ') + ` · 자판 위 끝 ${top} · 웹 화면 ${await p.evaluate(() => innerHeight)}`);
    };

    const st = await p.evaluate(() => ({ typing: typing(), coarse: matchMedia('(pointer: coarse)').matches, anyFine: matchMedia('(any-pointer: fine)').matches, at: document.activeElement.id }));
    ok(!(await imeUp()) && !st.typing, '켤 때 자판이 올라오지 않음 ' + JSON.stringify(st));
    console.log('  웹 화면 자리', await locate(), 'dpr', dpr);
    // 아래 메뉴를 모두 눌러 본다 (test/phone-tour.cjs)
    for (const [good, text] of await p.evaluate(require('./phone-tour.cjs').phoneTour)) ok(good, text);
    for (const t of ['cal', 'list', 'more', 'today']) {
      await p.evaluate((x) => document.querySelector(`#tabs [data-to="${x}"]`).click(), t);
      await sleep(900);
      if (t !== 'today') await shot('0' + t);
    }
    await p.evaluate(() => document.querySelector('#tabs [data-to="cal"]').click());
    await device.shell('input keyevent KEYCODE_BACK');
    await sleep(900);
    ok(await p.evaluate(() => document.body.dataset.tab === 'today' && !document.hidden), '달력에서 뒤로 가기: 오늘로');
    await p.evaluate(async () => {
      await window.api.todos.set([...Array(12)].map((_, i) => ({ id: 'kb' + i, text: `할 일 ${i + 1}`, done: i % 5 === 4, date: todayStr(), created: Date.now() + i })));
      await pullTodos(window.api.todos.ensure(todayStr()));
      renderTodos();
      // 서버에 묻지 않고 소셜 단추까지 있는 모습으로
      clProv = { server: CLOUD_SERVER, providers: [{ id: 'kakao', name: '카카오' }, { id: 'google', name: 'Google' }, { id: 'apple', name: 'Apple' }], verifyEmail: true };
    });
    await sleep(500);
    const H = await p.evaluate(() => innerHeight);
    // 메모 칸에서 화면에 보이는 높이
    const seen = () => p.evaluate(() => (() => { const r = document.querySelector('#editor-wrap').getBoundingClientRect(), m = document.querySelector('#main').getBoundingClientRect(); return Math.min(r.bottom, m.bottom) - r.top; })());
    const ed0 = await seen();
    ok(ed0 > H * 0.38, `할 일 12개일 때 보이는 메모 자리 ${Math.round(ed0)}/${H}`);
    await shot('1main');

    await p.evaluate(() => openCloud());
    await sleep(1500);
    ok(!(await imeUp()), '로그인 창을 열어도 자판이 저절로 올라오지 않음');
    await shot('2login');
    await press('#cl-email');
    ok(await ime(true), '이메일 칸을 누르면 자판이 올라옴');
    await above('로그인 이메일', '#cl-email', '#cl-pw', '#cl-go');
    await device.shell('input text me@example.com');
    await sleep(500);
    await shot('3email');
    await press('#cl-pw');
    await sleep(900);
    await above('로그인 비밀번호', '#cl-email', '#cl-pw', '#cl-go');
    ok(await p.evaluate(() => document.activeElement.id === 'cl-pw' && document.querySelector('#cl-email').value === 'me@example.com'), '손가락으로 옮겨 간 칸에 입력');
    await shot('4pw');
    await device.shell('input text pw123456');
    // 서버에는 보내지 않는다: 단추가 한 번에 눌리고 적은 것이 그대로 가는지만
    await p.evaluate(() => { window.api.cloud.login = async (x) => { window.__login = x; return { ok: false, error: '시험이라 로그인하지 않아요' }; }; });
    await press('#cl-go');
    await sleep(1500);
    const lg = await p.evaluate(() => window.__login || {});
    ok(lg.email === 'me@example.com' && lg.password === 'pw123456', '자판을 띄운 채 로그인 단추가 한 번에 눌림');
    // 단추를 누르면 안드로이드는 자판을 내리기도 한다 → 그때는 화면 안에 보이는지
    const lg2 = await boxes('#cl-msg', '#cl-go'), lgEnd = (await kbTop()) > 0 ? await kbTop() : await p.evaluate(() => innerHeight);
    ok(lg2.every((r) => r.h > 0 && r.t >= -1 && r.b <= lgEnd + 1), '로그인 안내: ' + lg2.map((r) => `${r.s} ${r.t}~${r.b}`).join(', ') + ` · 보이는 끝 ${lgEnd}`);
    // 가입은 적을 것이 많아 화면보다 길다: 안내 글과 단추는 늘 자판 위에
    await p.evaluate(() => { clSetMode('register'); clMsg('시험 안내 글이에요. 자판 위에 보여야 해요.', true); document.querySelector('#cl-ecode').focus(); });
    await ime(true);
    await sleep(900);
    await above('가입 안내', '#cl-msg', '#cl-go');
    await shot('4signup');
    await p.evaluate(() => { clMsg(''); clSetMode('login'); });
    await press('#cl-pw');
    await ime(true);
    await device.shell('input keyevent KEYCODE_BACK');
    ok((await ime(false)) && (await p.evaluate(() => document.querySelector('#cloud-dlg').open)) && (await kb()) === '', '뒤로 가기: 자판만 내려가고 창은 그대로');
    await device.shell('input keyevent KEYCODE_BACK');
    await sleep(800);
    ok(!(await p.evaluate(() => document.querySelector('#cloud-dlg').open)), '한 번 더 누르면 창이 닫힘');

    const write = async () => {
      const [w] = await boxes('#editor-wrap');
      await press('#editor-wrap', 0, (await seen()) / 2 - w.h / 2); // 보이는 부분의 가운데
      const r = await ime(true);
      return r && /kb-note/.test(await kb());
    };
    ok(await write(), '메모를 누르면 쓰는 화면 ' + (await kb()));
    await p.evaluate(() => {
      const s = getSelection();
      s.selectAllChildren(document.querySelector('#editor'));
      s.collapseToEnd();
      for (let i = 1; i <= 25; i++) document.execCommand(i % 2 ? 'insertText' : 'insertParagraph', false, i % 2 ? `자판 위에서 쓰는 줄 ${i}` : null);
    });
    await device.shell('input text Z');
    await sleep(900);
    await above('쓸 때', '#toolbar', '#btn-kb-hide');
    const caret = async (label) => {
      const c = await p.evaluate(() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(), w = document.querySelector('#editor-wrap').getBoundingClientRect(); return [r.top, r.bottom, w.top, w.bottom].map(Math.round); });
      ok(c[0] >= c[2] - 1 && c[1] <= c[3] + 1 && c[3] <= (await kbTop()) + 1, `${label} ${c[0]}~${c[1]} (칸 ${c[2]}~${c[3]})`);
    };
    await caret('쓰는 줄이 보임');
    await shot('5edit');
    await press('#btn-kb-hide');
    ok((await ime(false)) && (await kb()) === '' && (await p.evaluate(() => innerHeight)) === H, `단추로 자판 내리기 (${await p.evaluate(() => innerHeight)}/${H})`);
    ok(await write(), '다시 누르면 다시 올라옴');
    await press('#dh-day', 0, 0);
    ok((await ime(false)) && (await kb()) === '' && (await p.evaluate(() => document.body.dataset.tab)) === 'today', '날짜를 누르면 자판이 내려감');
    ok(await write(), '또 누르면 또 올라옴');
    await device.shell('input keyevent KEYCODE_BACK');
    ok((await ime(false)) && (await kb()) === '' && /dailymemo/.test((await sh('dumpsys activity activities')).split('\n').find((l) => /ResumedActivity/.test(l)) || ''), '뒤로 가기로도 내려가고 앱은 그대로');

    // 마크다운 메모: 휴대폰에는 편집 · 보기만, 사진은 보기에서
    const { mdOpen, mdLook, mdLine, mdClose, mdGood } = require('./md-views.cjs');
    const mdCheck = async (label) => {
      const views = await p.evaluate(mdOpen), looks = [];
      for (const v of ['edit', 'split', 'preview']) {
        looks.push(await p.evaluate(mdLook, v));
        if (label === '세로') await shot('5md-' + v);
      }
      ok(mdGood(true, views, looks), `마크다운 ${label} (${views}): ` + JSON.stringify(looks));
      // 쓰는 칸의 아래쪽을 누르면 자판이 올라온 뒤에도 그 줄이 보인다
      await p.evaluate(() => document.querySelector('#md-view [data-v="edit"]').click());
      await sleep(500);
      const [box] = await boxes('#md-src');
      await press('#md-src', 0, Math.round(box.h / 2) - 20);
      const up = await ime(true), at = await p.evaluate(mdLine);
      ok(up && at.top >= at.from - 2 && at.bottom <= at.to + 2 && at.to <= (await kbTop()) + 1, `마크다운 ${label}: 누른 줄이 자판 위에 보임 ` + JSON.stringify(at));
      if (label === '세로') await shot('5md-keys');
      await p.evaluate(() => document.activeElement.blur());
      await ime(false);
      await p.evaluate(mdClose);
    };
    await mdCheck('세로');

    // 눕힌 화면
    await p.evaluate(() => document.activeElement.blur());
    await device.shell('settings put system accelerometer_rotation 0');
    await device.shell('settings put system user_rotation 1');
    await p.waitForFunction(() => innerWidth > innerHeight, null, { timeout: 15000 }).catch(() => {});
    await sleep(1500);
    console.log('  눕힌 웹 화면 자리', await locate());
    const L = await p.evaluate(() => ({ w: innerWidth, h: innerHeight, over: document.documentElement.scrollWidth - innerWidth, ed: (() => { const r = document.querySelector('#editor-wrap').getBoundingClientRect(), m = document.querySelector('#main').getBoundingClientRect(); return Math.min(r.bottom, m.bottom) - r.top; })() }));
    ok(L.w > L.h && L.over <= 0 && L.ed > L.h * 0.25, `눕힌 화면: 메모 자리 ${Math.round(L.ed)}/${L.h} (폭 ${L.w})`);
    await shot('6land');
    await mdCheck('눕힘');
    ok(await write(), '눕힌 화면에서 쓰기 ' + (await kb()));
    // 진짜 자판은 눕히면 화면을 거의 다 덮는다 → 그때는 서식 줄을 접는다 (ui.js 의 kb-low)
    const low = (await kbTop()) < 150;
    await above('눕혀서 쓸 때', ...(low ? [] : ['#toolbar']), '#btn-kb-hide');
    const [le] = await boxes('#editor-wrap');
    ok(le.h > 80, `눕혀서 쓰는 칸 ${Math.round(le.h)}${low ? ' (서식 줄 접음)' : ''}`);
    await device.shell('input text Y');
    await sleep(700);
    await caret('눕혀서 쓰는 줄이 보임');
    await shot('7landedit');
    // 눕혀서 로그인: 누른 칸이 자판에도, 로그인 단추에도 가려지지 않는다
    await p.evaluate(() => { document.activeElement.blur(); openCloud(); });
    await ime(false);
    await sleep(1000);
    for (const f of ['#cl-email', '#cl-pw']) {
      await p.evaluate((f) => document.querySelector(f).scrollIntoView({ block: 'center' }), f);
      await sleep(300);
      await press(f);
      await ime(true);
      await above('눕혀서 로그인', f);
      const top = await p.evaluate((f) => { const r = document.querySelector(f).getBoundingClientRect(); return [r.top + 4, r.bottom - 4].map((y) => (document.elementFromPoint(r.left + r.width / 2, y) || {}).id).join(); }, f);
      ok(top === `${f.slice(1)},${f.slice(1)}`, `눕혀서 로그인: ${f} 를 덮는 것 없음 (${top})`);
    }
    await shot('7landlogin');
    await p.evaluate(() => { document.activeElement.blur(); document.querySelector('#cloud-dlg').close(); });
    await ime(false);
    ok(await write(), '눕힌 채 다시 쓰기 ' + (await kb()));
    // 자판을 띄운 채 다시 세우기: 자판이 남아 있으면 쓰는 화면도 그대로여야 한다
    await device.shell('settings put system user_rotation 0');
    await p.waitForFunction(() => innerWidth < innerHeight || innerWidth < 500, null, { timeout: 15000 }).catch(() => {});
    await sleep(2000);
    const still = await imeUp();
    ok((await kb()) === (still ? 'kb kb-note' : ''), `세운 뒤: 자판 ${still ? '있음' : '없음'} · ${(await kb()) || '보통 화면'}`);
    await shot('8back');
    await p.evaluate(() => document.activeElement.blur());
    await ime(false);
    await p.evaluate(() => window.api.todos.set([]));
    await sh('wm size reset');
    await sh('wm density reset');
    await sleep(3000);

    step('다음 날');
    // 내려 두었다가 다음 날 다시 열면 바로 새 날의 메모 (화면의 시계만 하루 앞으로)
    const day = await p.evaluate(() => {
      const D = Date, now = D.now.bind(D);
      window.__off = window.__back = 0;
      window.Date = class Date extends D {
        constructor(...a) { if (a.length) super(...a); else super(now() + window.__off); }
        static now() { return now() + window.__off; }
      };
      // Playwright 가 붙은 화면은 늘 보이는 것으로 쳐서 visibilitychange 가 오지 않는다 → 앱이 알려 주는 것으로
      window.Capacitor.Plugins.App.addListener('pause', () => { window.__off = 864e5; });
      window.Capacitor.Plugins.App.addListener('resume', () => { window.__back = performance.now(); });
      return document.querySelector('#note-title').textContent;
    });
    await device.shell('input keyevent KEYCODE_HOME');
    await sleep(3000);
    await device.shell('am start -n org.dailymemo.app/.MainActivity');
    await p.waitForFunction(() => window.__back > 0, null, { timeout: 20000 }).catch(() => {});
    await sleep(1500);
    const nx = await p.evaluate(() => ({ back: window.__back > 0, title: document.querySelector('#note-title').textContent, rel: document.querySelector('#note-kicker').textContent }));
    ok(nx.back && nx.title !== day && /오늘/.test(nx.rel), `내려 두었다가 다음 날 열면 새 날의 메모: ${nx.back ? '' : '다시 올라온 소식 없음 · '}${day} → ${nx.title} (${nx.rel})`);
  }

  step('첫 화면 밝기');
  // 휴대폰은 어둡게, 앱만 밝게(그 반대도) → 켜는 순간을 녹화해 첫 화면부터 앱의 밝기인지 본다
  const { execFileSync } = require('child_process');
  let pg = page3;
  // Playwright 는 붙은 화면을 늘 '밝게' 로 흉내 낸다 → 끄고 기기의 값을 본다
  const mqDark = async () => {
    await pg.emulateMedia({ colorScheme: null });
    await sleep(500);
    return pg.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
  };
  // 바라는 밝기가 될 때까지 (느린 에뮬레이터에서는 몇 초 걸린다)
  const untilDark = async (want) => {
    let d = !want;
    for (let i = 0; i < 20 && d !== want; i++) d = await mqDark();
    return d;
  };
  for (const [phone, theme] of [['yes', 'light'], ['no', 'dark']]) {
    const label = `휴대폰 ${phone === 'yes' ? '어둡게' : '밝게'} · 앱 ${theme === 'light' ? '밝게' : '어둡게'}`;
    // 사람처럼 해/달 단추로 고른다
    for (let i = 0; i < 3 && (await pg.evaluate(() => window.api.settings.get())).theme !== theme; i++) {
      await pg.evaluate(() => document.querySelector('#btn-theme').click());
      await sleep(500);
    }
    await device.shell(`cmd uimode night ${phone}`);
    await sleep(3000);
    await device.shell('input keyevent KEYCODE_HOME');
    await sleep(1500);
    await device.shell('am force-stop org.dailymemo.app');
    await sleep(3000);
    const rec = device.shell('screenrecord --time-limit 12 --size 360x800 /sdcard/launch.mp4');
    await sleep(2000);
    await device.shell('am start -n org.dailymemo.app/.MainActivity');
    await rec;
    console.log((await device.shell('logcat -d -s DMLaunch')).toString().split('\n').slice(-8).join('\n'));
    const mp4 = `launch-${theme}.mp4`;
    execFileSync('adb', ['pull', '/sdcard/launch.mp4', mp4], { stdio: 'ignore' });
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-vf', 'fps=8,scale=120:-2,tile=16x6', '-frames:v', '1', `device-launch-${theme}.png`]);
    const W = 8, H = 16;
    const px = execFileSync('ffmpeg', ['-v', 'error', '-i', mp4, '-vf', `fps=30,scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 64 << 20 });
    // 화면의 70% 이상이 앱 바탕색이면 앱 화면: 밝은 바탕 250, 어두운 바탕 29
    const kinds = [];
    for (let i = 0; i + W * H <= px.length; i += W * H) {
      const f = px.subarray(i, i + W * H);
      const share = (lo, hi) => f.filter((v) => v >= lo && v <= hi).length / f.length;
      const k = share(236, 255) > 0.7 ? 'light' : share(18, 42) > 0.7 ? 'dark' : '-';
      if (!kinds.length || kinds[kinds.length - 1].k !== k) kinds.push({ k, t: (i / (W * H) / 30).toFixed(2) });
    }
    // 로고가 사라지는 틈: 앱 바탕색 화면인데 가운데(가로 3/8, 세로 1/4)에 주황 로고가 없는 장면
    const cw = 30, ch = 40;
    const mid = execFileSync('ffmpeg', ['-v', 'error', '-i', mp4, '-vf', `fps=30,crop=iw*3/8:ih/4,scale=${cw}:${ch}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'], { maxBuffer: 128 << 20 });
    const logo = [];
    for (let i = 0; i + cw * ch * 3 <= mid.length; i += cw * ch * 3) {
      let n = 0;
      for (let j = i; j < i + cw * ch * 3; j += 3) if (mid[j] > 180 && mid[j] - mid[j + 2] > 90) n++;
      logo.push(n > 40);
    }
    const from = logo.indexOf(true), to = logo.lastIndexOf(true);
    const gap = logo.slice(from, to + 1).filter((x) => !x).length / 30;
    ok(from >= 0 && gap < 0.15, `로고가 끊기지 않음 (${label}): ${(from / 30).toFixed(2)}s ~ ${(to / 30).toFixed(2)}s, 빈 시간 ${gap.toFixed(2)}s`);
    const first = kinds.find((x) => x.k !== '-');
    ok(first && first.k === theme && !kinds.some((x) => x.k !== '-' && x.k !== theme), `첫 화면부터 앱의 밝기 (${label}): ` + kinds.map((x) => x.t + 's ' + x.k).join(' → '));
    pg = await connect('밝기 시험 뒤 연결');
    await pg.waitForSelector('#note-title', { state: 'attached', timeout: 60000 });
    await sleep(1500);
    // 시계 · 배터리가 바탕에 묻히지 않는지: 밝은 바탕이면 어두운 글자(LIGHT_STATUS_BARS)
    const win = (await device.shell('dumpsys window windows')).toString().split(/\n {2}Window #/).find((w) => /org\.dailymemo\.app\/[^\n]*MainActivity/.test(w.split('\n')[0])) || '';
    ok(!!win && /\bLIGHT_STATUS_BARS/.test(win) === (theme === 'light'), `상태 표시줄 글자색 (${label}) ` + ((/apr=[^\n]*/.exec(win) || ['apr 없음'])[0]).slice(0, 80));
  }
  // '시스템 따라' 로 되돌리면 다시 휴대폰 설정을 따른다
  const seen = [`앱 어둡게 ${await untilDark(true)}`];
  await pg.evaluate(() => window.api.settings.set({ theme: 'system' }));
  const back = await untilDark(false);
  seen.push(`시스템 따라 · 밝은 휴대폰 ${back}`);
  // 가끔 어두운 채로 남는 일이 있었다 → 여러 번 오가 본다. 남으면 시스템과 앱이 저마다 무엇으로 아는지 남긴다
  const config = async () => {
    const all = (await device.shell('dumpsys activity activities')).toString().split('\n');
    const mine = all.findIndex((l) => /\* Hist.*org\.dailymemo\.app\/\.MainActivity/.test(l));
    console.log('  설정:', [...all.slice(mine, mine + 60), ...all.filter((l) => /mGlobalConfig/.test(l))].filter((l) => /onfig/i.test(l)).map((l) => l.trim().slice(0, 330)).join('\n    '));
    console.log('  앱:', (await device.shell('logcat -d -s DMNight')).toString().split('\n').slice(-12).join('\n    '));
  };
  let stuck = back ? 1 : 0;
  if (back) await config();
  for (let k = 0; k < 25; k++) {
    await pg.evaluate(() => window.api.settings.set({ theme: 'dark' }));
    await untilDark(true);
    await pg.evaluate(() => window.api.settings.set({ theme: 'system' }));
    if (await untilDark(false)) { stuck++; if (stuck < 3) await config(); }
  }
  await config();
  ok(!stuck, `어둡게 ↔ 시스템 따라를 여러 번 오가도 따라감 (남은 횟수 ${stuck})`);
  await device.shell('cmd uimode night yes');
  const sysDark = await untilDark(true);
  seen.push(`어두운 휴대폰 ${sysDark}`);
  await device.shell('am force-stop org.dailymemo.app');
  await sleep(2000);
  await device.shell('am start -n org.dailymemo.app/.MainActivity');
  pg = await connect('시스템 따라 다시 연결');
  await pg.waitForSelector('#note-title', { state: 'attached', timeout: 60000 });
  seen.push(`다시 켬 ${await mqDark()}`);
  await device.shell('cmd uimode night no');
  const light = !(await untilDark(false));
  seen.push(`밝은 휴대폰 ${!light}`);
  ok(!back && sysDark && light, "'시스템 따라' 는 휴대폰 밝기를 따름 (어두운지): " + seen.join(' → '));

  step('쓰는 도중에 꺼짐');
  // 큰 메모 12개를 쉬지 않고 고치는 중에 앱을 강제로 끈다. 기기의 파일에는 반쪽이 남을 수 있어도,
  // 켜면 메모가 모두 온전하고 한 번에 고친 것끼리 같은 판이어야 한다 (src/shims/fs.js 의 일지)
  {
    await pg.evaluate(() => window.api.settings.set({ sync: { enabled: false } }));
    const N = 12, rounds = [];
    let midway = 0, broken = 0, whole = true;
    for (let k = 1; k <= 6; k++) {
      await pg.evaluate(async ({ N, from }) => {
        const go = (v) => {
          for (let i = 0; i < N; i++) window.api.pinned.write({ id: 'kill' + i, title: '꺼짐 ' + i, format: 'md', content: `V${v}_` + '가나다라 마바사 '.repeat(800 + i * 60) + `_E${v}` });
        };
        go(from);
        await new Promise((r) => setTimeout(r, 100));
        if (!(await window.__dm.vfs.flush())) throw new Error('첫 판을 저장하지 못함');
        let v = from;
        setInterval(() => go(++v), 250);
      }, { N, from: k * 1000 });
      await sleep(2300 + Math.floor(Math.random() * 2500)); // 쉬지 않고 고치면 2초마다 기기에 쓴다
      await device.shell('am force-stop org.dailymemo.app');
      await sleep(1500);
      if ((await device.shell('run-as org.dailymemo.app ls -a files')).toString().includes('.fslog')) midway++; // 묶음을 쓰는 도중에 꺼졌다
      // 기기에 실제로 남은 파일의 앞과 뒤: 판 번호가 다르거나 뒤가 없으면 반쪽이다
      const raw = (await device.shell(`run-as org.dailymemo.app sh -c 'for f in files/notes/pinned/kill*.json; do echo "$(head -c 300 $f | base64 -w 0) $(tail -c 200 $f | base64 -w 0)"; done'`)).toString().trim().split('\n');
      const vs = raw.map((l) => {
        const [h = '', t = ''] = l.trim().split(' ').map((x) => Buffer.from(x, 'base64').toString('utf8'));
        const a = /V(\d+)_/.exec(h), b = /_E(\d+)"/.exec(t);
        return a && b && a[1] === b[1] ? a[1] : '반쪽';
      });
      if (vs.includes('반쪽')) broken++;
      await device.shell('am start -n org.dailymemo.app/.MainActivity');
      pg = await connect('꺼진 뒤 연결');
      await pg.waitForSelector('#note-title', { state: 'attached', timeout: 60000 });
      const got = await pg.evaluate(async (N) => {
        const out = [];
        for (let i = 0; i < N; i++) {
          const c = ((await window.api.pinned.read('kill' + i).catch(() => null)) || {}).content || '';
          const m = /^V(\d+)_[^_]*_E(\d+)$/.exec(c);
          out.push(m && m[1] === m[2] && c.length === m[0].length && c.split('가나다라 마바사 ').length === 801 + i * 60 ? Number(m[1]) : `깨짐(${c.length})`);
        }
        return out;
      }, N);
      const same = new Set(got).size === 1 && got[0] >= k * 1000;
      if (!same) whole = false;
      rounds.push(`${same ? got[0] - k * 1000 + '번째' : got.join(',')}${new Set(vs).size > 1 || !/^\d+$/.test(vs[0]) ? ' (끈 직후 기기에는: ' + [...new Set(vs)].join('/') + ')' : ''}`);
    }
    ok(whole, `쓰는 도중에 꺼져도 메모가 온전함: 6번 중 쓰는 도중 ${midway}번, 반쪽 파일이 남은 것 ${broken}번 → ` + rounds.join(' · '));
  }

  step('브라우저로 로그인');
  // 소셜 로그인 단추를 누르면 앱 밖의 진짜 브라우저에서 열리고, 거기 가 있는 사이 휴대폰이 앱을 꺼 버려도 돌아오면 이어진다
  {
    /* global clSocial, closeCloud */
    const PORT = 18090;
    const login = require('./fake-login.cjs')(PORT);
    require('child_process').execFileSync('adb', ['reverse', `tcp:${PORT}`, `tcp:${PORT}`]);
    const sh = async (c) => (await device.shell(c).catch(() => '')).toString();
    // 크롬이 처음 켜질 때 묻는 화면을 건너뛴다 (에뮬레이터라 처음이다)
    await sh('echo "_ --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line');
    await sh('am set-debug-app --persistent com.android.chrome');
    const front = async () => (/ResumedActivity[^\n]*?\s([\w.]+)\//.exec(await sh('dumpsys activity activities')) || [])[1] || '?';
    await pg.evaluate((u) => { document.querySelector('#cl-server').value = u; openCloud(); }, `http://127.0.0.1:${PORT}`);
    const btn = await pg.waitForSelector('.cl-social-btn.google', { timeout: 15000 }).then(() => true, () => false);
    await pg.evaluate(() => document.querySelector('.cl-social-btn.google')?.click());
    for (let i = 0; i < 40 && !login.start; i++) await sleep(1000);
    const ua = login.start ? login.start.ua : '';
    const app = await front();
    ok(btn && app !== 'org.dailymemo.app' && /Chrome\//.test(ua) && !/; wv\)/.test(ua), `소셜 로그인은 앱 밖의 브라우저에서 열림 (${app}, ${(/Chrome\/\d+/.exec(ua) || ['브라우저가 열지 않음'])[0]}, 앱이 물은 횟수 ${login.polls})`);
    fs.writeFileSync('device-login-1browser.png', await device.screenshot());
    await sleep(6000);
    // 메모리가 모자랄 때처럼: 뒤에 있는 앱을 끈다
    let gone = false;
    for (let i = 0; i < 5 && !gone; i++) {
      await sh('am kill org.dailymemo.app');
      await sleep(1500);
      gone = !(await sh('pidof org.dailymemo.app')).trim();
    }
    login.done = true;
    await sh('am start -n org.dailymemo.app/.MainActivity');
    pg = await connect('로그인하고 돌아온 뒤 연결');
    const back = await pg.waitForFunction(() => typeof clSocial !== 'undefined' && clSocial && clSocial.step === 'new' && document.querySelector('#cloud-dlg').open, null, { timeout: 30000 }).then(() => true, () => false);
    await sleep(1500);
    fs.writeFileSync('device-login-2back.png', await device.screenshot());
    ok(gone && back, `브라우저에 가 있는 사이 앱이 꺼져도 돌아오면 이어짐 (${gone ? '꺼졌음' : '앱이 꺼지지 않음'}, ${await pg.evaluate(() => document.querySelector('#cl-sv-text').textContent)})`);
    await pg.evaluate(() => closeCloud());
    ok(await pg.evaluate(() => !localStorage.getItem('dm-oauth') && !document.querySelector('#cloud-dlg').open), '그만두면 남는 것 없음');
    login.server.close();
  }
  await device.close();
  // GitHub 주석은 단계마다 10개까지라 한 줄로 모은다
  console.log(`::${fail ? 'error' : 'notice'} title=device ${pass} passed ${fail} failed::` + results.filter((l) => !l.startsWith('…')).join(' / '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('::error title=device::' + (e.stack || e.message).split('\n').slice(0, 3).join(' | '));
  for (const line of results) console.log('::notice title=device::' + line);
  process.exit(1);
});
