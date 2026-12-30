const { start, ok, Z, T, run, fs } = require('./h.cjs');
run(async () => {
  const folder = T('f');
  const { app, w, notes } = await start();
  await w.evaluate((f) => api.settings.set({ sync: { enabled: true, type: 'folder', folder: f, encryption: { enabled: false }, intervalMin: 5 } }), folder);
  await w.evaluate(() => api.sync.now());
  await w.click('#editor');
  await w.keyboard.type('끄기 직전 글');
  const pr = app.process();
  let gone = false;
  pr.on('exit', () => (gone = true));
  w.evaluate(() => {
    api.sync.now();
  }).catch(() => {});
  await app
    .evaluate(({ app }) => {
      app.quit();
    })
    .catch(() => {});
  for (let i = 0; i < 60 && !gone; i++) await Z(150);
  ok(gone, '끄기가 멈추지 않음');
  const all = (d) =>
    fs
      .readdirSync(d, { recursive: true, withFileTypes: true })
      .filter((x) => x.isFile())
      .some((x) => fs.readFileSync(x.parentPath + '/' + x.name).includes('끄기 직전 글'));
  ok(all(notes), '끄기 직전 글이 저장됨');
  ok(all(folder), '끄기 직전 글이 동기화 폴더에도');
});
