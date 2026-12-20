// 맥 창 윗부분 모양 확인: 제목 막대 없이 신호등 단추가 사이드바 윗줄에 맞게 놓이는지, 끌어서 창이 움직이는지
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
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
  await page.waitForSelector('#editor');
  await sleep(2500);
  const geo = () => page.evaluate(() => {
    const c = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top + r.height / 2), w: Math.round(r.width) }; };
    return { win: [screenX, screenY, outerWidth, outerHeight, innerHeight], chrome: outerHeight - innerHeight, mark: c('.brand-mark'), name: c('.brand-name'), today: c('#btn-today'), todoLabel: c('.todo-label'), todoInput: c('#todo-input'), body: document.body.className };
  });
  const g = await geo();
  console.log('배치', JSON.stringify(g));
  const shot = (name) => execFileSync('screencapture', ['-x', '-R', `${g.win[0]},${g.win[1]},${Math.min(g.win[2], 1000)},180`, `/tmp/ui-${name}.png`]);
  shot('light');
  await page.evaluate(() => document.querySelector('#btn-theme').click());
  await sleep(800);
  shot('dark');
  // 맨 윗줄 빈 곳(로고 줄)을 끌면 창이 움직여야 한다
  const top = g.win[1] + g.chrome;
  ime('drag', g.win[0] + 200, top + g.name.y, g.win[0] + 320, top + g.name.y + 90);
  await sleep(800);
  const g2 = await geo();
  console.log('끌기(로고 줄):', g.win.slice(0, 2), '→', g2.win.slice(0, 2), g2.win[0] !== g.win[0] ? '움직임 OK' : '안 움직임 ✗');
  const top2 = g2.win[1] + g2.chrome;
  ime('drag', g2.win[0] + g2.todoLabel.x + 20, top2 + g2.todoLabel.y, g2.win[0] + g2.todoLabel.x - 80, top2 + g2.todoLabel.y + 60);
  await sleep(800);
  const g3 = await geo();
  console.log('끌기(할 일 줄):', g2.win.slice(0, 2), '→', g3.win.slice(0, 2), g3.win[0] !== g2.win[0] ? '움직임 OK' : '안 움직임 ✗');
  // 단추·입력칸은 여전히 눌려야 한다
  const top3 = g3.win[1] + g3.chrome;
  ime('click', g3.win[0] + g3.todoInput.x + 40, top3 + g3.todoInput.y);
  await sleep(400);
  console.log('할 일 입력칸 클릭 →', await page.evaluate(() => document.activeElement.id));
  await page.evaluate(() => { window.__t = 0; document.querySelector('#btn-today').addEventListener('click', () => (window.__t = 1)); });
  ime('click', g3.win[0] + g3.today.x + 10, top3 + g3.today.y);
  await sleep(400);
  console.log('"오늘" 단추 클릭 →', await page.evaluate(() => window.__t ? 'OK' : '✗'));
  for (const n of ['light', 'dark']) console.log(`PNG ${n} ` + require('fs').readFileSync(`/tmp/ui-${n}.png`).toString('base64'));
  await b.close().catch(() => {});
  process.exit(0);
})().catch((e) => { console.log('ERROR', e.stack); process.exit(1); });
