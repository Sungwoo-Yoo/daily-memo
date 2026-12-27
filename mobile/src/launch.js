// 시작 화면: 시스템이 보여 준 로고를 앱 안에서 이어 보여 주다가, 메모가 준비되면 부드럽게 치운다.
// 너무 빨리 스쳐 지나가지 않게 최소 시간을 둔다 (메모가 늦게 준비되면 그때까지). 웹 버전에는 #launch 가 없다.
const MIN = 800; // 페이지를 열기 시작한 때부터 (ms)
const MAX = 5000; // 무슨 일이 있어도 이 뒤에는 치운다
const el = document.getElementById('launch');

if (el) {
  const ready = () => document.body.classList.contains('locked') || !!document.getElementById('note-title').textContent.trim();
  const timer = setInterval(() => {
    const t = performance.now();
    if (t < MIN || (!ready() && t < MAX)) return;
    clearInterval(timer);
    el.classList.add('out');
    setTimeout(() => el.remove(), 350);
  }, 50);
}
