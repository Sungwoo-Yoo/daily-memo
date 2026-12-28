// 시작 화면: 시스템이 보여 준 빈 종이를 이어받아 글줄이 써지고(mobile.css), 메모가 준비되면 부드럽게 치운다.
// 글줄이 다 써질 때까지는 둔다 (메모가 늦게 준비되면 그때까지). 웹 버전에는 #launch 가 없다.
const MIN = 950; // 앱 코드가 돌기 시작한 때부터, 안드로이드는 덮어 둔 그림을 치운 때부터 (ms)
const HOLD = 3000; // 안드로이드: 치웠다는 소식이 안 와도 이 뒤에는 글줄을 쓴다
const MAX = 5000; // 무슨 일이 있어도 이 뒤에는 치운다
const el = document.getElementById('launch');

if (el) {
  const ready = () => document.body.classList.contains('locked') || !!document.getElementById('note-title').textContent.trim();
  const root = document.documentElement.classList;
  const start = performance.now();
  let t0 = root.contains('launch-hold') ? 0 : start;
  const timer = setInterval(() => {
    const now = performance.now();
    if (!t0) {
      if (now - start > HOLD) root.remove('launch-hold');
      if (root.contains('launch-hold')) return;
      t0 = now;
    }
    if (now - t0 < MIN || (!ready() && now - start < MAX)) return;
    clearInterval(timer);
    el.classList.add('out');
    setTimeout(() => el.remove(), 380);
  }, 50);
}
