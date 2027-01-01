// PC: 마크다운 편집 · 나란히 · 보기, 사진 넣었을 때 안내
const { start, ok, soon, Z, T, Y, run, fs, path, END, WORD } = require('./h.cjs');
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
  };
  // 화면이 그렇게 될 때까지 기다렸다가 적는다
  const see = (f, m) => soon(async () => f(await st()), m, st);
  await see((s) => s.view === 'split' && s.src && s.pre && s.over <= 1 && s.bar, '처음은 나란히: 두 칸이 겹치지 않음');
  // 코드 · 표처럼 줄을 바꾸지 못하는 긴 것이 있어도 편집 칸이 밀려나지 않고, 미리보기 안에서 옆으로 민다
  const wide = '글\n\n```\n' + 'long code '.repeat(60) + '\n```\n\n|' + '칸이름이름|'.repeat(25) + '\n|' + '---|'.repeat(25) + '\n|' + '값이들어가는칸|'.repeat(25) + '\n\n- 목록\n\n  ```\n  ' + 'x'.repeat(400) + '\n  ```\n';
  await w.fill('#md-src', wide);
  const cols = () =>
    w.evaluate(() => {
      const q = (x) => document.querySelector(x);
      const [a, b, m] = ['#md-src', '#md-preview', '#md-wrap'].map((x) => q(x).getBoundingClientRect());
      const out = [...document.querySelectorAll('#md-preview pre, #md-preview table')].filter((e) => e.getBoundingClientRect().right > b.right + 1).length;
      return { src: Math.round(a.width), pre: Math.round(b.width), all: Math.round(m.width), n: document.querySelectorAll('#md-preview pre, #md-preview table').length, out, over: q('#editor-wrap').scrollWidth - q('#editor-wrap').clientWidth };
    });
  await soon(async () => ((c) => c.n === 3 && Math.abs(c.src - c.pre) <= 2 && !c.out && c.over <= 0)(await cols()), '긴 코드 · 표: 두 칸이 반반', cols);
  await tab('preview');
  await soon(async () => ((c) => !c.out && c.pre <= c.all && c.over <= 0)(await cols()), '긴 코드 · 표: 보기에서도 넘치지 않음', cols);
  await tab('split');
  await w.fill('#md-src', '');
  await w.click('#md-src');
  await w.keyboard.type('첫 줄\n');
  await w.setInputFiles('#img-file', pf);
  await see((s) => s.pic === 500, '나란히에서 사진: 바로 보임');
  await Z(500);
  await see((s) => !s.toast, '나란히에서는 안내가 없음');
  await tab('edit');
  await see((s) => s.src && !s.pre && s.bar, '편집: 글만');
  await w.click('#md-src');
  await w.keyboard.press(END);
  await w.setInputFiles('#img-file', pf);
  await see((s) => /사진은 "보기"에서/.test(s.toast), '편집에서 사진을 넣으면 안내');
  await w.click('#toast button');
  await see((s) => s.view === 'preview' && !s.src && s.pre && s.pic === 500 && !s.bar && !s.toast, '안내의 보기: 사진이 보이고 꾸미기 줄은 숨음');
  ok((await w.evaluate(() => document.querySelector('#md-view .on').dataset.v)) === 'preview', '보기 단추가 켜짐');
  await w.reload();
  await see((s) => s.view === 'preview' && !s.bar && s.pic === 500, '다시 열어도 보기 그대로');
  await tab('edit');
  await see((s) => s.bar && s.src, '편집으로 돌아오면 꾸미기 줄이 다시');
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
  await w.locator('dialog[open] button').last().click();
  await see((s) => s.bar && !s.src && !s.pre, '보기에서 서식으로 바꾸면 꾸미기 줄이 다시 보임');
  const pics = () => w.evaluate(() => [...document.querySelectorAll('#editor img')].map((i) => i.naturalWidth));
  await soon(async () => String(await pics()) === '500,500', '사진도 글 사이에', pics);
});
