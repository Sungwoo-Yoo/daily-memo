// Android 에뮬레이터에서 실제 APK 시험 (CI: .github/workflows/mobile.yml)
//  - 앱이 뜨고 window.api 가 동작하는지, 메모가 기기 저장소에 남는지
//  - 기기 HTTP(NativePlugin.request)로 WebDAV 동기화 (PROPFIND/MKCOL), 보안 저장소
// 결과는 GitHub 주석(::notice / ::error)으로도 남긴다
const { _android: android } = require('playwright');
const fs = require('fs');
const DAV = process.env.DAV_URL || 'http://10.0.2.2:18080/';
let pass = 0, fail = 0;
const results = [];
// 어디서 멈췄는지 알 수 있게: 8분이 넘으면 지금까지 결과를 남기고 끝낸다
const step = (m) => { results.push('… ' + m); console.log('…', m); };
setTimeout(() => {
  for (const line of results) console.log((line.startsWith('✗') ? '::error title=device::' : '::notice title=device::') + line);
  console.log('::error title=device::시간 초과 (12분)');
  process.exit(1);
}, 12 * 60 * 1000).unref();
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
      const pid = (await device.shell('pidof com.dailymemo.app').catch(() => '')).toString().trim();
      console.log('  앱 pid', pid || '없음');
      const wv = await Promise.race([
        device.webView({ pkg: 'com.dailymemo.app' }, { timeout: 60000 }).catch(() => null),
        new Promise((r) => setTimeout(() => r(null), 70000)),
      ]);
      if (wv) return wv.page();
      await device.shell('am force-stop com.dailymemo.app');
      await new Promise((r) => setTimeout(r, 2000));
      await device.shell('am start -n com.dailymemo.app/.MainActivity');
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error(label + ': WebView 를 찾지 못함');
  };
  const page = await connect('WebView 연결');
  page.on('pageerror', (e) => results.push('pageerror: ' + e.message));
  await page.waitForSelector('#note-title', { timeout: 60000 });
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
  await device.shell('am force-stop com.dailymemo.app');
  await new Promise((r) => setTimeout(r, 2000));
  await device.shell('am start -n com.dailymemo.app/.MainActivity');
  const page2 = await connect('WebView 다시 연결');
  await page2.waitForFunction(() => document.querySelector('#editor') && /에뮬레이터에서 쓴 메모/.test(document.querySelector('#editor').textContent), null, { timeout: 60000 }).catch(() => {});
  ok((await page2.textContent('#editor')).includes('에뮬레이터에서 쓴 메모'), '앱을 다시 켜도 메모 유지');
  const s = await page2.evaluate(() => window.api.settings.get());
  ok(s.sync.enabled && s.sync.webdav.password === 'pw-secret' && s.sync.encryption.passphrase === '같은비번', '보안 저장소의 비밀번호 유지');
  const raw = (await device.shell('run-as com.dailymemo.app cat files/settings.json')).toString();
  ok(raw.includes('"webdav"') && !raw.includes('pw-secret') && !raw.includes('같은비번'), 'settings.json 에 비밀번호 없음');
  const prefs = (await device.shell('run-as com.dailymemo.app cat shared_prefs/daily-memo-secure.xml')).toString();
  ok(prefs.length > 50 && !prefs.includes('pw-secret'), '보안 저장소는 암호화되어 있음');
  // 켜자마자 한 동기화: 수정 시각이 그대로라 다시 올리는 것이 없어야 한다
  await page2.waitForFunction(() => window.__dm && window.__dm.syncHistory.length > 0, null, { timeout: 60000 }).catch(() => {});
  const r2 = await page2.evaluate(() => window.__dm.syncHistory[0]);
  ok(r2 && !r2.error && r2.pushed === 0 && r2.pulled === 0, '다시 켠 뒤 동기화: 바뀐 것 없음 ' + JSON.stringify(r2 && { pushed: r2.pushed, pulled: r2.pulled, error: r2.error }));

  step('할 일 알림');
  // 알림 · 정확한 알람 권한은 사람이 누르는 대신 미리 허용해 둔다
  await device.shell('pm grant com.dailymemo.app android.permission.POST_NOTIFICATIONS').catch(() => {});
  await device.shell('appops set com.dailymemo.app SCHEDULE_EXACT_ALARM allow').catch(() => {});
  const al = await page2.evaluate(async () => {
    const pad = (n) => String(n).padStart(2, '0');
    const d = new Date(Date.now() + 120000); // 2분 뒤 (분 단위라 1~2분 뒤에 울림)
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const r = await window.api.todos.get();
    const todos = [...(r.ok === false ? [] : r), { id: 'alarm-test', text: '에뮬레이터 알림 시험', time, date, done: false, created: Date.now() }];
    await window.api.todos.set(todos);
    await window.api.settings.set({ alarms: true });
    await new Promise((res) => setTimeout(res, 3000));
    const s = await window.api.settings.get();
    return { time, alarms: s.alarms };
  }).catch((e) => ({ error: e.message }));
  const alarmDump = (await device.shell('dumpsys alarm').catch(() => '')).toString();
  ok(al.alarms === true && alarmDump.includes('com.dailymemo.app'), '할 일 알림 예약 ' + JSON.stringify(al));
  // 앱을 내려도 그 시간에 알림이 뜨는지
  await device.shell('input keyevent KEYCODE_HOME');
  let shown = false;
  for (let i = 0; i < 30 && !shown; i++) {
    await new Promise((r) => setTimeout(r, 6000));
    shown = (await device.shell('dumpsys notification --noredact').catch(() => '')).toString().includes('에뮬레이터 알림 시험');
  }
  ok(shown, '앱을 내려도 시간에 알림이 뜸');
  await device.shell('am start -n com.dailymemo.app/.MainActivity');
  await page2.waitForTimeout(3000);

  step('마무리');
  // 서랍 메뉴를 연 화면: 위(로고)·아래(동기화 상태·설정 버튼)가 시스템 막대에 가리지 않는지 눈으로 확인용
  await page2.evaluate(() => document.querySelector('#btn-drawer') && document.querySelector('#btn-drawer').click()).catch(() => {});
  await page2.waitForTimeout(600);
  const sb = await page2.evaluate(() => { const r = document.querySelector('#sidebar').getBoundingClientRect(); const f = document.querySelector('#sidebar').lastElementChild.getBoundingClientRect(); return { top: r.top, footBottom: f.bottom, innerH: innerHeight, pad: getComputedStyle(document.querySelector('#sidebar')).paddingBottom }; }).catch(() => null);
  console.log('  서랍', JSON.stringify(sb));
  fs.writeFileSync('device-screenshot.png', await device.screenshot());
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
