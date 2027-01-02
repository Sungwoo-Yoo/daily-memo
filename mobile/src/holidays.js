// 쉬는 날 (관공서의 공휴일에 관한 규정). 미리 알 수 없는 임시공휴일 · 선거일은 들어 있지 않다.
// 음력 날은 기기마다 음력 달력이 달라 표로 둔다: [설날, 부처님오신날, 추석]
const LUNAR = {
  2024: ['02-10', '05-15', '09-17'], 2025: ['01-29', '05-05', '10-06'], 2026: ['02-17', '05-24', '09-25'], 2027: ['02-07', '05-13', '09-15'],
  2028: ['01-27', '05-02', '10-03'], 2029: ['02-13', '05-20', '09-22'], 2030: ['02-03', '05-09', '09-12'], 2031: ['01-23', '05-28', '10-01'],
  2032: ['02-11', '05-16', '09-19'], 2033: ['01-31', '05-06', '09-08'], 2034: ['02-19', '05-25', '09-27'], 2035: ['02-08', '05-15', '09-16'],
  2036: ['01-28', '05-03', '10-04'], 2037: ['02-15', '05-22', '09-24'], 2038: ['02-04', '05-11', '09-13'], 2039: ['01-24', '04-30', '10-02'], 2040: ['02-12', '05-18', '09-21'],
};
const add = (s, n) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);
const dow = (s) => new Date(s).getUTCDay();

const cache = new Map();
// 그 해의 쉬는 날: Map('YYYY-MM-DD' → 이름)
export function holidaysOf(year) {
  year = Number(year);
  if (cache.has(year)) return cache.get(year);
  const out = new Map();
  cache.set(year, out);
  const moon = LUNAR[year];
  if (!moon) return out;
  const on = (md) => `${year}-${md}`;
  const [seol, buddha, chuseok] = moon.map(on);
  // [이름, 날들, 대체공휴일: 'sun' 일요일과 겹칠 때, 'week' 토요일 · 일요일과 겹칠 때]
  const list = [
    ['새해 첫날', [on('01-01')]],
    ['설날', [add(seol, -1), seol, add(seol, 1)], 'sun'],
    ['삼일절', [on('03-01')], 'week'],
    ...(year >= 2026 ? [['노동절', [on('05-01')], 'week']] : []),
    ['어린이날', [on('05-05')], 'week'],
    ['부처님오신날', [buddha], 'week'],
    ['현충일', [on('06-06')]],
    ...(year >= 2026 ? [['제헌절', [on('07-17')], 'week']] : []),
    ['광복절', [on('08-15')], 'week'],
    ['추석', [add(chuseok, -1), chuseok, add(chuseok, 1)], 'sun'],
    ['개천절', [on('10-03')], 'week'],
    ['한글날', [on('10-09')], 'week'],
    ['성탄절', [on('12-25')], 'week'],
  ];
  const extra = [];
  for (const [name, days, sub] of list) {
    days.forEach((d, i) => {
      const clash = out.has(d);
      if (!clash) out.set(d, days.length > 1 && i !== 1 ? `${name} 연휴` : name);
      else out.set(d, `${out.get(d)}, ${name}`);
      if (sub && (clash || dow(d) === 0 || (sub === 'week' && dow(d) === 6))) extra.push(days[days.length - 1]);
    });
  }
  // 대체공휴일: 그 연휴가 끝난 뒤 처음 오는, 쉬는 날이 아닌 평일
  for (let d of extra.sort()) {
    do d = add(d, 1); while (out.has(d) || dow(d) === 0 || dow(d) === 6);
    out.set(d, '대체공휴일');
  }
  return out;
}
export const holidayName = (date) => holidaysOf(date.slice(0, 4)).get(date) || '';
