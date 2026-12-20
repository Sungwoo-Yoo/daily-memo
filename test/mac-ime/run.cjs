// 실제 두벌식 입력기 + 실제 클릭/키 입력으로 "커서를 옮긴 뒤 첫 한글" 을 반복 시험한다
//   node run.cjs <이름> <반복 횟수>     (앱은 --remote-debugging-port=9333 으로 미리 띄워 둔다)
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
const fs = require('fs');
const NAME = process.argv[2] || 'app';
const N = Number(process.argv[3] || 10);
const ime = (...a) => execFileSync('/tmp/ime', a.map(String), { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 실제 동기화 시험용 WebDAV 서버 (SYNC=1). "다른 기기" 가 메모를 고치는 것은 이 서버에 직접 PUT 한다
const SYNC = process.env.SYNC === '1';
const DAV = 'http://127.0.0.1:18080/';
const AUTH = 'Basic ' + Buffer.from('me:pw-secret').toString('base64');
if (SYNC) {
  const { v2: webdav } = require('webdav-server');
  const um = new webdav.SimpleUserManager();
  const user = um.addUser('me', 'pw-secret', false);
  const pm = new webdav.SimplePathPrivilegeManager();
  pm.setRights(user, '/', ['all']);
  new webdav.WebDAVServer({ port: 18080, hostname: '127.0.0.1', httpAuthentication: new webdav.HTTPBasicAuthentication(um, 'r'), privilegeManager: pm }).start(() => {});
}
const davGet = async (rel) => (await fetch(DAV + rel, { headers: { authorization: AUTH } })).text();
const davPut = (rel, body) => fetch(DAV + rel, { method: 'PUT', headers: { authorization: AUTH }, body });

(async () => {
  let b, page;
  for (let i = 0; i < 60 && !page; i++) {
    try {
      b = await chromium.connectOverCDP('http://127.0.0.1:9333');
      page = b.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith('devtools'));
    } catch { await sleep(1000); }
  }
  if (!page) throw new Error('page 없음');
  await page.waitForSelector('#editor', { timeout: 30000 });
  await sleep(1500);
  // 줄 i 끝의 화면 좌표 (점 단위)
  const endOf = (line) => page.evaluate((line) => {
    const ed = document.querySelector('#editor');
    const div = ed.children[line];
    const w = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
    let t = null;
    while (w.nextNode()) t = w.currentNode;
    const r = document.createRange();
    if (t) { r.setStart(t, t.length); r.setEnd(t, t.length); } else r.selectNodeContents(div);
    let rect = r.getBoundingClientRect();
    if (!rect.height) rect = div.getBoundingClientRect();
    const top = window.screenY + (window.outerHeight - window.innerHeight);
    return { x: window.screenX + rect.right + 4, y: top + rect.top + rect.height / 2 };
  }, line);
  const click = async (line) => {
    const p = await endOf(line);
    ime('click', p.x, p.y);
    await sleep(250);
  };
  const setLines = (lines) => page.evaluate((lines) => {
    const ed = document.querySelector('#editor');
    ed.innerHTML = lines.map((l) => `<div>${l}</div>`).join('');
    ed.dispatchEvent(new InputEvent('input', { bubbles: true }));
  }, lines);
  const lines = () => page.evaluate(() => [...document.querySelector('#editor').children].map((d) => d.textContent));

  if (SYNC) {
    await page.evaluate((url) => window.api.settings.set({ sync: { enabled: true, type: 'webdav', folder: '', webdav: { url, username: 'me', password: 'pw-secret' }, encryption: { enabled: false, passphrase: '' }, intervalMin: 60 } }), DAV);
    await sleep(3000);
    await page.reload(); // 화면 쪽 설정도 새로
    await page.waitForSelector('#editor');
    await sleep(2000);
    console.log('동기화 상태:', await page.evaluate(() => document.querySelector('#sync-text').textContent));
  }
  if (!SYNC && process.env.RELOAD === '1') {
    await page.reload();
    await page.waitForSelector('#editor');
    await sleep(2000);
  }
  const today = SYNC ? await page.evaluate(() => todayStr()) : '';
  // 창을 앞으로: 편집기를 한 번 클릭
  await setLines(['하나', '둘', '셋']);
  await click(0);
  console.log('입력기', ime('current'));

  const ONLY = process.env.CASES ? new RegExp(process.env.CASES) : null;
  // 첫 입력(앱을 켠 뒤 처음 한글)을 따로 본다: 결과를 기록하고 나머지 시험과 섞지 않는다
  if (process.env.WARMUP === '1') {
    await setLines(['하나', '둘', '셋']);
    await sleep(300);
    if (process.env.EVLOG === '1') {
      await page.evaluate(() => {
        window.__ev = [];
        const t0 = performance.now();
        const rec = (e) => window.__ev.push([Math.round(performance.now() - t0), e.type, e.data ?? e.key ?? '', e.inputType || '', e.isComposing ? 'C' : '', (window.getSelection().anchorNode || {}).textContent?.slice(0, 12) || '']);
        for (const ty of ['keydown', 'keyup', 'compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input']) document.addEventListener(ty, rec, true);
      });
    }
    await page.evaluate(() => (window.__before = 1));
    await click(0);
    ime('type', 'dkssud');
    ime('key', 'space');
    await sleep(800);
    // 앱이 깨진 입력기를 알아채면 화면을 새로 불러온다 → 다시 준비될 때까지 기다린다
    let reloaded = false;
    for (let k = 0; k < 20; k++) {
      try {
        await page.waitForSelector('#editor', { timeout: 5000 });
        reloaded = await page.evaluate(() => !window.__before);
        break;
      } catch { await sleep(500); }
    }
    if (reloaded) await sleep(2500);
    console.log('  첫 입력:', JSON.stringify((await lines())[0]), reloaded ? '(앱이 입력기 어긋남을 알아채고 화면을 새로 불러옴)' : '(새로 고침 없음)');
    if (reloaded) console.log('  새로 고침 뒤 커서:', await page.evaluate(() => { const s = getSelection(); return document.activeElement.id + ' ' + JSON.stringify((s.anchorNode || {}).textContent || '') + ' @' + s.anchorOffset; }));
    if (process.env.EVLOG === '1') for (const e of await page.evaluate(() => window.__ev)) console.log('    ev', JSON.stringify(e));
    await setLines(['하나', '둘', '셋']);
    await sleep(500);
  }
  const cases = [
    // 실제 WebDAV 동기화로 지금 메모가 다시 채워진 뒤 클릭해서 입력 (SYNC=1 일 때만)
    ...(SYNC ? [
      { name: '실제 동기화 → 클릭', steps: [[0, 'dkssud', true], 'remote', [2, 'dhzldhzl', true]], want: ['하나안녕 ', '둘', '셋오키오키 '] },
      { name: '실제 동기화 → 같은 줄', steps: [[0, 'dkssud', true], 'remote', [0, 'dkssud', true]], want: ['하나안녕 안녕 ', '둘', '셋'] },
    ] : []),
    // 편집기 밖을 눌렀다가 돌아와서 입력
    ...(SYNC ? [] : [{ skip: 1 }]).filter(() => false),
    { name: '동기화 단추 → 편집기', steps: [[0, 'dkssud', true], '#btn-sync', [2, 'dhzldhzl', true]], want: ['하나안녕 ', '둘', '셋오키오키 '] },
    { name: '제목 클릭 → 편집기', steps: [[0, 'dkssud', true], '#note-title', [2, 'dhzldhzl', true]], want: ['하나안녕 ', '둘', '셋오키오키 '] },
    { name: '다른 앱 → 편집기', steps: [[0, 'dkssud', true], 'outside', [2, 'dhzldhzl', true]], want: ['하나안녕 ', '둘', '셋오키오키 '] },
    { name: '동기화 단추 → 교체 → 편집기', steps: [[0, 'dkssud', true], '#btn-sync', 'reload', [2, 'dhzldhzl', true]], want: ['하나안녕 ', '둘', '셋오키오키 '] },
    // 조합이 끝나지 않은 채(마지막 글자 조합 중) 다른 곳을 클릭
    { name: '조합 중 클릭', steps: [[0, 'dkssud', false], [2, 'dhzldhzl', true]], want: ['하나안녕', '둘', '셋오키오키 '] },
    // 띄어쓰기로 조합을 끝낸 뒤 다른 곳을 클릭
    { name: '조합 끝난 뒤 클릭', steps: [[0, 'dkssud', true], [1, 'dkssud', true]], want: ['하나안녕 ', '둘안녕 ', '셋'] },
    // 같은 줄에서 다시 클릭 후 입력
    { name: '다른 줄 → 다시 첫 줄', steps: [[2, 'dhzldhzl', true], [0, 'dhzldhzl', true]], want: ['하나오키오키 ', '둘', '셋오키오키 '] },
    // 동기화로 내용이 바뀐 뒤 클릭해서 입력
    { name: '동기화 교체 → 클릭', steps: [[0, 'dkssud', true], 'reload', [2, 'dhzldhzl', true]], want: ['하나안녕 ', '둘', '셋오키오키 '] },
    // 동기화로 내용이 바뀐 뒤 같은 줄을 클릭해서 입력
    { name: '동기화 교체 → 같은 줄 클릭', steps: [[0, 'dkssud', true], 'reload', [0, 'dkssud', true]], want: ['하나안녕 안녕 ', '둘', '셋'] },
    // 동기화 교체 → 클릭 → 한 번 더 클릭 (두 번째 클릭부터)
    { name: '동기화 교체 → 클릭 두 번', steps: [[0, 'dkssud', true], 'reload', [1, 'dkssud', true], [2, 'dkssud', true]], want: ['하나안녕 ', '둘안녕 ', '셋안녕 '] },
  ];
  if (!SYNC) cases.splice(0, cases.length, ...cases.filter((c) => !/동기화 단추/.test(c.name)));
  if (ONLY) cases.splice(0, cases.length, ...cases.filter((c) => ONLY.test(c.name)));
  const result = {};
  const bad = [];
  for (const c of cases) result[c.name] = { ok: 0, fail: 0 };
  for (let i = 0; i < N; i++) {
    for (const c of cases) {
      await setLines(['하나', '둘', '셋']);
      await sleep(300);
      for (const st of c.steps) {
        if (typeof st === 'string' && st.startsWith('#')) {
          // 편집기 밖의 단추/글자를 누른다 (동기화 단추, 제목 등)
          const p = await page.evaluate((sel) => {
            const n = document.querySelector(sel);
            if (!n) return null;
            const r = n.getBoundingClientRect();
            const top = window.screenY + (window.outerHeight - window.innerHeight);
            return { x: window.screenX + r.left + r.width / 2, y: top + r.top + r.height / 2 };
          }, st);
          if (p) ime('click', p.x, p.y);
          await sleep(600);
          continue;
        }
        if (st === 'remote') {
          // 다른 기기가 오늘 메모를 고쳐 올림 (보이는 글자는 같고 파일만 바뀜) → 동기화 단추 → 앱이 받아서 편집기를 다시 채운다
          await sleep(1500); // 이 기기의 저장이 끝나도록
          await page.evaluate(() => window.api.sync.now());
          await sleep(2500); // 먼저 이 기기 내용을 올려 둔다
          const rel = `daily/${today}.html`;
          const cur = await davGet(rel);
          await davPut(rel, cur + '\n');
          await page.evaluate(() => (document.querySelector('#editor').firstElementChild.__mark = 1));
          const p = await page.evaluate(() => {
            const r = document.querySelector('#btn-sync').getBoundingClientRect();
            const top = window.screenY + (window.outerHeight - window.innerHeight);
            return { x: window.screenX + r.left + r.width / 2, y: top + r.top + r.height / 2 };
          });
          ime('click', p.x, p.y); // 사람이 동기화 단추를 누른다
          await sleep(3500);
          const reloaded = await page.evaluate(() => !document.querySelector('#editor').firstElementChild.__mark);
          if (!reloaded) console.log('  (주의: 동기화 뒤 편집기를 다시 채우지 않음)');
          continue;
        }
        if (st === 'outside') {
          // 창 밖(바탕화면)을 눌러 앱이 뒤로 갔다가, 다음 단계의 클릭으로 돌아온다
          const p = await page.evaluate(() => ({ x: window.screenX + window.outerWidth + 60, y: window.screenY + 60 }));
          ime('click', p.x, p.y);
          await sleep(800);
          continue;
        }
        if (st === 'reload') {
          // 동기화가 지금 열린 메모를 바꿨을 때 앱이 하는 일 (setContent: 편집기 내용 통째 교체)
          await sleep(1200); // 저장이 끝나 dirty=false 가 된 뒤에 동기화가 온다
          await page.evaluate(() => { const ed = document.querySelector('#editor'); ed.innerHTML = ed.innerHTML; });
          await sleep(500);
          continue;
        }
        const [line, keys, space] = st;
        if (line >= 0) await click(line);
        ime('type', keys);
        if (space) ime('key', 'space');
        await sleep(200);
      }
      await sleep(700);
      const got = (await lines()).map((s) => s.replace(/\u00a0/g, ' '));
      const ok = JSON.stringify(got) === JSON.stringify(c.want);
      result[c.name][ok ? 'ok' : 'fail']++;
      if (!ok) bad.push(`${c.name} #${i + 1}: ${JSON.stringify(got)}`);
    }
  }
  // 깨진 상태에서 무엇을 하면 돌아오는지 (RECOVER=outside,blurfocus,hanyeong,wait,reload)
  const probeOnce = async () => {
    await setLines(['하나', '둘', '셋']);
    await sleep(300);
    await click(0); ime('type', 'dkssud'); ime('key', 'space'); await sleep(200);
    await click(1); ime('type', 'dkssud'); ime('key', 'space'); await sleep(700);
    const got = (await lines()).map((x) => x.replace(/\u00a0/g, ' '));
    return JSON.stringify(got) === JSON.stringify(['하나안녕 ', '둘안녕 ', '셋']) ? 'OK' : 'BROKEN ' + JSON.stringify(got);
  };
  for (const act of (process.env.RECOVER || '').split(',').filter(Boolean)) {
    if (act === 'outside') {
      const p = await page.evaluate(() => ({ x: window.screenX + window.outerWidth + 60, y: window.screenY + 60 }));
      ime('click', p.x, p.y); await sleep(1000);
    } else if (act === 'blurfocus') {
      await page.evaluate(() => { const e = document.querySelector('#editor'); e.blur(); e.focus(); });
      await sleep(300);
    } else if (act === 'hanyeong') {
      ime('abc'); await sleep(800); ime('korean'); await sleep(800);
    } else if (act === 'wait') {
      await sleep(60000);
    } else if (act === 'clone') {
      await page.evaluate(() => { const e = document.querySelector('#editor'); const n = e.cloneNode(true); e.replaceWith(n); n.focus(); });
      await sleep(300);
    } else if (act === 'reload') {
      await page.reload(); await page.waitForSelector('#editor'); await sleep(2000);
    }
    const a = await probeOnce();
    const b2 = await probeOnce();
    console.log(`  회복 시험 [${act}] → ${a} / ${b2}`);
  }
  console.log(`=== ${NAME} (${N}회) ===`);
  for (const [k, v] of Object.entries(result)) console.log(`  ${k}: 성공 ${v.ok} / 실패 ${v.fail}`);
  for (const l of bad.slice(0, 15)) console.log('  ✗', l);
  fs.writeFileSync(`/tmp/ime-${NAME}.json`, JSON.stringify({ result, bad }, null, 1));
  await page.screenshot({ path: `/tmp/ime-${NAME}.png` }).catch(() => {});
  await b.close().catch(() => {});
  process.exit(0);
})().catch((e) => { console.log('ERROR', e.stack); process.exit(1); });
