'use strict';
/* global fromView, $, api, toast, ask, current, isMd, mdSrc, editor, renderMd, noteTitle, pinned, flush, isWeb, cloudActive, cloudState, canPay, WEEK, parseYmd, clFmtDate */
/* exported initShare, shareRender, shareSaved, shareDeleted, shareIsOn */
// 링크 공유 (Daily Memo 클라우드 구독자 전용)
//  - "공유" → 이 메모를 새 열쇠로 암호화해 올리고 링크를 만든다 (열쇠는 링크의 # 뒤에만)
//  - 공유 중인 메모를 고치면 몇 초 뒤 같은 링크의 내용도 바뀐다
//  - 기한(7일 · 30일 · 없음), 공유 끊기

let shareMap = new Map(); // note → { id, link, expires, views, updated }
let shareAt = 0; // 목록을 마지막으로 받은 때
const shareTimers = new Map(); // note → 올리기 예약
const shareTold = new Set(); // 너무 커서 못 올린다고 알린 메모 (고칠 때마다 알리지 않게)

// 아직 공유 페이지에 반영하지 못한 것: note → 'update'(고친 내용 올리기) | 'stop'(공유 끊기).
// 고치자마자 앱을 끄거나 인터넷이 끊겨도 잊지 않게 적어 두고, 다시 연결되면 이어서 한다 (shareCatchUp)
const SHARE_TODO = 'dm-share-todo';
const shareStore = () => (isWeb() && localStorage.getItem('dm-remember') !== '1' ? sessionStorage : localStorage);
function shareTodo() {
  try {
    return JSON.parse(shareStore().getItem(SHARE_TODO)) || {};
  } catch {
    return {};
  }
}
function shareMark(key, what) {
  const all = shareTodo();
  if (all[key] === what) return;
  if (what) all[key] = what;
  else delete all[key];
  try {
    shareStore().setItem(SHARE_TODO, JSON.stringify(all));
  } catch {}
}

const shareNoteKey = (c = current) => (c.kind === 'daily' ? 'daily:' + c.date : 'pinned:' + c.id);
const shareNoteOf = (key) => (key.startsWith('daily:') ? { kind: 'daily', date: key.slice(6) } : { kind: 'pinned', id: key.slice(7) });
const shareAvailable = () => !!(api.cloud && api.cloud.share) && cloudActive();

async function shareLoad() {
  if (!shareAvailable()) return;
  const r = await api.cloud.shares();
  if (!r.ok) return;
  shareMap = new Map(r.shares.map((s) => [s.note, s]));
  shareAt = Date.now();
  shareRender();
  shareCatchUp();
}

// 남은 것 이어서 하기. 다른 기기의 변경까지 다 받은 뒤에만 (받기 전의 내용으로 되돌리지 않게)
function shareCatchUp() {
  if (cloudState.state !== 'online') return;
  for (const [key, what] of Object.entries(shareTodo())) {
    if (!shareMap.has(key)) shareMark(key, null); // 공유하지 않는 메모거나 이미 끊었다
    else if (what === 'stop') shareEnd(key);
    else shareSoon(key);
  }
}

// 머리의 "공유" 단추: 클라우드를 쓸 때만, 공유 중이면 "공유 중"
function shareRender() {
  const btn = $('#btn-share');
  if (!btn) return;
  btn.hidden = !shareAvailable();
  const on = shareMap.has(shareNoteKey());
  btn.textContent = on ? '공유 중' : '공유';
  btn.classList.toggle('is-on', on);
  btn.title = on ? '링크로 공유 중이에요 — 링크 복사 · 기한 · 공유 끊기' : '이 메모를 링크로 공유';
}

