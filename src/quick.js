'use strict';
/* global api */
const q = document.getElementById('q');
const isImeKey = (e) => e.isComposing || e.keyCode === 229;
document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

async function submit() {
  const text = q.value.trim();
  if (!text) return api.quick.cancel();
  q.value = '';
  await api.quick.submit(text);
}

q.addEventListener('keydown', (e) => {
  // 한글 조합 중 Enter 는 글자 확정용 → 저장하지 않음 (마지막 글자 중복/누락 방지)
  if (isImeKey(e)) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submit();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    api.quick.cancel();
  }
});
document.getElementById('save').addEventListener('click', submit);
document.getElementById('open').addEventListener('click', () => api.quick.openMain());
api.quick.onShown((theme) => {
  document.documentElement.dataset.theme = theme;
  q.focus();
});
