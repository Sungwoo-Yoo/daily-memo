'use strict';
/* exported $, $$, pad, ymd, parseYmd, addDays, todayStr, uid, dayId, dayOfId, el, icon, toast, softKeys, typing, MAC_KEYS, modKey, popMenu, ask, sanitize, isImeKey, escapeHtml, WEEK, relLabel, fmtTime, toView, fromView, whyText */

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s, n) => {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
const todayStr = () => ymd(new Date());
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
// 날짜 아래에 더한 메모: 자주 보는 메모와 같은 방식으로 저장하고, 날짜는 id 에 넣는다 (d2026-12-26-xxxx).
// id 는 바뀌지 않으므로 이 기능을 모르는 예전 앱이 고쳐도 날짜를 잃지 않는다 (예전 앱에는 자주 보는 메모로 보인다). lib/store.js 의 dayOfId 와 같다
const dayId = (date) => uid(`d${date}-`);
const dayOfId = (id) => (/^d(\d{4}-\d{2}-\d{2})-/.exec(id || '') || [])[1] || null;
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// 저장하지 못한 까닭을 알아볼 수 있는 말로. 윈도우에서는 백신이나 원드라이브가 파일을 잠깐 잡고 있을 때가 있다
const WHY = {
  EBUSY: '다른 프로그램이 파일을 쓰고 있어요',
  EPERM: '권한이 없거나 다른 프로그램이 쓰고 있어요',
  EACCES: '권한이 없거나 다른 프로그램이 쓰고 있어요',
  EROFS: '읽기만 할 수 있는 폴더예요',
  ENOSPC: '남은 저장 공간이 없어요',
  ENOENT: '저장 폴더를 찾을 수 없어요',
};
function whyText(e) {
  const m = String((e && e.message) || e).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
  return m.replace(/(^| - )(E[A-Z]+): [\s\S]*$/, (all, pre, code) => (WHY[code] ? pre + WHY[code] : all)); // "동기화 실패: 파일 - EBUSY: …" 도
}

// 한글 등 IME 조합 중인 키 입력인지 (조합 중 Enter 는 글자 확정용이므로 무시해야 한다)
//  - macOS 크롬 계열은 조합 확정 Enter 와 실제 Enter 를 따로 보내고, 첫 번째에 isComposing=true
//  - Windows 는 조합 중 keyCode 229 로 보낸다
const isImeKey = (e) => e.isComposing || e.keyCode === 229;

// 맥 · 아이패드 자판인지. 여기서는 단축키에 ⌘ 만 쓴다
// (맥의 ⌃F ⌃B ⌃D 는 커서를 옮기고 지우는 키라서, 검색 · 굵게 · 오늘로 바꿔 버리면 안 된다)
const MAC_KEYS = window.api.platform === 'darwin' || /Mac|iPhone|iPad/.test(navigator.platform);
const modKey = (e) => e.metaKey || (e.ctrlKey && !MAC_KEYS);

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
}

