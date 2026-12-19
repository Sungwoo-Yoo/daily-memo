'use strict';
/* exported $, $$, pad, ymd, parseYmd, addDays, todayStr, uid, el, toast, sanitize, isImeKey, escapeHtml, WEEK, relLabel, fmtTime, toView, fromView */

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
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// 한글 등 IME 조합 중인 키 입력인지 (조합 중 Enter 는 글자 확정용이므로 무시해야 한다)
//  - macOS 크롬 계열은 조합 확정 Enter 와 실제 Enter 를 따로 보내고, 첫 번째에 isComposing=true
//  - Windows 는 조합 중 keyCode 229 로 보낸다
const isImeKey = (e) => e.isComposing || e.keyCode === 229;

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

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), Math.max(2400, String(msg).length * 70)); // 긴 안내는 오래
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
  tpl.content.querySelectorAll('script,style,iframe,object,embed,link,meta,base,form,frame,frameset,svg,math').forEach((n) => n.remove());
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
