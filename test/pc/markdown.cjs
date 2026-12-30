// PC: 마크다운 편집 · 나란히 · 보기, 사진 넣었을 때 안내
const { start, ok, Z, T, Y, run, fs, path, END, WORD } = require('./h.cjs');
run(async () => {
  const { w, notes } = await start();
  const png = await w.evaluate(async () => {
    const c = new OffscreenCanvas(500, 300);
    const g = c.getContext('2d');
    g.fillStyle = 'teal';
    g.fillRect(0, 0, 500, 300);
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  });
  const pf = T('i') + '/사진.png';
  fs.writeFileSync(pf, Buffer.from(png));
  await w.click('#btn-format');
  await Z(500);
  if (await w.evaluate(() => !!document.querySelector('dialog[open]'))) await w.locator('dialog[open] button').last().click();
  await Z(400);
  const st = () =>
    w.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const a = r('#md-src'),
        b = r('#md-preview'),
        i = document.querySelector('#md-preview img');
      return {
        view: document.querySelector('#md-wrap').dataset.view,
        src: a.width > 0,
        pre: b.width > 0,
        over: a.width && b.width ? Math.max(0, a.right - b.left) : 0,
        bar: document.querySelector('#toolbar').offsetHeight > 0,
        pic: i ? i.naturalWidth : 0,
        toast: document.querySelector('#toast').classList.contains('show') ? document.querySelector('#toast').innerText.replace(/\n/g, ' ') : '',
      };
    });
  const tab = async (v) => {
    await w.click(`#md-view [data-v="${v}"]`);
    await Z(400);
  };
  let s = await st();
  ok(s.view === 'split' && s.src && s.pre && s.over <= 1 && s.bar, '처음은 나란히: 두 칸이 겹치지 않음', s);
  await w.click('#md-src');
  await w.keyboard.type('첫 줄\n');
  await w.setInputFiles('#img-file', pf);
  await Z(1500);
  s = await st();
  ok(s.pic === 500 && !s.toast, '나란히에서 사진: 바로 보이고 안내는 없음', s);
  await tab('edit');
  s = await st();
  ok(s.src && !s.pre && s.bar, '편집: 글만', s);
  await w.click('#md-src');
  await w.keyboard.press(END);
  await w.setInputFiles('#img-file', pf);
  await Z(1500);
  s = await st();
  ok(/사진은 "보기"에서/.test(s.toast), '편집에서 사진을 넣으면 안내', s);
  await w.click('#toast button');
  await Z(600);
  s = await st();
  ok(s.view === 'preview' && !s.src && s.pre && s.pic === 500 && !s.bar && !s.toast, '안내의 보기: 사진이 보이고 꾸미기 줄은 숨음', s);
  ok((await w.evaluate(() => document.querySelector('#md-view .on').dataset.v)) === 'preview', '보기 단추가 켜짐');
  await w.reload();
  await Z(1200);
  s = await st();
  ok(s.view === 'preview' && !s.bar && s.pic === 500, '다시 열어도 보기 그대로', s);
  await tab('edit');
  s = await st();
  ok(s.bar && s.src, '편집으로 돌아오면 꾸미기 줄이 다시', s);
  await w.click('#md-src');
  await w.keyboard.press(END);
  await w.keyboard.type('굵게');
  await w.keyboard.press(WORD);
  await w.click('#toolbar [data-cmd="bold"]');
  await w.evaluate(() => flush({ force: true }));
  ok(
    /\*\*굵게\*\*/.test(fs.readFileSync(path.join(notes, `daily/${Y()}.md`), 'utf8')),
    '꾸미기도 그대로 됨',
    fs.readFileSync(path.join(notes, `daily/${Y()}.md`), 'utf8'),
  );
  await tab('preview');
  await w.click('#btn-format');
  await Z(500);
  await w.locator('dialog[open] button').last().click();
  await Z(700);
  s = await st();
  ok(
    s.bar &&
      (await w.evaluate(
        () => [...document.querySelectorAll('#editor img')].every((i) => i.naturalWidth === 500) && document.querySelectorAll('#editor img').length === 2,
      )),
    '보기에서 서식으로 바꾸면 꾸미기 줄이 다시 보이고 사진도 글 사이에',
    s,
  );
});