// index.html 맨 위 그림 모음(sprite)에서 가져온 아이콘
function icon(name, cls = '') {
  const span = document.createElement('span');
  span.innerHTML = `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  return span.firstChild;
}

// 아래쪽 알림. action 을 주면 단추가 붙는다 (예: 실행 취소)
function toast(msg, { action, onAction } = {}) {
  const t = $('#toast');
  t.replaceChildren(el('span', { text: msg }));
  if (action) {
    t.append(el('button', { type: 'button', text: action, onclick: () => {
      hideToast();
      onAction();
    } }));
  }
  // 열려 있는 창(dialog)보다 위에 보이게 맨 윗층으로 다시 올린다
  try {
    if (t.matches(':popover-open')) t.hidePopover();
    t.showPopover();
  } catch {
    /* popover 를 모르는 옛 WebView: 창 아래에 보인다 */
  }
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(hideToast, action ? 6000 : Math.max(2400, String(msg).length * 70)); // 긴 안내는 오래
}
function hideToast() {
  const t = $('#toast');
  clearTimeout(toast.t);
  t.classList.remove('show');
  toast.t = setTimeout(() => {
    try {
      t.hidePopover();
    } catch {
      /* 이미 닫힘 */
    }
  }, 250);
}

// 화면 자판을 쓰는 기기 (휴대폰 · 태블릿의 앱과 웹). 웹에서는 손가락이 주된 입력인지 보는데, 펜이 있는 갤럭시는 마우스가 있다고 답하기도 한다.
// 여기서는 켜거나 창을 열 때 입력칸에 커서를 미리 두지 않는다: 자판이 저절로 올라와 내용을 가린다
const softKeys = () => {
  const pf = window.api.platform;
  return pf === 'ios' || pf === 'android' || (pf === 'web' && (matchMedia('(pointer: coarse)').matches || /Android/i.test(navigator.userAgent)));
};
const typing = () => !!document.activeElement?.matches('input, textarea, [contenteditable="true"]');

// 오른쪽 단추 메뉴. items: [{ text, run, danger }]
function popMenu(e, items) {
  e.preventDefault();
  const back = document.activeElement;
  const close = (refocus) => {
    m.remove();
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('blur', gone);
    window.removeEventListener('resize', gone);
    document.removeEventListener('scroll', gone, true);
    if (refocus && back && back.isConnected) back.focus();
  };
  const gone = () => close();
  const outside = (ev) => !m.contains(ev.target) && close();
  const m = el('div', { class: 'menu pop', role: 'menu' }, ...items.map((x) =>
    el('button', { type: 'button', role: 'menuitem', class: x.danger ? 'danger' : null, text: x.text, onclick: () => {
      close();
      x.run();
    } })));
  if (popMenu.close) popMenu.close();
  popMenu.close = gone;
  document.body.append(m);
  m.style.left = Math.max(4, Math.min(e.clientX, innerWidth - m.offsetWidth - 4)) + 'px';
  m.style.top = Math.max(4, Math.min(e.clientY, innerHeight - m.offsetHeight - 4)) + 'px';
  m.addEventListener('contextmenu', (ev) => ev.preventDefault());
  m.addEventListener('keydown', (ev) => {
    const all = [...m.children];
    const i = all.indexOf(document.activeElement);
    if (ev.key === 'ArrowDown') all[(i + 1) % all.length].focus();
    else if (ev.key === 'ArrowUp') all[(i - 1 + all.length) % all.length].focus();
    else if (ev.key === 'Escape' || ev.key === 'Tab') close(true);
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  });
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('blur', gone);
  window.addEventListener('resize', gone);
  document.addEventListener('scroll', gone, true);
  m.firstChild.focus({ preventScroll: true });
}

// 확인 창. 고르면 true, 취소 · Esc 면 false
function ask({ title, text = '', ok = '확인', cancel = '취소', danger = false }) {
  return new Promise((resolve) => {
    const d = el('dialog', { class: 'ask', 'aria-labelledby': 'ask-title' },
      el('form', { method: 'dialog', class: 'dlg-body' },
        el('h2', { id: 'ask-title', text: title }),
        text ? el('p', { text }) : null,
        el('div', { class: 'dialog-actions' },
          el('button', { class: 'ghost-btn', value: 'no', text: cancel, autofocus: danger }),
          el('button', { class: 'primary-btn' + (danger ? ' danger' : ''), value: 'yes', text: ok, autofocus: !danger }))));
    d.addEventListener('close', () => {
      d.remove();
      resolve(d.returnValue === 'yes');
    });
    document.body.append(d);
    d.showModal();
  });
}

function relLabel(date) {
  const diff = Math.round((parseYmd(date) - parseYmd(todayStr())) / 86400000);
  if (diff === 0) return '오늘';
  if (diff === -1) return '어제';
  if (diff === 1) return '내일';
  return diff < 0 ? `${-diff}일 전` : `${diff}일 후`;
}

// 첨부 이미지 주소: 파일에는 memo://asset/<이름> 으로 저장하고,
// 휴대폰 앱처럼 memo:// 를 못 여는 곳에서는 화면에 보일 때만 그 기기의 주소로 바꾼다 (window.MEMO_ASSET_BASE)
const ASSET_SCHEME = 'memo://asset/';
const assetBase = () => (typeof window !== 'undefined' && window.MEMO_ASSET_BASE) || '';
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function toView(html) {
  const b = assetBase();
  return b && html ? html.split(ASSET_SCHEME).join(b) : html;
}
function fromView(html) {
  const b = assetBase();
  return b && html ? html.replace(new RegExp(reEsc(b), 'g'), ASSET_SCHEME) : html;
}

// 파일에서 읽거나 마크다운에서 만든 HTML 을 안전하게 정리 (스크립트/이벤트 속성/외부 이동 제거)
function sanitize(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = fromView(html || '');
  tpl.content.querySelectorAll('script,style,iframe,object,embed,link,meta,base,form,frame,frameset,svg,math,noscript,template').forEach((n) => n.remove());
  tpl.content.querySelectorAll('*').forEach((n) => {
    for (const a of [...n.attributes]) {
      const name = a.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcset' || name === 'formaction') n.removeAttribute(a.name);
      else if ((name === 'href' || name === 'src') && !/^\s*(https?:|mailto:|memo:|data:image\/|#)/i.test(a.value)) n.removeAttribute(a.name);
    }
    if (n.tagName === 'INPUT' && n.type !== 'checkbox') n.remove();
  });
  return toView(tpl.innerHTML);
}
