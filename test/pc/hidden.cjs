// 창이 트레이에 숨어 있을 때 온 알림, 메모 폴더 안쪽을 저장 폴더로 고르기
const { start, ok, soon, Z, T, run, fs, path } = require('./h.cjs');
run(async () => {
  const { w, app, notes } = await start();
  await w.evaluate(() => {
    window.seen = [];
    new MutationObserver(() => {
      const t = document.querySelector('#toast');
      if (t.classList.contains('show') && seen.at(-1) !== t.textContent) seen.push(t.textContent);
    }).observe(document.querySelector('#toast'), { attributes: true, childList: true, subtree: true });
  });
  // 창을 숨기고 알림 두 개
  const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
  await soon(async () => !(await visible()), '창이 숨음');
  const bad = T('bk') + '/파일';
  fs.writeFileSync(bad, '');
  // 자동 백업이 실패하는 상황: 설정을 바꾸면 5초 뒤에 백업을 확인한다
  await w.evaluate((d) => api.settings.set({ backup: { enabled: true, dir: d, keep: 3 } }), bad + '/x');
  await w.evaluate(() => api.daily.write('2026-01-02', '<p>글</p>', 'html', {}));
  await Z(7000);
  ok(!(await w.evaluate(() => seen.length)), '숨어 있는 동안에는 띄우지 않음', await w.evaluate(() => seen));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
  const seen = () => w.evaluate(() => window.seen);
  await soon(async () => /자동 백업을 하지 못했어요. 백업 폴더에 쓸 수 없어요/.test((await seen()).join()), '창을 열면 보여 줌', seen);
  // 저장 폴더를 메모 폴더 안쪽으로
  for (const d of [notes + '/daily', notes + '/daily/안쪽', notes + '/.trash/x']) {
    const r = await w.evaluate((x) => api.settings.set({ dataDir: x, copyData: true }).catch((e) => ({ threw: e.message })), d);
    ok(/안쪽이에요/.test(r.error || ''), '안쪽 폴더는 안 됨 ' + path.relative(notes, d), r.threw || r.error);
  }
  ok(!fs.existsSync(notes + '/daily/안쪽'), '폴더를 만들지도 않음');
  const r = await w.evaluate((x) => api.settings.set({ dataDir: x, copyData: true }), notes + '/daily-새것');
  ok(!r.error && fs.existsSync(notes + '/daily-새것/daily/2026-01-02.html'), '이름이 비슷할 뿐인 폴더는 됨', r.error);
  ok(!w.errs.length, '화면 오류 없음', w.errs);
  await app.close();
});
