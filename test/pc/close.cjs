// 쓰자마자 창을 닫거나 새로 고쳐도 마지막 글이 남는지
const { start, ok, Z, Y, run, fs, path, END, MAC } = require('./h.cjs');
run(async () => {
  let { app, w, home, notes } = await start();
  const type = async (t) => {
    await w.click('#editor');
    await w.keyboard.press(END);
    await w.keyboard.type(t);
  };
  const has = async (t, ms = 3000) => {
    for (const s = Date.now(); Date.now() - s < ms; await Z(100))
      try {
        if (fs.readFileSync(path.join(notes, 'daily', `${Y()}.html`), 'utf8').includes(t)) return true;
      } catch {}
    return false;
  };
  const menu = (label) =>
    app.evaluate(({ Menu }, label) => {
      const find = (m) => m.items.map((i) => (i.label === label ? i : i.submenu && find(i.submenu))).find(Boolean);
      find(Menu.getApplicationMenu()).click();
    }, label);
  // 메모 창 (숨어 있는 빠른 메모 창 말고)
  const close = () =>
    app
      .evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((x) => /index\.html/.test(x.webContents.getURL()))
          .close(),
      )
      .catch(() => {});
  let q = null;
  const quick = async (t) => {
    const next = q ? null : app.waitForEvent('window');
    await menu('빠른 메모');
    q ||= await next;
    await q.waitForSelector('#q');
    await Z(500);
    await q.fill('#q', t);
    await q.press('#q', 'Enter');
  };

  // 보기 → 새로 고침
  await type('새로 고침 직전 글');
  await menu('새로 고침');
  ok(await has('새로 고침 직전 글'), '쓰자마자 새로 고쳐도 저장');
  await Z(1000);
  ok((await w.textContent('#editor')).includes('새로 고침 직전 글'), '새로 고친 화면에도 보임', await w.textContent('#editor'));
  await quick('창이 있을 때 빠른 메모');
  ok(await has('창이 있을 때 빠른 메모'), '빠른 메모');

  // 트레이에 남기지 않고 창 닫기 (맥은 처음부터, 윈도우 · 리눅스는 설정을 껐을 때)
  await w.evaluate(() => api.settings.set({ closeToTray: false }));
  const pr = app.process();
  let gone = false;
  pr.on('exit', () => (gone = true));
  await type(' 닫기 직전 글');
  await close();
  ok(await has('닫기 직전 글'), '쓰자마자 창을 닫아도 저장');
  if (MAC) {
    await Z(1500);
    ok(!gone && w.isClosed(), '맥: 창만 닫히고 앱은 남음', gone);
    await quick('창이 없을 때 빠른 메모');
    ok(await has('창이 없을 때 빠른 메모'), '맥: 창을 닫아 두어도 빠른 메모가 저장됨');
    const next = app.waitForEvent('window');
    await app.evaluate(({ app }) => app.emit('activate'));
    w = await next;
    await w.waitForFunction(() => /빠른 메모/.test(document.querySelector('#editor')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
    const t = await w.textContent('#editor');
    ok(/닫기 직전 글/.test(t) && /창이 없을 때 빠른 메모/.test(t), '맥: 독에서 다시 열면 그대로', t);
    await app.close().catch(() => {});
  } else {
    for (let i = 0; i < 60 && !gone; i++) await Z(100);
    ok(gone, '창을 닫으면 앱도 끝남 (빠른 메모 창이 숨어 있어도)');
  }

  // 트레이에 남기기
  ({ app, w, home, notes } = await start(home));
  await w.evaluate(() => api.settings.set({ closeToTray: true }));
  await type(' 숨기기 직전 글');
  await close();
  ok(await has('숨기기 직전 글'), '트레이에 남기고 닫아도 저장');
  await app.close().catch(() => {});
});
