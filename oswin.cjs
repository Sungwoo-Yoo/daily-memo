// 임시: 실제 윈도우 · 맥에서 제목 줄 확인
const { _electron } = require('playwright'); const fs = require('fs'); const os = require('os'); const path = require('path');
(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-'));
  const app = await _electron.launch({ executablePath: require('electron'), args: ['.', '--no-sandbox', '--user-data-dir=' + ud] });
  const w = await app.firstWindow(); w.on('pageerror', (e) => console.log('ERR', e.message));
  await w.waitForSelector('#note-title'); await w.waitForTimeout(2500);
  const info = () => w.evaluate(() => { const c = navigator.windowControlsOverlay; const r = c && c.getTitlebarAreaRect(); return JSON.stringify({ overlay: c && c.visible, area: r && [r.x, r.width, r.height], win: innerWidth, outer: [outerWidth, outerHeight, innerHeight], toggleRight: document.querySelector('#todo-toggle').getBoundingClientRect().right, brandLeft: document.querySelector('.brand-mark').getBoundingClientRect().left, cls: document.body.className }); });
  const shot = async (n) => {
    const b64 = await app.evaluate(async ({ desktopCapturer }) => { const s = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1024, height: 768 } }); return s[0] ? s[0].thumbnail.toJPEG(60).toString('base64') : ''; }).catch((e) => 'ERR ' + e.message);
    console.log('IMG ' + n + ' ' + b64.length); for (let i = 0; i < b64.length; i += 4000) console.log('B64 ' + n + ' ' + b64.slice(i, i + 4000));
  };
  await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows()[0]; b.setBounds({ x: 20, y: 30, width: 980, height: 660 }); b.show(); b.focus(); });
  await w.waitForTimeout(800); console.log('INFO', await info()); await shot('light');
  await w.click('#btn-theme'); await w.waitForTimeout(800); await shot('dark');
  await w.evaluate(() => openCloud()); await w.waitForTimeout(600); await shot('dlg'); await w.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize()); await w.waitForTimeout(800); console.log('INFO max', await info());
  console.log('메뉴 줄', await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMenuBarVisible()));
  await w.click('#note-title').catch(() => {}); await w.click('#editor'); await w.keyboard.type('abc'); await w.keyboard.press('ControlOrMeta+A'); await w.keyboard.press('ControlOrMeta+B');
  console.log('굵게 단축키', await w.evaluate(() => /<b>|<strong>|bold/.test(document.querySelector('#editor').innerHTML)));
  setTimeout(() => process.exit(0), 4000); await app.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e.stack); process.exit(1); });
