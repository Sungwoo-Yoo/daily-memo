// 입력기를 앱에 적용하는 방법 찾기: 방법마다 "dkssud" 를 쳐서 안녕이 나오는지 본다
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
const ime = (...a) => { try { return execFileSync('/tmp/ime', a.map(String), { encoding: 'utf8' }).trim(); } catch (e) { return 'ERR ' + e.message; } };
const sh = (c) => { try { return execFileSync('bash', ['-c', c], { encoding: 'utf8' }).trim(); } catch (e) { return 'ERR ' + e.message.split('\n')[0]; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let b, page;
  for (let i = 0; i < 60 && !page; i++) {
    try { b = await chromium.connectOverCDP('http://127.0.0.1:9333'); page = b.contexts().flatMap((c) => c.pages())[0]; } catch { await sleep(1000); }
  }
  await page.waitForSelector('#editor');
  const pos = await page.evaluate(() => { const r = document.querySelector('#editor').getBoundingClientRect(); return { x: window.screenX + r.left + 50, y: window.screenY + (window.outerHeight - window.innerHeight) + r.top + 20 }; });
  const tryIt = async (label, fn) => {
    await page.evaluate(() => (document.querySelector('#editor').innerHTML = ''));
    ime('click', pos.x, pos.y);
    await sleep(400);
    await fn();
    await sleep(500);
    ime('type', 'dkssud');
    ime('key', 'space');
    await sleep(600);
    const t = await page.evaluate(() => document.querySelector('#editor').textContent);
    console.log(`${/안녕/.test(t) ? 'HANGUL' : 'latin '} | ${label} | [${t}] | 입력기=${ime('current')}`);
  };
  console.log('HIToolbox:', sh('defaults read com.apple.HIToolbox 2>&1 | head -40'));
  await tryIt('TIS 선택 (클릭 뒤)', async () => ime('korean'));
  await tryIt('TIS 선택 + 창 포커스 다시 (다른 곳 클릭 후 되돌아옴)', async () => { ime('korean'); ime('click', 5, 5); await sleep(400); ime('click', pos.x, pos.y); await sleep(400); });
  await tryIt('Ctrl+Space', async () => ime('ctrlspace'));
  await tryIt('Ctrl+Space 두 번', async () => { ime('ctrlspace'); ime('ctrlspace'); });
  await tryIt('PerContextInput 끔 + TIS', async () => { sh('defaults write com.apple.HIToolbox AppleGlobalTextInputProperties -dict TextInputGlobalPropertyPerContextInput -bool false'); ime('abc'); await sleep(300); ime('korean'); });
  await tryIt('Caps Lock', async () => ime('capslock'));
  process.exit(0);
})().catch((e) => { console.log('ERROR', e.stack); process.exit(1); });
