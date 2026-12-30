const { start, ok, soon, Z, until, T, Y, run, fs, path } = require('./h.cjs');
run(async () => {
  let { app, w, home, notes } = await start();
  const todos = () => JSON.parse(fs.readFileSync(notes + '/todos.json')).filter((t) => !t.deleted);
  const vis = () => w.textContent('#todo-list');
  for (const t of ['15:00 회의', '장보기', '오후 3시 30분 전화', '<b>태그</b> & 글']) {
    await w.fill('#todo-input', t);
    await w.press('#todo-input', 'Enter');
  }
  await soon(
    () => todos().length === 4 && todos()[0].time === '15:00' && todos()[0].text === '회의',
    '할 일 추가 · 시간 읽기',
    () => todos().map((t) => [t.time, t.text]),
  );
  ok((await vis()).includes('<b>태그</b>'), '특수 글자 그대로');
  await w.locator('#todo-list .box').first().click();
  await soon(() => todos().filter((t) => t.done).length === 1, '끝냄', todos);
  await w.click('#todo-clear');
  await soon(() => todos().length === 3, '끝낸 일 지우기', todos);
  await w.click('#toast button');
  await soon(() => todos().length === 4, '지우기 되돌리기', todos);
  // 넘기기: 어제 것
  await w.evaluate(async (y) => {
    const t = await api.todos.get();
    await api.todos.set([...t, { id: 'yy', text: '어제 못한 일', date: y, created: Date.now() - 86400000, done: false }]);
    setTodos(await api.todos.get());
    renderTodos();
  }, Y(-1));
  ok((await vis()).includes('어제 못한 일'), '안 끝낸 일은 오늘로');
  // 반복
  await w.click('#todo-repeat');
  await Z(300);
  await w.fill('#recur-text', '09:00 매일 운동');
  await w.click('#recur-add');
  const rule = () => todos().filter((t) => t.ruleId);
  await until(() => rule().length);
  await w.evaluate(() => document.querySelector('#recur-dlg').close());
  await soon(async () => (await vis()).includes('매일 운동') && rule().some((t) => t.time === '09:00'), '반복 할 일', rule);
  await w.evaluate((d) => openDaily(d), Y(1));
  await soon(async () => (await vis()).includes('매일 운동'), '내일에도 생김', vis);
  await w.evaluate(() => openDaily(todayStr()));
  // 설정 하나씩
  const open = async (tab) => {
    await w.evaluate(() => {
      document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    });
    await w.click('#btn-settings');
    await Z(250);
  };
  const showAll = () => w.evaluate(() => document.querySelectorAll('#set-body [hidden]').forEach((x) => 0));
  const tabs = async () => w.locator('#set-tabs button').allTextContents();
  await open();
  console.log('   탭', (await tabs()).join(' '));
  const at = async (id) => {
    for (const b of await w.locator('#set-tabs button').all()) {
      if (await w.isVisible(id)) return true;
      await b.click();
      await Z(60);
    }
    return w.isVisible(id);
  };
  ok(await at('#set-theme'), '설정 열기');
  await w.selectOption('#set-theme', 'dark').catch(async () => {
    await w.click('#set-theme [data-v=dark]');
  });
  await at('#set-size');
  await w
    .selectOption('#set-size', '20')
    .catch(async () => console.log('   글자 크기 선택지', await w.evaluate(() => document.querySelector('#set-size').outerHTML.slice(0, 200))));
  await at('#set-format');
  await w.selectOption('#set-format', 'md').catch(async () => {
    await w.click('#set-format [data-v=md]');
  });
  await at('#set-tpl-on');
  await w.check('#set-tpl-on');
  await w.fill('#set-tpl-text', '## 양식 제목\n- 하나');
  await w.click('#settings-save');
  const set = () => w.evaluate(() => api.settings.get());
  await soon(
    async () => {
      const s = await set();
      return s.theme === 'dark' && s.defaultFormat === 'md' && s.template.enabled && /양식 제목/.test(s.template.default);
    },
    '설정 저장',
    async () => (({ theme, defaultFormat, template }) => [theme, defaultFormat, template])(await set()),
  );
  const bg = () => w.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await soon(async () => (await bg()).match(/\d+/g).every((c) => c < 80), '어두운 화면', bg);
  await w.evaluate((d) => openDaily(d), Y(2));
  await soon(async () => /양식 제목/.test(await w.inputValue('#md-src')), '빈 날에 양식');
  await w.evaluate(() => flush({ force: true }));
  ok(!fs.existsSync(`${notes}/daily/${Y(2)}.md`), '손대지 않으면 저장 안 함');
  await w.evaluate(() => openDaily(todayStr()));
  // 빠른 메모
  await app.evaluate(({ Menu }) => 0);
  const q0 = app.waitForEvent('window', { timeout: 6000 }).catch(() => null);
  await w.evaluate(() => 0);
  await app.evaluate(({ globalShortcut, app, Menu }) => {
    const o = Menu.buildFromTemplate;
    Menu.buildFromTemplate = (t) => {
      const m = o.call(Menu, t);
      global.__m = t;
      m.popup = () => {};
      return m;
    };
  });
  await w.evaluate(() => api.win.menu());
  await app.evaluate(() => global.__m.find((x) => x.label === '빠른 메모').click());
  const q = await q0;
  ok(!!q, '빠른 메모 창');
  if (q) {
    await q.waitForLoadState();
    await Z(400);
    await q.locator('textarea, input').first().fill('빠른 글 하나');
    await q.keyboard.press('Enter');
    const today = async () => (await w.evaluate(() => api.daily.read(todayStr()))).content;
    await soon(async () => /빠른 글 하나/.test(await today()), '빠른 메모가 오늘에', today);
  }
  // 화면이 죽었을 때
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((x) => /index\.html/.test(x.webContents.getURL()))
      .webContents.forcefullyCrashRenderer(),
  );
  let alive = '';
  const t0 = Date.now();
  await until(async () => {
    alive = await app.evaluate(async ({ BrowserWindow }) => {
      const x = BrowserWindow.getAllWindows().find((x) => /index\.html/.test(x.webContents.getURL()));
      return x.webContents.isCrashed() ? 'crashed' : x.webContents.executeJavaScript("document.querySelector('#note-title').textContent");
    });
    return /월/.test(alive);
  });
  ok(/월/.test(alive), `화면이 죽으면 다시 불러옴 (${((Date.now() - t0) / 1000).toFixed(1)}초)`, alive);
  await app.close();
  ({ app, w, notes } = await start(home));
  ok((await w.evaluate(() => api.settings.get())).theme === 'dark', '다시 켜도 설정 유지');
  // 백업
  const bk = T('bk');
  let r = await w.evaluate((d) => api.backup.now({ dir: d, keep: 3 }), bk);
  const z = fs.readdirSync(bk, { recursive: true }).find((x) => /\.zip$/.test(x));
  ok(r.ok && z, '백업 ' + z, r);
  if (z) {
    const t = require('child_process')
      .spawnSync(process.platform === 'win32' ? 'python' : 'python3', [
        '-c',
        'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip(),len(z.namelist()))',
        path.join(bk, z),
      ])
      .stdout.toString()
      .trim();
    ok(/^None/.test(t), '백업 파일 열림 ' + t);
  }
  // 저장 폴더 바꾸기
  const nd = T('nd') + '/새 폴더';
  r = await w.evaluate((d) => api.settings.set({ dataDir: d, copyData: true }), nd);
  await soon(
    async () => fs.existsSync(nd + '/todos.json') && (await w.evaluate(() => api.todos.get())).length >= 4,
    '저장 폴더 옮기기',
    () => fs.existsSync(nd) && fs.readdirSync(nd),
  );
  await w.evaluate(() => api.daily.write('2024-01-01', '새 폴더 글', 'md'));
  ok(fs.existsSync(nd + '/daily/2024-01-01.md'), '새 폴더에 저장');
  // 잠금
  ok(!(await w.evaluate(() => api.lock.set('12'))).ok, '짧은 PIN 거절');
  await w.evaluate(() => api.lock.set('1234'));
  await app.close();
  ({ app, w } = await start(home));
  ok(await w.isVisible('#lock-screen'), '켤 때 잠김');
  ok(
    !(await w.evaluate(() => document.querySelector('#app').innerText.includes('빠른 글 하나') && getComputedStyle(document.querySelector('#lock-screen')).opacity < 1)),
    '잠긴 화면이 덮음',
  );
  const lp = async (p) => {
    await w.fill('#lock-pin', p);
    await w.click('#lock-go');
    await until(async () => (await w.inputValue('#lock-pin')) === ''); // 확인하면 칸을 비운다
  };
  await lp('0000');
  ok((await w.isVisible('#lock-screen')) && (await w.textContent('#lock-msg')).length > 0, '틀린 PIN: ' + (await w.textContent('#lock-msg')));
  for (let i = 0; i < 4; i++) await lp('000' + i);
  await lp('1234');
  ok(await w.isVisible('#lock-screen'), '5번 틀리면 잠깐 기다림: ' + (await w.textContent('#lock-msg')));
  ok(!w.errs.length, '화면 오류 없음', w.errs);
  await app.close();
});
