// 날짜 넘기는 단축키가 글 쓰는 데 쓰는 키와 부딪치지 않는지 (맥의 ⌥ ← → 는 낱말 단위로 움직이는 키)
const { start, ok, soon, Z, Y, run, END, CMD, MAC } = require('./h.cjs');
run(async () => {
  const { app, w } = await start();
  const date = () => w.evaluate(() => noteDate(current));
  const text = () => w.textContent('#editor');
  await w.click('#editor');
  await w.keyboard.type('one two three');
  if (MAC) {
    await w.keyboard.press('Alt+ArrowLeft');
    await w.keyboard.type('X');
    ok((await date()) === Y() && (await text()) === 'one two Xthree', '맥: ⌥← 는 앞 낱말로', [await date(), await text()]);
    await w.keyboard.press('Shift+Alt+ArrowRight');
    await w.keyboard.type('4');
    ok((await date()) === Y() && (await text()) === 'one two X4', '맥: ⇧⌥→ 는 낱말 고르기', [await date(), await text()]);
    await w.keyboard.press('Control+KeyA');
    await w.keyboard.press('Control+KeyF');
    await w.keyboard.press('Control+KeyD');
    const at = await w.evaluate(() => document.activeElement.id);
    ok((await date()) === Y() && at === 'editor' && (await text()) === 'oe two X4', '맥: ⌃A ⌃F ⌃D 는 커서 옮기기와 지우기', [at, await text()]);
    await w.keyboard.press(END);
  }
  const [prev, next] = MAC ? ['Meta+BracketLeft', 'Meta+BracketRight'] : ['Alt+ArrowLeft', 'Alt+ArrowRight'];
  await w.keyboard.press(prev);
  await soon(async () => (await date()) === Y(-1), '쓰던 중에 이전 날로', date);
  await w.keyboard.press(next);
  await soon(
    async () => (await date()) === Y() && /two/.test(await text()),
    '다음 날로 돌아오면 쓰던 글이 그대로',
    async () => [await date(), await text()],
  );
  await w.keyboard.press(CMD + '+KeyF');
  const at = () => w.evaluate(() => document.activeElement.id);
  await soon(async () => (await at()) === 'search', '찾기', at);
  await w.evaluate(() => openDaily('2021-02-03'));
  await Z(300);
  await w.keyboard.press(CMD + '+KeyD');
  await soon(async () => (await date()) === Y(), '오늘로', date);
  await w.evaluate(() => document.activeElement.blur());
  await w.keyboard.press('Alt+ArrowLeft');
  await soon(async () => (await date()) === Y(-1), '글을 쓰지 않을 때는 어디서나 Alt(⌥) ← 도 됨', date);
  await w.keyboard.press('F1');
  await Z(300);
  const row = await w.evaluate(() => {
    const dd = [...document.querySelectorAll('#help-dlg dd')].find((x) => x.textContent === '이전 날, 다음 날');
    return [dd.previousElementSibling.textContent, document.querySelector('#btn-prev-day').title];
  });
  ok(JSON.stringify(row) === JSON.stringify(MAC ? ['⌘ [ ]', '이전 날 (⌘ + [)'] : ['Alt ← →', '이전 날 (Alt + ←)']), '도움말과 단추 설명도 그 컴퓨터에 맞게', row);
  await w.keyboard.press('Escape');
  await w.click('#editor');
  await w.keyboard.press(END);
  ok(!w.errs.length, '화면 오류 없음', w.errs);
  await app.close().catch(() => {});
});
