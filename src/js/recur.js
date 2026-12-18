// 반복 할 일 (메인 프로세스와 화면에서 같이 쓰는 파일)
//   recurring.json: [{ id, text, freq, days, dom, start, end, time, skip: [날짜], created }]
//     freq: 'daily' 매일 | 'weekdays' 평일 | 'weekly' 매주 (days: 0=일 … 6=토) | 'monthly' 매월 (dom: 1~31)
//   규칙에 맞는 날의 할 일은 그 날을 열 때(또는 오늘이 되면) 하나씩 만든다.
//   만든 할 일의 id 는 규칙 id + 날짜로 정해져 있어서, 여러 기기에서 동시에 만들어도 동기화 때 하나로 합쳐진다.
//   하루치를 지우면 그 날짜를 skip 에 넣어 다시 생기지 않게 한다.

(function (root) {
'use strict';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const parse = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function matches(rule, date) {
  if (!rule || !DATE_RE.test(date)) return false;
  if (rule.start && date < rule.start) return false;
  if (rule.end && date > rule.end) return false;
  if ((rule.skip || []).includes(date)) return false;
  const d = parse(date);
  const wd = d.getDay();
  switch (rule.freq) {
    case 'daily':
      return true;
    case 'weekdays':
      return wd >= 1 && wd <= 5;
    case 'weekly':
      return (rule.days || []).includes(wd);
    case 'monthly': {
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      // 31일처럼 없는 날은 그 달 마지막 날로
      return d.getDate() === Math.min(Number(rule.dom) || 1, last);
    }
    default:
      return false;
  }
}

const instanceId = (ruleId, date) => `r_${ruleId}_${date.replace(/-/g, '')}`;

// date 에 해당하는 반복 할 일을 todos 에 추가. 추가한 수를 돌려준다 (todos 를 직접 바꾼다)
function materialize(todos, rules, date, now = Date.now()) {
  const have = new Set(todos.map((t) => t.id));
  let added = 0;
  for (const r of rules || []) {
    if (!matches(r, date)) continue;
    const id = instanceId(r.id, date);
    if (have.has(id)) continue;
    const t = { id, text: r.text, done: false, date, created: now, ruleId: r.id };
    if (r.time && TIME_RE.test(r.time)) t.time = normTime(r.time);
    todos.push(t);
    have.add(id);
    added++;
  }
  return added;
}

function normTime(t) {
  const m = TIME_RE.exec(String(t || '').trim());
  return m ? `${pad(Number(m[1]))}:${m[2]}` : null;
}

// "15:00 회의" / "회의 15:00" → { time: '15:00', text: '회의' }
function splitTime(input) {
  const s = String(input || '').trim();
  let m = /^([01]?\d|2[0-3]):([0-5]\d)\s+(.+)$/.exec(s);
  if (m) return { time: `${pad(Number(m[1]))}:${m[2]}`, text: m[3].trim() };
  m = /^(.+?)\s+([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (m) return { time: `${pad(Number(m[2]))}:${m[3]}`, text: m[1].trim() };
  return { time: null, text: s };
}

function describe(rule) {
  const W = ['일', '월', '화', '수', '목', '금', '토'];
  let s;
  switch (rule.freq) {
    case 'daily': s = '매일'; break;
    case 'weekdays': s = '평일'; break;
    case 'weekly': s = '매주 ' + [...(rule.days || [])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => W[d]).join('·'); break;
    case 'monthly': s = `매월 ${rule.dom}일`; break;
    default: s = '';
  }
  return rule.time ? `${s} ${rule.time}` : s;
}

const api = { matches, materialize, instanceId, splitTime, normTime, describe, ymd };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.Recur = api;
})(this);
