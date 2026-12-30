// 날짜 넘기는 단축키가 글 쓰는 데 쓰는 키와 부딪치지 않는지 (맥의 ⌥ ← → 는 낱말 단위로 움직이는 키)
const { start, ok, Z, Y, run, END, MAC } = require('./h.cjs');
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
  }
  const [prev, next] = MAC ? ['Meta+BracketLeft', 'Meta+BracketRight'] : ['Alt+ArrowLeft', 'Alt+ArrowRight'];
  await w.keyboard.press(prev);
  await Z(500);
  ok((await date()) === Y(-1), '쓰던 중에 이전 날로', await date());
  await w.keyboard.press(next);
  await Z(500);
  ok((await date()) === Y() && /^one two/.test(await text()), '다음 날로 돌아오면 쓰던 글이 그대로', [await date(), await text()]);
  await w.evaluate(() => document.activeElement.blur());
  await w.keyboard.press('Alt+ArrowLeft');
  await Z(500);
  ok((await date()) === Y(-1), '글을 쓰지 않을 때는 어디서나 Alt(⌥) ← 도 됨', await date());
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
