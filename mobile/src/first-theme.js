// 화면을 그리기 전에 밝기를 정한다: 설정을 읽는 동안 흰 화면이 번쩍이지 않게 (app.js 의 applyTheme 이 localStorage 에 남긴 값)
(() => {
  let t = null;
  try { t = localStorage.getItem('theme'); } catch {}
  if (t !== 'dark' && t !== 'light') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
})();
