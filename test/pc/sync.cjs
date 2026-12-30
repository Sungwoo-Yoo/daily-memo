const { start, ok, Z, T, Y, run, fs, path } = require('./h.cjs');
run(async () => {
  const [A, B] = await Promise.all([start(), start()]);
  const folder = T('cloud');
  const dav = process.env.DAV;
  const cfg = (pass) => ({
    enabled: true,
    type: dav ? 'webdav' : 'folder',
    folder,
    webdav: { url: dav || '', username: 'me', password: 'pw-secret' },
    encryption: { enabled: true, passphrase: pass },
    intervalMin: 5,
  });
  await A.w.evaluate(() => api.daily.write('2026-03-01', 'A 글 비밀내용', 'md'));
  await A.w.evaluate(() => api.todos.set([{ id: 'a', text: 'A', date: '2026-03-01', created: 1 }]));
  await B.w.evaluate(() => api.daily.write('2026-03-02', 'B 글', 'md'));
  const n = await A.w.evaluate(async () => {
    const c = new OffscreenCanvas(50, 50);
    c.getContext('2d').fillRect(0, 0, 50, 50);
    const m = await api.saveAsset(new Uint8Array(await (await c.convertToBlob()).arrayBuffer()), 'png');
    await api.daily.write('2026-03-03', `![](memo://asset/${m})`, 'md');
    return m;
  });
  let r = await A.w.evaluate((c) => api.sync.test(c), cfg('비번'));
  ok(r.ok, '연결 확인 ' + (dav ? 'WebDAV' : '폴더'), r);
  const go = async (X) => {
    for (let i = 0; i < 40; i++) {
      const q = await X.w.evaluate(() => api.sync.now());
      if (!q.queued) return q;
      await Z(150);
    }
  };
  await A.w.evaluate((c) => api.settings.set({ sync: c }), cfg('비번'));
  r = await go(A);
  ok(!r.error, 'A 올리기', r);
  await B.w.evaluate((c) => api.settings.set({ sync: c }), cfg('비번'));
  r = await go(B);
  ok(!r.error, 'B 맞추기', r);
  await go(A);
  const rd = (X, d) => X.w.evaluate((d) => api.daily.read(d), d).then((q) => q.content);
  ok((await rd(B, '2026-03-01')) === 'A 글 비밀내용' && (await rd(A, '2026-03-02')) === 'B 글' && fs.existsSync(`${B.notes}/attachments/${n}`), '글 · 이미지가 양쪽에');
  if (!dav)
    ok(
      !fs.readdirSync(folder, { recursive: true, withFileTypes: true }).some((f) => f.isFile() && fs.readFileSync(path.join(f.parentPath, f.name)).includes('비밀내용')),
      '폴더의 파일은 암호화됨',
    );
  await A.w.evaluate(() => api.daily.write('2026-03-02', 'B 글\nA가 고침', 'md'));
  await go(A);
  await go(B);
  ok(/A가 고침/.test(await rd(B, '2026-03-02')), '고친 것');
  await A.w.evaluate(() => api.daily.write('2026-03-01', '충돌 A', 'md'));
  await B.w.evaluate(() => api.daily.write('2026-03-01', '충돌 B', 'md'));
  await go(A);
  r = await go(B);
  await go(A);
  const c1 = await rd(A, '2026-03-01'),
    c2 = await rd(B, '2026-03-01');
  const hist = await B.w.evaluate(() => api.history.list('daily', '2026-03-01'));
  ok(c1 === c2, '충돌: 두 기기가 같아짐', [c1, c2, r]);
  ok(
    (/충돌 A/.test(c1) || hist.some((h) => /충돌 A/.test(h.preview))) && (/충돌 B/.test(c1) || hist.some((h) => /충돌 B/.test(h.preview))),
    '진 쪽은 기록에',
    hist.map((h) => h.preview),
  );
  await A.w.evaluate(async () => {
    await api.daily.write('2026-03-02', '', 'md');
    await api.todos.set([...(await api.todos.get()), { id: 'b', text: 'B2', date: '2026-03-01', created: 2 }]);
  });
  await go(A);
  r = await go(B);
  ok((await rd(B, '2026-03-02')) === '' && (await B.w.evaluate(() => api.trash.list())).length > 0, '지운 메모가 넘어가고 휴지통에 남음', r);
  ok((await B.w.evaluate(() => api.todos.get())).length === 2, '할 일');
  await B.w.evaluate((c) => api.settings.set({ sync: c }), cfg('다른비번'));
  r = await go(B);
  ok(r.error, '암호가 다르면 멈추고 알림: ' + r.error, r);
  ok((await rd(B, '2026-03-01')) === c2, '그래도 글은 그대로');
  if (dav) {
    r = await A.w.evaluate((c) => api.sync.test(c), { ...cfg('비번'), webdav: { url: dav, username: 'me', password: 'x' } });
    ok(!r.ok, '틀린 NAS 비밀번호: ' + r.error);
    r = await A.w.evaluate((c) => api.sync.test(c), { ...cfg('비번'), webdav: { url: 'http://127.0.0.1:9/', username: 'me', password: 'x' } });
    ok(!r.ok, '꺼진 NAS: ' + r.error);
  }
  ok(!A.w.errs.length && !B.w.errs.length, '화면 오류 없음');
});
