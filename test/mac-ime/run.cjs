// 실제 두벌식 입력기 + 실제 클릭/키 입력으로 "커서를 옮긴 뒤 첫 한글" 을 반복 시험한다
//   node run.cjs <이름> <반복 횟수>     (앱은 --remote-debugging-port=9333 으로 미리 띄워 둔다)
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
const fs = require('fs');
const NAME = process.argv[2] || 'app';
const N = Number(process.argv[3] || 10);
const ime = (...a) => execFileSync('/tmp/ime', a.map(String), { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  // 창을 앞으로: 편집기를 한 번 클릭
  await setLines(['하나', '둘', '셋']);
  await click(0);
  console.log('입력기', ime('current'));

  const ONLY = process.env.CASES ? new RegExp(process.env.CASES) : null;
  const cases = [
    // 편집기 밖을 눌렀다가 돌아와서 입력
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
  console.log(`=== ${NAME} (${N}회) ===`);
  for (const [k, v] of Object.entries(result)) console.log(`  ${k}: 성공 ${v.ok} / 실패 ${v.fail}`);
  for (const l of bad.slice(0, 15)) console.log('  ✗', l);
  fs.writeFileSync(`/tmp/ime-${NAME}.json`, JSON.stringify({ result, bad }, null, 1));
  await page.screenshot({ path: `/tmp/ime-${NAME}.png` }).catch(() => {});
  await b.close().catch(() => {});
  process.exit(0);
})().catch((e) => { console.log('ERROR', e.stack); process.exit(1); });
