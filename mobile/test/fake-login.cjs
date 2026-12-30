// 시험용 로그인 서버 (device.cjs · ios-run.cjs): 소셜 로그인 단추를 누르면 브라우저가 여는 주소와, 앱이 결과를 묻는 곳만 있다
//   start: 브라우저가 연 기록 { p, ua } · done: true 로 바꾸면 "로그인을 마쳤다" 고 답한다
const http = require('http');
const crypto = require('crypto');

module.exports = (port) => {
  const t = { start: null, done: false, polls: 0 };
  t.server = http.createServer((q, r) => {
    let b = '';
    q.on('data', (c) => (b += c));
    q.on('end', () => {
      const u = new URL(q.url, 'http://x');
      const send = (type, body) => {
        r.writeHead(200, { 'content-type': type + '; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-private-network': 'true' });
        r.end(body);
      };
      const json = (o) => send('application/json', JSON.stringify(o));
      if (q.method === 'OPTIONS') return send('text/plain', '');
      if (u.pathname === '/v1/oauth/start/google') {
        t.start = { p: u.searchParams.get('p'), ua: q.headers['user-agent'] || '' };
        return send('text/html', '<!doctype html><meta name="viewport" content="width=device-width"><h1>로그인했어요</h1><p>앱으로 돌아가세요.</p>');
      }
      if (u.pathname === '/v1/auth/providers') return json({ providers: [{ id: 'google', name: 'Google' }], verifyEmail: true });
      if (u.pathname === '/v1/oauth/poll') {
        t.polls++;
        const mine = t.start && crypto.createHash('sha256').update(JSON.parse(b).secret).digest('base64url') === t.start.p;
        return json(t.done && mine ? { status: 'done', ticket: 't', name: 'Google', account: 'new', email: 'phone@example.com' } : { status: 'pending' });
      }
      json({});
    });
  }).listen(port, '0.0.0.0');
  return t;
};
