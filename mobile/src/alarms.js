// 휴대폰 할 일 알림: 시간을 붙인 할 일(예: "15:00 회의")을 기기에 미리 예약해 둔다.
// 앱이 꺼져 있어도 그 시간에 휴대폰이 알림을 띄운다 (서버를 거치지 않음).
//  - 오늘부터 7일 안의 할 일 + 반복 할 일, 가까운 것부터 최대 50개 (iOS 는 앱마다 64개까지 예약 가능)
//  - 할 일이 바뀔 때마다 다시 예약하고, 없어진 것만 취소한다
import { LocalNotifications } from '@capacitor/local-notifications';

const DAYS = 7;
const MAX = 50;
const CHANNEL = 'todos';
const KEY_PREFIX = 'dm-todo';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (date, time) => {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0);
};
// 알림 id: 할 일 id · 날짜 · 시간으로 정한 31비트 정수 (안드로이드는 int 만 받음)
function nid(key) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return (h >>> 1) || 1;
}

// 예약할 목록 (순수 함수: 시험에서도 씀)
export function planAlarms(todos, rules, Recur, now = new Date(), from = now.getTime() + 5000) {
  const out = [];
  const seen = new Set();
  const push = (id, text, date, time) => {
    const t = Recur.normTime(time);
    if (!t) return;
    const when = at(date, t);
    if (when.getTime() <= from) return;
    const key = `${id}|${date}|${t}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, id: nid(key), text, date, time: t, at: when });
  };
  const today = ymd(now);
  const last = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + DAYS));
  const byId = new Map(todos.map((t) => [t.id, t]));
  for (const t of todos) {
    if (t.done || !t.time || !t.date || t.date < today || t.date > last) continue;
    push(t.id, t.text, t.date, t.time);
  }
  // 아직 만들어지지 않은 반복 할 일 (그 날이 되면 만들어지지만 알림은 미리 예약)
  for (let i = 0; i <= DAYS; i++) {
    const date = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i));
    for (const r of rules || []) {
      if (!r.time || !Recur.matches(r, date)) continue;
      const iid = Recur.instanceId(r.id, date);
      if (byId.has(iid)) continue; // 이미 만들어졌으면 위에서 (끝냈으면 빼고) 처리됨
      push(iid, r.text, date, r.time);
    }
  }
  out.sort((a, b) => a.at - b.at);
  return out.slice(0, MAX);
}

export function createAlarms({ enabled, readTodos, readRecurring, Recur, onOpen }) {
  let timer = null;
  let running = Promise.resolve();
  let listening = false;

  async function setup() {
    if (listening) return;
    listening = true;
    await LocalNotifications.createChannel({
      id: CHANNEL, name: '할 일 알림', description: '시간을 붙인 할 일을 그 시간에 알려요', importance: 4, visibility: 1, vibration: true,
    }).catch(() => {}); // iOS 에는 채널이 없다
    LocalNotifications.addListener('localNotificationActionPerformed', (a) => {
      const date = a && a.notification && a.notification.extra && a.notification.extra.date;
      if (onOpen) onOpen(date);
    });
  }

  async function ours() {
    const { notifications } = await LocalNotifications.getPending();
    return notifications.filter((n) => n.extra && n.extra.kind === KEY_PREFIX);
  }

  async function apply() {
    const on = enabled();
    const perm = await LocalNotifications.checkPermissions().catch(() => ({ display: 'denied' }));
    const live = on && perm.display === 'granted';
    const now = new Date();
    const plan = live ? planAlarms(readTodos(), readRecurring(), Recur, now) : [];
    // 곧 울릴 것과 방금 시각이 지난 것(절전 중이면 조금 늦게 울린다)은 건드리지 않는다.
    // 다시 예약할 것도 미리 취소하지 않는다: schedule 이 같은 번호를 바꿔 넣으므로, 비는 틈이 없다
    const keep = new Set(plan.map((p) => p.id));
    if (live) for (const p of planAlarms(readTodos(), readRecurring(), Recur, now, now.getTime() - 15 * 60000)) if (p.at <= now.getTime() + 5000) keep.add(p.id);
    const old = (await ours().catch(() => [])).filter((n) => !keep.has(Number(n.id)));
    if (old.length) await LocalNotifications.cancel({ notifications: old.map((n) => ({ id: n.id })) }).catch(() => {});
    if (!live) return { scheduled: 0 };
    await setup();
    // 휴대폰 설정에서 나중에 허용할 수도 있어서 매번 확인
    const s = await LocalNotifications.checkExactNotificationSetting().catch(() => ({ exact_alarm: 'granted' }));
    const exact = s.exact_alarm === 'granted';
    if (!plan.length) return { scheduled: 0 };
    await LocalNotifications.schedule({
      notifications: plan.map((p) => ({
        id: p.id,
        title: `할 일 · ${p.time}`,
        body: p.text,
        channelId: CHANNEL,
        smallIcon: 'ic_stat_memo',
        iconColor: '#D0542A',
        // 정확한 알람 권한이 없으면 묻지 않고 (설정 화면이 열리지 않게) 조금 늦을 수 있는 알람으로
        isExactNotification: exact,
        foreground: true,
        schedule: { at: p.at, allowWhileIdle: true },
        extra: { kind: KEY_PREFIX, date: p.date },
      })),
    });
    return { scheduled: plan.length };
  }

  // 여러 번 불려도 한 번에 하나씩, 잠깐 모아서
  function refresh(delay = 800) {
    clearTimeout(timer);
    return new Promise((resolve) => {
      timer = setTimeout(() => {
        running = running.then(apply, apply).catch((e) => {
          console.warn('[알림]', e && e.message);
          return { scheduled: 0, error: e && e.message };
        });
        running.then(resolve);
      }, delay);
    });
  }

  // 설정에서 켤 때: 알림 권한을 묻고, 안드로이드는 정확한 시간 알람 허용 화면도 한 번 연다
  async function enable() {
    let p = await LocalNotifications.checkPermissions();
    if (p.display !== 'granted') p = await LocalNotifications.requestPermissions();
    if (p.display !== 'granted') return { ok: false, error: '휴대폰 설정에서 Daily Memo 알림을 허용해 주세요.' };
    const s = await LocalNotifications.checkExactNotificationSetting().catch(() => ({ exact_alarm: 'granted' }));
    let exact = s.exact_alarm === 'granted';
    if (!exact) {
      const r = await LocalNotifications.changeExactNotificationSetting().catch(() => s);
      exact = r.exact_alarm === 'granted';
    }
    return { ok: true, exact };
  }

  return { refresh, enable };
}
