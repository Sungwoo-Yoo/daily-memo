const { start, ok, soon, Z, until, T, Y, run, fs, path, END, CMD } = require('./h.cjs');
run(async () => {
  const { app, w, notes } = await start();
  const f = (e) => path.join(notes, `daily/${Y()}.${e}`);
  const read = (e) => (fs.existsSync(f(e)) ? fs.readFileSync(f(e), 'utf8') : '');
  const saved = async () => {
    await w.evaluate(() => flush({ force: true }));
  };
  const sel = (t) =>
    w.evaluate((t) => {
      const e = document.querySelector('#editor');
      const k = document.createTreeWalker(e, 4);
      let x;
      while ((x = k.nextNode())) {
        const i = x.nodeValue.indexOf(t);
        if (i >= 0) {
          const s = getSelection();
          s.setBaseAndExtent(x, i, x, i + t.length);
          return true;
        }
      }
      return false;
    }, t);
  await w.click('#editor');
  await w.keyboard.type('첫 줄 굵게 기울임 밑줄 취소 형광 빨강');
  await w.keyboard.press('Enter');
  await w.keyboard.type('둘째 #태그하나 [[프로젝트]] 😀');
  await soon(
    () => /둘째/.test(read('html')),
    '쓰면 저절로 저장',
    () => read('html'),
  );
  await soon(async () => /저장됨/.test(await w.textContent('#save-state')), '저장됨 표시');
  const cmds = await w.evaluate(() => [...document.querySelectorAll('#toolbar [data-cmd]')].map((b) => b.dataset.cmd));
  console.log('   단추', cmds.join(' '));
  for (const [t, c, re] of [
    ['굵게', 'bold', /<(b|strong)[ >]|font-weight/],
    ['기울임', 'italic', /<(i|em)[ >]|font-style/],
    ['밑줄', 'underline', /<u[ >]|underline/],
    ['취소', 'strikeThrough', /<(s|strike|del)[ >]|line-through/],
    ['형광', 'hiliteColor', /background/],
  ]) {
    if (!cmds.includes(c)) {
      console.log('   단추 없음', c);
      continue;
    }
    await sel(t);
    await w.click(`#toolbar [data-cmd="${c}"]`);
    await saved();
    ok(re.test(fs.readFileSync(f('html'), 'utf8')), '서식: ' + t);
  }
  await w.click('#editor');
  await w.keyboard.press(END);
  await w.keyboard.press('Enter');
  for (const c of ['checklist', 'insertUnorderedList', 'insertOrderedList', 'insertHorizontalRule'])
    if (cmds.includes(c)) {
      await w.click(`#toolbar [data-cmd="${c}"]`);
      await w.keyboard.type('항목 ' + c);
      await w.keyboard.press('Enter');
      await w.keyboard.press('Enter');
    }
  await saved();
  const h = fs.readFileSync(f('html'), 'utf8');
  ok(/<ul/.test(h) && /<ol/.test(h) && /<hr/.test(h) && /checklist/.test(h), '목록 · 번호 · 가로줄 · 체크', h);
  const cb = w.locator('#editor input[type=checkbox]').first();
  if (await cb.count()) {
    await cb.click();
    await saved();
    ok(/checked/.test(fs.readFileSync(f('html'), 'utf8')), '체크 표시가 저장됨');
  }
  // 이미지
  const png = await w.evaluate(async () => {
    const c = new OffscreenCanvas(3000, 1000);
    const g = c.getContext('2d');
    for (let i = 0; i < 300; i++) {
      g.fillStyle = `hsl(${i * 7},70%,50%)`;
      g.fillRect(i * 10, 0, 10, 1000);
    }
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  });
  const pf = T('i') + '/사진.png';
  fs.writeFileSync(pf, Buffer.from(png));
  await w.setInputFiles('#img-file', pf);
  const im = () => /memo:\/\/asset\/([\w.-]+)/.exec(read('html'));
  await soon(
    async () => (await saved(), im() && fs.existsSync(path.join(notes, 'attachments', im()[1]))),
    '이미지 넣기',
    () => read('html').slice(-300),
  );
  const wide = () => w.evaluate(() => document.querySelector('#editor img')?.naturalWidth);
  await soon(async () => (await wide()) === 2560, '이미지가 줄어서 보임', wide);
  // 이미지 넣는 사이 다른 메모
  await w.evaluate(() => {
    window.__c = compressImage;
    compressImage = async (x) => {
      await new Promise((r) => setTimeout(r, 900));
      return window.__c(x);
    };
  });
  await w.setInputFiles('#img-file', pf);
  await Z(150);
  await w.evaluate((d) => openDaily(d), Y(-1));
  await until(async () => /다른 메모/.test(await w.textContent('#toast')));
  ok(
    !(await w.evaluate(() => document.querySelector('#editor').innerHTML)).includes('img') && /다른 메모/.test(await w.textContent('#toast')),
    '이미지 줄이는 사이 다른 날로 옮기면 넣지 않음',
    await w.textContent('#toast'),
  );
  await w.evaluate(() => {
    compressImage = window.__c;
  });
  // 어제 메모, 서식 ↔ 마크다운
  await w.click('#editor');
  await w.keyboard.type('어제 글 #태그하나');
  await saved();
  await w.evaluate(() => openDaily(todayStr()));
  // 서식 ↔ 마크다운 단추를 누르고, 물으면 그렇다고 한다
  const swap = async () => {
    await w.click('#btn-format');
    const d = w.locator('dialog[open]');
    const t = await d.innerText();
    await d.locator('button').last().click();
    return t;
  };
  console.log('   물음:', (await swap()).slice(0, 80).replace(/\n/g, ' '));
  await soon(
    () => fs.existsSync(f('md')) && !fs.existsSync(f('html')),
    '마크다운으로 바꾸기',
    () => fs.readdirSync(notes + '/daily'),
  );
  const md = fs.readFileSync(f('md'), 'utf8');
  ok(/\*\*굵게\*\*/.test(md) && /- \[ \]/.test(md) && /!\[.*\]\(memo:/.test(md) && /~~취소~~/.test(md), '바꾼 내용', md);
  await w.evaluate(() => {
    const t = document.querySelector('#md-src');
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
  });
  await w.keyboard.type('\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n\n```\ncode <b>\n```\n<script>window.__x=1</script><img src=x onerror="window.__x=1">');
  await saved();
  const pv = () => w.evaluate(() => document.querySelector('#md-preview').innerHTML);
  await soon(async () => /<table/.test(await pv()) && /<pre/.test(await pv()), '미리보기: 표 · 코드', pv);
  ok(!/<script/.test(await pv()) && !(await w.evaluate(() => window.__x)), '미리보기: 스크립트 막음', await pv());
  await swap();
  await soon(
    () => /굵게/.test(read('html')) && /<table/.test(read('html')) && !fs.existsSync(f('md')),
    '다시 서식으로',
    () => [fs.readdirSync(notes + '/daily'), read('html').slice(-300)],
  );
  ok(!/onerror|<script/.test(read('html')), '서식으로 바꿔도 스크립트 막음', read('html').slice(-300));
  // 자주 보는 메모, 링크, 태그, 검색
  const onTitle = () => until(() => w.evaluate(() => current.kind === 'pinned' && document.activeElement.id === 'pinned-title'));
  await w.click('#btn-new-pinned');
  await onTitle();
  await w.keyboard.type('프로젝트');
  await w.click('#editor');
  await w.keyboard.type('프로젝트 글 #태그둘 [[' + Y() + ']]');
  await saved();
  const has = (at, re, not) => async () => {
    const t = await w.textContent(at);
    return re.test(t) && !(not && not.test(t));
  };
  await soon(has('#pinned-list', /프로젝트/), '자주 보는 메모 만들기');
  await w.evaluate(() => openDaily(todayStr()));
  await soon(has('#backlinks', /프로젝트/), '이 메모를 언급한 메모');
  await soon(async () => (await has('#tag-list', /태그하나/)()) && (await has('#tag-list', /태그둘/)()), '태그 목록');
  const tree = () => w.textContent('#tree');
  await w.fill('#search', '#태그하나');
  await soon(has('#tree', /어제 글/), '태그로 찾기', tree);
  await w.fill('#search', '프로젝트 글');
  await soon(has('#tree', /프로젝트 글/, /어제 글/), '검색', tree);
  await w.fill('#search', '없는말없는말');
  await soon(has('#tree', /메모가 없어요/), '찾는 말이 없으면 없다고', tree);
  await w.fill('#search', '');
  await w.evaluate(() => openLink('프로젝트'));
  const title = () => w.inputValue('#pinned-title');
  await soon(async () => (await title()) === '프로젝트', '링크로 열기', title);
  await w.evaluate(() => openDaily(todayStr()));
  await w.click('#btn-add-note');
  await onTitle();
  await w.keyboard.type('회의록');
  await w.click('#editor');
  await w.keyboard.type('회의 글');
  await saved();
  ok(
    fs.readdirSync(notes + '/pinned').some((x) => x.startsWith('d' + Y())),
    '날짜 아래에 메모 추가',
  );
  await soon(has('#tree', /회의록/), '목록에 보임', tree);
  // 깨진 파일 / 사본이 있어도 검색
  fs.writeFileSync(notes + '/pinned/broken.json', '{깨짐');
  const pj = fs.readdirSync(notes + '/pinned').find((x) => x.startsWith('p'));
  fs.copyFileSync(notes + '/pinned/' + pj, notes + '/pinned/' + pj.replace('.json', '-copy.json'));
  fs.writeFileSync(notes + '/pinned/zz.json', JSON.stringify({ id: 'gone', title: 'x', content: 'y' }));
  await w.fill('#search', '회의 글');
  await soon(has('#tree', /회의 글/), '깨진 · 복사된 파일이 있어도 검색', tree);
  await w.fill('#search', '');
  for (const x of ['broken.json', 'zz.json', pj.replace('.json', '-copy.json')]) fs.unlinkSync(notes + '/pinned/' + x);
  // 기록 · 휴지통
  await w.evaluate(() => openDaily(todayStr()));
  await w.click('#btn-history');
  await soon(() => w.evaluate(() => document.querySelectorAll('#history-list .nav-item').length > 0), '버전 기록');
  await w.evaluate(() => document.querySelector('#history-dlg').close());
  await w.evaluate(async () => {
    await openLink('회의록');
  });
  await until(async () => (await title()) === '회의록');
  const kept = async () => (await w.evaluate(() => api.pinned.list())).some((p) => p.title === '회의록');
  await w.click('#btn-delete-pinned');
  await w.locator('dialog[open] button', { hasText: '휴지통으로' }).click();
  await until(async () => !(await kept()));
  await w.click('#btn-trash');
  await soon(has('#trash-list', /회의록/), '지우면 휴지통에');
  await w.locator('#trash-list button', { hasText: '복원' }).first().click();
  await soon(kept, '휴지통에서 복원');
  await w.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  // 모아보기
  await w.evaluate(() => openDaily(todayStr()));
  await w.click('#btn-range');
  await soon(has('#range-body', /굵게/), '한 주 모아보기');
  const week = await w.textContent('#range-title');
  await w.click('#range-mode [data-v=month]');
  await soon(async () => /월/.test(await w.textContent('#range-title')) && (await w.textContent('#range-title')) !== week, '한 달');
  await w.click('#range-mode [data-v=year]');
  await soon(has('#range-body', /자를 썼어요/), '한 해 기록');
  console.log('     ', await w.textContent('.year-sum'));
  // 1월 1일에는 앞에서 적은 "어제" 메모가 지난해에 있다 → 두 해 전으로 간다
  const y = Number((await w.textContent('#range-title')).match(/\d+/)[0]);
  for (const n of [1, 2]) {
    await w.click('#range-prev');
    await until(async () => (await w.textContent('#range-title')).includes(`${y - n}년`));
  }
  await soon(has('#range-body', /아직 메모가 없어요/), '메모가 없는 해');
  await w.evaluate(() => document.querySelector('#range-dlg').close());
  // 내보내기
  const out = T('out');
  const save = (p) =>
    app.evaluate(({ dialog, shell }, p) => {
      dialog.showSaveDialog = async () => ({ filePath: p });
      dialog.showOpenDialog = async () => ({ filePaths: [p] });
      shell.openPath = async () => '';
      shell.showItemInFolder = () => {};
    }, p);
  for (const k of ['md', 'html', 'pdf']) {
    await save(`${out}/메모.${k}`);
    await w.evaluate((k) => exportCurrent(k), k);
    const b = fs.existsSync(`${out}/메모.${k}`) && fs.readFileSync(`${out}/메모.${k}`);
    ok(
      b &&
        b.length > 200 &&
        (k !== 'pdf' || b.slice(0, 4) == '%PDF') &&
        (k !== 'html' || /data:image/.test(b)) &&
        (k !== 'md' || fs.readdirSync(out + '/메모_images').length === 1),
      `${k} 로 내보내기 (${b && b.length})`,
    );
  }
  await save('/proc/없는곳/x.pdf');
  await w.evaluate(() => exportCurrent('pdf'));
  await soon(has('#toast', /내보내지 못했어요/), '내보내기 실패를 알림');
  await save(out);
  await w.evaluate(() => exportAllNotes());
  const all = fs.readdirSync(out).find((x) => x.startsWith('DailyMemo-'));
  ok(
    all && fs.readdirSync(`${out}/${all}/날짜별`).length === 3 && fs.readdirSync(`${out}/${all}/자주 보는 메모`).length === 1,
    '모두 내보내기',
    all && fs.readdirSync(`${out}/${all}/날짜별`),
  );
  // 실행 취소, 모두 지우기
  await w.evaluate(() => openDaily('2020-02-29'));
  await Z(300);
  await w.click('#editor');
  await w.keyboard.type('지울 글');
  await saved();
  await w.keyboard.press(CMD + '+a');
  await w.keyboard.press('Delete');
  await saved();
  ok(!fs.existsSync(notes + '/daily/2020-02-29.html'), '다 지우면 파일도 없어짐');
  await w.keyboard.press(CMD + '+z');
  await saved();
  ok(fs.existsSync(notes + '/daily/2020-02-29.html'), '실행 취소');
  // 제목: 다른 곳에서 바뀐 것을 되돌리지 않음
  await w.evaluate(() => openLink('프로젝트'));
  await Z(400);
  await w.evaluate(async () => {
    document.querySelector('#editor').focus();
    document.execCommand('insertText', false, '더');
    await api.pinned.write({ id: current.id, title: '바뀐 제목' });
    await flush({ force: true });
  });
  const now = async () => (await w.evaluate(() => api.pinned.read(current.id))).title;
  await soon(
    async () => (await title()) === '바뀐 제목' && (await now()) === '바뀐 제목',
    '글만 고칠 때 바뀐 제목 유지',
    async () => [await title(), await now()],
  );
  await w.fill('#pinned-title', '또 바꿈');
  await saved();
  await soon(async () => (await now()) === '또 바꿈', '제목 바꾸기', now);
  // 쓰자마자 창 닫기
  await w.evaluate(() => openDaily('2021-03-01'));
  await Z(300);
  await w.click('#editor');
  await w.keyboard.type('닫기 직전 글');
  await app
    .evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((x) => x.isVisible())
        .close(),
    )
    .catch(() => {});
  await soon(() => /닫기 직전 글/.test(fs.readFileSync(notes + '/daily/2021-03-01.html', 'utf8')), '쓰자마자 창을 닫아도 저장');
  ok(!w.errs.length, '화면 오류 없음', w.errs);
  await Promise.race([app.close().catch(() => {}), Z(4000)]);
});
