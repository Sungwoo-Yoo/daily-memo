// 마크다운 메모의 편집 · 나란히 · 보기 화면을 재어 본다.
// 화면 안에서 도는 함수들: 아이폰(ios-selftest.js)은 그대로 부르고 (build.mjs 가 앞에 붙인다), 안드로이드(device.cjs)는 화면에 넣어 돌린다
/* global openPinned, openDaily, setMdView, todayStr */

// 사진이 든 긴 마크다운 메모를 연다 → 보이는 보기 단추들
async function mdOpen() {
  const c = document.createElement('canvas');
  c.width = 300;
  c.height = 180;
  const g = c.getContext('2d');
  g.fillStyle = '#2f6f8f';
  g.fillRect(0, 0, 300, 180);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const pic = await window.api.saveAsset(new Uint8Array(await blob.arrayBuffer()), 'png');
  const lines = [...Array(30)].map((_, i) => `마크다운 줄 ${i + 1}`).join('\n');
  await window.api.pinned.write({ id: 'pmdtest', title: '마크다운 시험', format: 'md', content: `![](memo://asset/${pic})\n\n${lines}\n\n**끝 줄**` });
  await openPinned('pmdtest');
  return [...document.querySelectorAll('#md-view button')].filter((b) => b.offsetWidth).map((b) => b.dataset.v).join();
}

// 보기를 바꾸고 잰다: 두 칸이 겹친 높이, 쓰는 칸이 메모 자리 아래로 잘린 높이, 사진 크기
async function mdLook(v) {
  const $ = (s) => document.querySelector(s);
  $(`#md-view [data-v="${v}"]`).click();
  await new Promise((r) => setTimeout(r, 900));
  const src = $('#md-src'), pre = $('#md-preview'), wrap = $('#editor-wrap'), img = pre.querySelector('img');
  const a = src.getBoundingClientRect(), b = pre.getBoundingClientRect(), w = wrap.getBoundingClientRect();
  const side = a.left >= b.right - 1 || b.left >= a.right - 1;
  return {
    v,
    shown: [a.width && 'src', b.width && 'preview'].filter(Boolean).join('+'),
    over: a.width && b.width && !side ? Math.max(0, Math.round(Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))) : 0,
    cut: a.width ? Math.max(0, Math.round(a.bottom - w.bottom)) : 0,
    pic: b.width && img ? `${img.naturalWidth}>${Math.round(img.getBoundingClientRect().width)}` : '',
    bar: $('#toolbar').offsetHeight > 0, // 휴대폰은 쓰는 동안만 나온다
  };
}

// 커서가 있는 줄이 어디에 보이는지 (자판이 올라온 뒤 쓰는 칸 안에 있어야 한다)
function mdLine() {
  const t = document.querySelector('#md-src'), cs = getComputedStyle(t), m = document.createElement('div');
  for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'padding', 'wordBreak', 'overflowWrap']) m.style[k] = cs[k];
  Object.assign(m.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', boxSizing: 'border-box', width: `${t.clientWidth}px` });
  m.textContent = t.value.slice(0, t.selectionEnd) + '\u200b';
  document.body.append(m);
  const r = t.getBoundingClientRect(), w = document.querySelector('#editor-wrap').getBoundingClientRect(), y = r.top + m.offsetHeight - t.scrollTop;
  m.remove();
  return { line: t.value.slice(0, t.selectionEnd).split('\n').length, top: Math.round(y - parseFloat(cs.lineHeight)), bottom: Math.round(y), from: Math.round(Math.max(r.top, w.top)), to: Math.round(Math.min(r.bottom, w.bottom)) };
}

async function mdClose() {
  await setMdView('edit');
  await openDaily(todayStr());
  await window.api.pinned.remove('pmdtest');
}

// 재어 본 것이 맞는지: 휴대폰은 한 칸씩, 넓은 화면은 나란히도
const mdGood = (phone, views, looks) => {
  const [edit, split, view] = looks;
  return views === (phone ? 'edit,preview' : 'edit,split,preview')
    && edit.shown === 'src' && split.shown === (phone ? 'src' : 'src+preview') && view.shown === 'preview'
    && looks.every((x) => !x.over && !(phone && x.cut)) && /^300>[1-9]\d+$/.test(view.pic) && (phone || edit.bar) && !view.bar;
};
if (typeof module !== 'undefined') module.exports = { mdOpen, mdLook, mdLine, mdClose, mdGood };
