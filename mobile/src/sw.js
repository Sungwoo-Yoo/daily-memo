// 웹 버전의 서비스 워커: 메모 속 이미지(memo://asset/<이름>)를 브라우저가 열 수 있게 한다.
// 이미지는 화면(페이지)이 가진 저장소에 있으므로, <앱 주소>/__asset/<이름> 요청이 오면 그 페이지에 물어서 돌려준다.
// (암호를 푼 이미지는 페이지 밖 어디에도 따로 저장하지 않는다)
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp' };

async function ask(clientId, name) {
  let client = clientId && (await self.clients.get(clientId));
  if (!client) client = (await self.clients.matchAll({ type: 'window' }))[0];
  if (!client) return null;
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 20000);
    ch.port1.onmessage = (m) => {
      clearTimeout(t);
      resolve(m.data);
    };
    client.postMessage({ type: 'dm-asset', name }, [ch.port2]);
  });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const i = url.pathname.indexOf('/__asset/');
  if (url.origin !== self.location.origin || i < 0) return;
  const name = decodeURIComponent(url.pathname.slice(i + '/__asset/'.length));
  e.respondWith(
    ask(e.clientId || e.resultingClientId, name).then((buf) => {
      if (!buf) return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
      const ext = (name.split('.').pop() || '').toLowerCase();
      return new Response(buf, { headers: { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' } });
    })
  );
});
