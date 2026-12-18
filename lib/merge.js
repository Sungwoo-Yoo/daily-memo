// 간단한 3-way 병합
// base(마지막으로 읽은 내용), mine(내가 고친 것), theirs(그 사이 디스크에 바뀐 것)
// 각자 바꾼 구간이 겹치지 않으면 둘 다 반영하고, 겹치면 둘 다 남기고 구분선으로 표시한다.
function changedRegion(base, other) {
  let p = 0;
  const max = Math.min(base.length, other.length);
  while (p < max && base[p] === other[p]) p++;
  let s = 0;
  while (s < max - p && base[base.length - 1 - s] === other[other.length - 1 - s]) s++;
  return { start: p, end: base.length - s, text: other.slice(p, other.length - s) };
}

function merge3(base, mine, theirs, format = 'html') {
  base = base || '';
  mine = mine || '';
  theirs = theirs || '';
  if (theirs === base || mine === theirs) return { content: mine, clean: true };
  if (mine === base) return { content: theirs, clean: true };

  const a = changedRegion(base, theirs);
  const b = changedRegion(base, mine);
  const overlap = !(a.end < b.start || b.end < a.start) && !(a.start === a.end && b.start === b.end && a.start === b.start);
  if (!overlap || (a.start === a.end && b.start === b.end)) {
    // 뒤쪽 구간부터 적용해야 앞쪽 위치가 안 밀린다
    const [first, second] = a.start <= b.start ? [a, b] : [b, a];
    const out = base.slice(0, first.start) + first.text + base.slice(first.end, second.start) + second.text + base.slice(second.end);
    return { content: out, clean: true };
  }
  const sep =
    format === 'md'
      ? '\n\n---\n*— 다른 곳에서 동시에 수정된 내용 —*\n\n'
      : '<hr><div><i>— 다른 곳에서 동시에 수정된 내용 —</i></div>';
  return { content: theirs + sep + mine, clean: false };
}

module.exports = { merge3 };