// 저장한 내용 → 공유 페이지에 쓸 제목 · HTML
function shareTitleOf(c) {
  if (c.kind === 'pinned') {
    const p = pinned.find((x) => x.id === c.id);
    return (p && p.title) || '메모';
  }
  const d = parseYmd(c.date);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]})`;
}
// 휴대폰 · 웹에서는 화면의 이미지 주소가 그 기기 주소라서 memo:// 로 되돌려야 묶음에 이미지가 들어간다
const shareHtmlOf = (content, format) => fromView(format === 'md' ? renderMd(content) : content);

// app.js 에서 메모를 저장할 때마다: 공유 중인 메모면 3초 뒤 새 내용을 올린다 (연달아 고치면 한 번만)
function shareSaved(target) {
  if (!shareAvailable()) return;
  const key = shareNoteKey(target);
  const old = Date.now() - shareAt > 5 * 60_000; // 그사이 다른 기기에서 공유했을 수 있다 → 목록부터 새로 받는다
  if (!old && !shareMap.has(key)) return;
  shareMark(key, 'update');
  if (old) shareLoad();
  else shareSoon(key);
}
function shareSoon(key) {
  clearTimeout(shareTimers.get(key));
  shareTimers.set(key, setTimeout(() => shareSend(key), 3000));
}
async function shareSend(key) {
  shareTimers.delete(key);
  const c = shareNoteOf(key);
  let r;
  try {
    const n = c.kind === 'daily' ? await api.daily.read(c.date) : await api.pinned.read(c.id);
    if (!n) return shareMark(key, null);
    r = await api.cloud.shareUpdate({ note: key, title: shareTitleOf(c), html: shareHtmlOf(n.content, n.format) });
  } catch (e) {
    r = { ok: false, error: e.message };
  }
  if (shareTimers.has(key)) return; // 올리는 사이 또 고쳤다
  if (!r.ok) {
    if (r.code === 'plan_expired') toast('구독이 끝나 공유 페이지를 고치지 못했어요');
    else if (/^(too_large|quota)$/.test(r.code) && !shareTold.has(key)) {
      shareTold.add(key);
      toast('공유 페이지에는 고친 내용을 올리지 못했어요. ' + r.error);
    }
    return; // 적어 둔 채로 둔다 → 다시 연결되면 올린다
  }
  shareTold.delete(key);
  shareMark(key, null);
  if (r.share) shareMap.set(key, { ...shareMap.get(key), updated: Date.now() });
  else shareMap.delete(key); // 다른 기기에서 공유를 끊었다
  shareRender();
  if ($('#share-dlg').open) shareRenderDlg();
}

// 공유 중인 메모를 지웠다 → 링크도 닫는다 (메모가 없으면 공유 창을 열 수 없어 끊을 길이 없다)
const shareIsOn = (id) => shareMap.has('pinned:' + id);
function shareDeleted(id) {
  if (!shareAvailable()) return;
  const key = 'pinned:' + id;
  shareMark(key, 'stop');
  if (shareMap.has(key)) shareEnd(key);
  else shareLoad(); // 방금 다른 기기에서 공유했을 수 있다
}
async function shareEnd(key) {
  clearTimeout(shareTimers.get(key));
  shareTimers.delete(key);
  const r = await api.cloud.unshare(shareMap.get(key).id);
  if (!r.ok && r.code !== 'not_found') return; // 다시 연결되면 끊는다
  shareMark(key, null);
  shareMap.delete(key);
  shareRender();
}

// ---------------------------------------------------------------- 공유 창
function shareMsg(text, bad) {
  const m = $('#share-msg');
  m.textContent = text || '';
  m.classList.toggle('err', !!bad);
}

function shareRenderDlg() {
  const s = shareMap.get(shareNoteKey());
  $('#share-title').textContent = noteTitle();
  $('#share-off').hidden = !!s;
  $('#share-on').hidden = !s;
  if (!s) return;
  $('#share-link').value = s.link;
  const bits = [`조회 ${Number(s.views || 0).toLocaleString('ko-KR')}번`];
  if (s.updated) bits.push(`${clFmtDate(s.updated)} 마지막 반영`);
  $('#share-info').textContent = bits.join(' · ');
  const left = s.expires ? s.expires - Date.now() : null;
  $('#share-expiry-now').textContent = s.expires
    ? left > 0 ? `${clFmtDate(s.expires)}까지 열려요` : '공유 기간이 끝났어요'
    : '기한 없이 열려요';
}

async function shareOpen() {
  if (!shareAvailable()) return;
  await flush({ force: true });
  shareMsg('');
  shareRenderDlg();
  $('#share-dlg').showModal();
  // 다른 기기에서 바뀌었을 수 있으니 새로 가져온다
  await shareLoad();
  shareRenderDlg();
  const u = cloudState && cloudState.user;
  if (u && u.active === false) shareMsg('구독 중일 때 링크를 만들 수 있어요. 구독이 끝나면 만든 링크도 잠시 열리지 않아요.', true);
}

const shareExpiryOf = (v) => (v === 'none' ? null : Date.now() + Number(v) * 86400000);

async function shareCreate() {
  const btn = $('#share-go');
  btn.disabled = true;
  shareMsg('메모를 암호화해 올리는 중…');
  await flush({ force: true });
  const key = shareNoteKey();
  const r = await api.cloud.share({
    note: key,
    title: noteTitle(),
    html: isMd() ? shareHtmlOf(mdSrc.value, 'md') : shareHtmlOf(editor.innerHTML, 'html'),
    expires: shareExpiryOf($('#share-expiry').value),
  });
  btn.disabled = false;
  if (!r.ok) {
    if (r.code === 'plan_expired') return shareMsg('구독 중일 때 링크를 만들 수 있어요.' + (canPay() ? ' 설정 → 클라우드·동기화 → 계정 관리에서 구독할 수 있어요.' : ''), true);
    return shareMsg(r.error, true);
  }
  shareMap.set(key, r.share);
  shareRender();
  shareRenderDlg();
  await shareCopy();
}

async function shareCopy() {
  const link = $('#share-link').value;
  try {
    await navigator.clipboard.writeText(link);
  } catch {
    // 권한이 없으면 선택해서 복사
    $('#share-link').select();
    document.execCommand('copy');
  }
  shareMsg('링크를 복사했어요. 링크를 아는 사람은 누구나 이 메모를 볼 수 있어요.');
}

async function shareSetExpiry() {
  const s = shareMap.get(shareNoteKey());
  if (!s) return;
  const r = await api.cloud.shareExpiry({ id: s.id, expires: shareExpiryOf($('#share-expiry2').value) });
  if (!r.ok) return shareMsg(r.error, true);
  shareMap.set(s.note, r.share);
  shareRenderDlg();
  shareMsg('공유 기한을 바꿨어요.');
}

async function shareStop() {
  const s = shareMap.get(shareNoteKey());
  if (!s) return;
  if (!(await ask({ title: '공유를 끊을까요?', text: '이 링크는 더 이상 열리지 않아요. 다시 공유하면 새 링크가 생겨요.', ok: '공유 끊기', danger: true }))) return;
  const r = await api.cloud.unshare(s.id);
  if (!r.ok) return shareMsg(r.error, true);
  shareMap.delete(s.note);
  shareRender();
  shareRenderDlg();
  shareMsg('공유를 끊었어요.');
}

function initShare() {
  if (!$('#btn-share')) return;
  $('#btn-share').addEventListener('click', shareOpen);
  $('#share-go').addEventListener('click', shareCreate);
  $('#share-copy').addEventListener('click', shareCopy);
  $('#share-link').addEventListener('focus', (e) => e.target.select());
  $('#share-expiry2').addEventListener('change', shareSetExpiry);
  $('#share-stop').addEventListener('click', shareStop);
  $('#share-open').addEventListener('click', () => {
    const link = $('#share-link').value;
    if (/^https?:\/\//.test(link)) window.open(link, '_blank', 'noopener');
  });
  let was = cloudState.state;
  api.cloud?.onStatus?.((s) => {
    if (!cloudActive()) {
      shareMap = new Map();
      shareAt = 0;
      shareStore().removeItem(SHARE_TODO);
    } else if (s.state === 'online' && was !== 'online') shareLoad();
    was = s.state;
    shareRender();
  });
  window.addEventListener('focus', () => Date.now() - shareAt > 60_000 && shareLoad()); // 다른 기기에서 공유하고 돌아왔을 때
  shareRender();
  api.cloud?.status().then(shareLoad); // initCloud 가 cloudState 를 채운 다음
}
