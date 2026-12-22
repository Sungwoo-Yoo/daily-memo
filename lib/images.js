'use strict';
// 안 쓰는 이미지 정리 (설정 → 저장·백업). 사용자가 단추를 누를 때만 지운다.
//   메모 · 휴지통에 있는 이미지: 절대 지우지 않음
//   예전 기록(.history)에만 있는 이미지: 따로 세고, 사용자가 고른 때만 지움
//   어디에도 없는 이미지: 지움
// 클라우드를 쓰면 서버에서도 지우고 표시(gone)를 남겨 다른 기기도 지우게 한다 (lib/cloud.js).
const FRESH = 10 * 60 * 1000; // 방금 붙여넣은 이미지는 아직 메모에 저장되기 전일 수 있다

// 이름에 붙인 시각이 들어 있다 (store.saveAttachment)
function createdAt(name) {
  const m = /^img([0-9a-z]{8})[0-9a-f]{6}\./.exec(name);
  return m ? parseInt(m[1], 36) : 0;
}

function find({ store, cloud }) {
  if (cloud) cloud.needOnline();
  const refs = store.imageRefs();
  if (cloud) cloud.addRefs(refs.note);
  const sizes = new Map(cloud ? cloud.imageSizes() : []);
  for (const { name, size } of store.listAttachments()) sizes.set(name, size);
  const unused = [];
  const history = [];
  for (const [name, size] of sizes) {
    if (refs.note.has(name) || refs.trash.has(name) || Date.now() - createdAt(name) < FRESH) continue;
    (refs.history.has(name) ? history : unused).push({ name, size });
  }
  return { unused, history };
}

const sum = (list) => ({ count: list.length, bytes: list.reduce((n, x) => n + (x.size || 0), 0) });

function scanImages(o) {
  const r = find(o);
  return { unused: sum(r.unused), history: sum(r.history) };
}

// history: 예전 기록에만 남은 이미지도 지운다
async function cleanImages({ history = false, ...o }) {
  const r = find(o);
  const list = history ? [...r.unused, ...r.history] : r.unused;
  if (!list.length) return { count: 0, bytes: 0, left: 0 };
  const done = o.cloud ? await o.cloud.deleteImages(list.map((x) => x.name)) : new Set(list.map((x) => x.name));
  // 서버를 기다리는 사이 메모에 다시 넣었을 수 있다 → 지우기 직전에 한 번 더 본다
  const refs = o.store.imageRefs();
  if (o.cloud) o.cloud.addRefs(refs.note);
  const gone = [];
  for (const x of list) {
    if (!done.has(x.name)) continue;
    if (refs.note.has(x.name) || refs.trash.has(x.name)) {
      if (o.cloud) o.cloud.reviveImages([x.name]);
      continue;
    }
    o.store.removeAttachment(x.name);
    gone.push(x);
  }
  return { ...sum(gone), left: list.length - done.size };
}

module.exports = { scanImages, cleanImages };
