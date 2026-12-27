// 앱 시작 화면의 심볼: 로고에서 주황 상자를 걷어내고 종이 두 장만. 시스템 시작 그림에는 빈 종이(lines=false),
// 앱 안(#launch)에서는 글줄이 차례로 써진다. 쓰는 곳: build/make-icons.cjs, mobile/build.mjs
const COLORS = {
  light: { bg: '#fbfaf7', front: '#d0542a', back: '#f2c9b6', line: '#fbfaf7' },
  dark: { bg: '#1b1d22', front: '#e0673c', back: '#6e4031', line: '#fff6f0' },
};
const LINES = ['M21 30h14', 'M21 36h17', 'M21 42h10'];
const BACK = 'M23.6 13.5l25.6 3.6a3 3 0 0 1 2.6 3.4l-4.4 31.4a3 3 0 0 1-3.4 2.6l-10-1.4z';
const FRONT = 'M18 13h16.200l9.800 9.800V50a3 3 0 0 1-3 3H18a3 3 0 0 1-3-3V16a3 3 0 0 1 3-3z';
const FLAP = 'M34.200 13v6.800a3 3 0 0 0 3 3H44z';
// 색은 값이거나 CSS 변수(var(--launch-…)). 그림 중심을 64 칸의 가운데로
const mark = (c, lines) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><g transform="translate(-1.4 -2)" fill="none" stroke-linecap="round">
<path d="${BACK}" fill="${c.back}"/><path d="${FRONT}" fill="${c.front}"/><path d="${FLAP}" fill="${c.back}" stroke="${c.back}" stroke-width=".4" stroke-linejoin="round"/>${
  lines ? LINES.map((d) => `<path class="ln" pathLength="1" d="${d}" stroke="${c.line}" stroke-width="3"/>`).join('') : ''}</g></svg>`;
module.exports = { COLORS, BACK, FRONT, FLAP, mark };
