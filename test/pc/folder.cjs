// 저장 폴더 옮기기 실패 · 성공, 복구 코드 저장 실패, 백업 실패 문구
const { start, ok, Z, T, Y, run, fs, path } = require('./h.cjs');
run(async () => {
  const { w, app, home, notes } = await start();
  await w.click('#editor');
  await w.keyboard.type('옮길 글');
  await w.evaluate(() => flush({ force: true }));
  await w.evaluate(() => api.pinned.write({ id: 'p1', title: '고정', format: 'html', content: '<p>고정글</p>' }));
  const onDisk = () => {
    for (const f of [home + '/ud/settings.json', home + '/settings.json']) if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    return null;
  };
  const today = `daily/${Y()}.html`;
  // 복사하다 실패: 새 폴더의 pinned 자리에 파일이 있다
  const bad = T('bad');
  fs.writeFileSync(bad + '/pinned', 'x');
  const r = await w.evaluate((d) => api.settings.set({ dataDir: d, copyData: true }).catch((e) => ({ threw: e.message })), bad);
  ok(/바꾸지 않았어요/.test(r.error || ''), '복사에 실패하면 알려 줌', r.threw || r.error);
  ok((await w.evaluate(() => api.settings.get())).dataDir === notes, '저장 폴더는 그대로');
  ok(onDisk()?.dataDir === undefined || onDisk()?.dataDir === notes, '다시 켜도 그대로 (설정 파일)', onDisk()?.dataDir);
  // 성공: 새 폴더에 이미 있는 것은 덮어쓰지 않음
  const good = T('good');
  fs.mkdirSync(good + '/pinned');
  fs.writeFileSync(good + '/pinned/p1.json', JSON.stringify({ id: 'p1', title: '새 폴더 것', format: 'html', content: '<p>원래 있던 글</p>', created: 1, updated: 1 }));
  const r2 = await w.evaluate((d) => api.settings.set({ dataDir: d, copyData: true }), good);
  ok(!r2.error && (await w.evaluate(() => api.settings.get())).dataDir === good, '옮김', r2.error);
  ok(
    /옮길 글/.test(fs.readFileSync(good + '/' + today, 'utf8')) && /원래 있던 글/.test(fs.readFileSync(good + '/pinned/p1.json', 'utf8')),
    '글이 복사되고, 있던 것은 그대로',
  );
  ok(fs.existsSync(notes + '/' + today), '예전 폴더도 그대로');
  ok(!fs.readdirSync(good + '/daily').some((n) => /tmp-/.test(n)), '임시 파일 없음');
  // 백업 폴더에 쓸 수 없음
  fs.writeFileSync(good + '-file', '');
  const b = await w.evaluate((d) => api.backup.now({ dir: d }), good + '-file/x');
  ok(!b.ok && /백업 폴더에 쓸 수 없어요/.test(b.error), '백업 실패 문구', b);
  // 복구 코드 저장 실패
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => ({ filePath: '/없는/폴더/x.txt' });
  });
  await w.evaluate(() => {
    openCloud('login');
    clRecovery = 'AAAA-BBBB';
    clShow('code');
  });
  await w.click('#cl-code-save');
  await Z(300);
  ok(/저장하지 못했어요/.test(await w.textContent('#cl-msg')), '복구 코드를 저장하지 못하면 알려 줌', await w.textContent('#cl-msg'));
  await app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = async () => ({ filePath: f });
  }, good + '/code.txt');
  await w.click('#cl-code-save');
  await Z(300);
  ok(/파일로 저장했어요/.test(await w.textContent('#cl-msg')) && /AAAA-BBBB/.test(fs.readFileSync(good + '/code.txt', 'utf8')), '저장하면 저장했다고');
  ok(!w.errs.length, '화면 오류 없음', w.errs);
  await app.close();
});
