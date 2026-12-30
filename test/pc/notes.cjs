const { start, ok, Z, until, T, Y, run, fs, path, END, CMD } = require('./h.cjs');
run(async () => {
  const { app, w, notes } = await start();
  const f = (e) => path.join(notes, `daily/${Y()}.${e}`);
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
  await Z(1500);
  ok(fs.existsSync(f('html')) && /둘째/.test(fs.readFileSync(f('html'), 'utf8')), '쓰면 저절로 저장');
  ok(/저장됨/.test(await w.textContent('#save-state')), '저장됨 표시');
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
  let h = fs.readFileSync(f('html'), 'utf8');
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
  await Z(1500);
  await saved();
  h = fs.readFileSync(f('html'), 'utf8');
  const im = /memo:\/\/asset\/([\w.-]+)/.exec(h);
  ok(im && fs.existsSync(path.join(notes, 'attachments', im[1])), '이미지 넣기');
  ok(
    (await w.evaluate(() => document.querySelector('#editor img')?.naturalWidth)) === 2560,
    '이미지가 줄어서 보임',
    await w.evaluate(() => document.querySelector('#editor img')?.naturalWidth),
  );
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
  await Z(300);
  await w.click('#btn-format');
  await Z(500);
  const dlg = await w.evaluate(() => document.querySelector('dialog[open]')?.innerText);
  if (dlg) {
    console.log('   물음:', dlg.slice(0, 80).replace(/\n/g, ' '));
    await w.locator('dialog[open] button.primary-btn, dialog[open] button').last().click();
  }
  await Z(700);
  ok(fs.existsSync(f('md')) && !fs.existsSync(f('html')), '마크다운으로 바꾸기');
  const md = fs.readFileSync(f('md'), 'utf8');
  ok(/\*\*굵게\*\*/.test(md) && /- \[ \]/.test(md) && /!\[.*\]\(memo:/.test(md) && /~~취소~~/.test(md), '바꾼 내용', md);
  await w.evaluate(() => {
    const t = document.querySelector('#md-src');
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
  });
  await w.keyboard.type('\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n\n```\ncode <b>\n```\n<script>window.__x=1</script><img src=x onerror="window.__x=1">');
  await saved();
  await Z(500);
  ok(
    await w.evaluate(
      () => !!document.querySelector('#md-preview table') && !!document.querySelector('#md-preview pre') && !window.__x && !document.querySelector('#md-preview script'),
    ),
    '미리보기: 표 · 코드 · 스크립트 막음',
  );
  await w.click('#btn-format');
  await Z(600);
  if (await w.evaluate(() => !!document.querySelector('dialog[open]'))) await w.locator('dialog[open] button').last().click();
  await Z(600);
  h = fs.existsSync(f('html')) && fs.readFileSync(f('html'), 'utf8');
  ok(h && /굵게/.test(h) && /<table/.test(h) && !/onerror|<script/.test(h), '다시 서식으로', h && h.slice(-300));
  // 자주 보는 메모, 링크, 태그, 검색
  await w.click('#btn-new-pinned');
  await Z(500);
  await w.keyboard.type('프로젝트');
  await w.click('#editor');
  await w.keyboard.type('프로젝트 글 #태그둘 [[' + Y() + ']]');
  await saved();
  await Z(400);
  ok((await w.textContent('#pinned-list')).includes('프로젝트'), '자주 보는 메모 만들기');
  await w.evaluate(() => openDaily(todayStr()));
  await Z(900);
  ok((await w.textContent('#backlinks')).includes('프로젝트'), '이 메모를 언급한 메모');
  ok(/태그하나/.test(await w.textContent('#tag-list')) && /태그둘/.test(await w.textContent('#tag-list')), '태그 목록');
  await w.fill('#search', '#태그하나');
  await Z(600);
  const tr = await w.textContent('#tree');
  ok(/어제 글/.test(tr), '태그로 찾기', tr);
  await w.fill('#search', '프로젝트 글');
  await Z(600);
  ok(/프로젝트/.test(await w.textContent('#tree')), '검색');
  await w.fill('#search', '없는말없는말');
  await Z(500);
  console.log('   결과 없음:', (await w.textContent('#tree')).slice(0, 60));
  await w.fill('#search', '');
  await w.evaluate(() => openLink('프로젝트'));
  await Z(400);
  ok((await w.inputValue('#pinned-title')) === '프로젝트', '링크로 열기');
  await w.evaluate(() => openDaily(todayStr()));
  await Z(300);
  await w.click('#btn-add-note');
  await Z(500);
  await w.keyboard.type('회의록');
  await w.click('#editor');
  await w.keyboard.type('회의 글');
  await saved();
  ok(
    fs.readdirSync(notes + '/pinned').some((x) => x.startsWith('d' + Y())),
    '날짜 아래에 메모 추가',
  );
  ok(/회의록/.test(await w.textContent('#tree')), '목록에 보임');
  // 깨진 파일 / 사본이 있어도 검색
  fs.writeFileSync(notes + '/pinned/broken.json', '{깨짐');
  const pj = fs.readdirSync(notes + '/pinned').find((x) => x.startsWith('p'));
  fs.copyFileSync(notes + '/pinned/' + pj, notes + '/pinned/' + pj.replace('.json', '-copy.json'));
  fs.writeFileSync(notes + '/pinned/zz.json', JSON.stringify({ id: 'gone', title: 'x', content: 'y' }));
  await w.fill('#search', '회의 글');
  await Z(600);
  ok(/회의록/.test(await w.textContent('#tree')), '깨진 · 복사된 파일이 있어도 검색');
  await w.fill('#search', '');
  for (const x of ['broken.json', 'zz.json', pj.replace('.json', '-copy.json')]) fs.unlinkSync(notes + '/pinned/' + x);
  // 기록 · 휴지통
  await w.evaluate(() => openDaily(todayStr()));
  await Z(300);
  await w.click('#btn-history');
  await Z(600);
  ok((await w.evaluate(() => document.querySelectorAll('#history-list .nav-item, #history-list button').length)) > 0, '버전 기록');
  await w.evaluate(() => document.querySelector('#history-dlg').close());
  await w.evaluate(async () => {
    await openLink('회의록');
  });
  await Z(400);
  await w.click('#btn-delete-pinned');
  await Z(300);
  await w.locator('dialog[open] button', { hasText: '휴지통으로' }).click();
  await Z(500);
  await w.click('#btn-trash');
  await Z(400);
  ok(/회의록/.test(await w.textContent('#trash-list')), '지우면 휴지통에');
  await w.locator('#trash-list button', { hasText: '복원' }).first().click();
  await Z(500);
  ok(
    (await w.evaluate(() => api.pinned.list())).some((p) => p.title === '회의록'),
    '휴지통에서 복원',
  );
  await w.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  // 모아보기
  await w.evaluate(() => openDaily(todayStr()));
  await w.click('#btn-range');
  await Z(500);
  ok(/굵게/.test(await w.textContent('#range-body')), '한 주 모아보기');
  await w.click('#range-mode [data-v=month]');
  await Z(400);
  ok(/12월|월/.test(await w.textContent('#range-title')), '한 달');
  await w.click('#range-mode [data-v=year]');
  await Z(400);
  ok(/자를 썼어요/.test(await w.textContent('#range-body')), '한 해 기록 ' + (await w.textContent('.year-sum')));
  await w.click('#range-prev');
  await Z(300);
  ok(/아직 메모가 없어요/.test(await w.textContent('#range-body')), '지난해');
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
  ok(/내보내지 못했어요/.test(await w.textContent('#toast')), '내보내기 실패를 알림');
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
  await Z(200);
  ok((await w.inputValue('#pinned-title')) === '바뀐 제목' && (await w.evaluate(() => api.pinned.read(current.id))).title === '바뀐 제목', '글만 고칠 때 바뀐 제목 유지');
  await w.fill('#pinned-title', '또 바꿈');
  await saved();
  ok((await w.evaluate(() => api.pinned.read(current.id))).title === '또 바꿈', '제목 바꾸기');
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
  await Z(2500);
  ok(fs.existsSync(notes + '/daily/2021-03-01.html') && /닫기 직전 글/.test(fs.readFileSync(notes + '/daily/2021-03-01.html', 'utf8')), '쓰자마자 창을 닫아도 저장');
  ok(!w.errs.length, '화면 오류 없음', w.errs);
  await Promise.race([app.close().catch(() => {}), Z(4000)]);
});
