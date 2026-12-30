'use strict';
// 네트워크 오류를 알아듣기 쉬운 한국어로 (데스크톱 Node fetch · 안드로이드 · 아이폰 오류 문구 모두)
//   what: '서버' · 'NAS' 등 상대 이름
function netErrorKo(e, what = '서버') {
  // 여러 주소(IPv4 · IPv6)를 시도하다 모두 실패하면 cause 가 AggregateError 로 온다
  const inner = e?.cause?.errors?.[0];
  const code = String(e?.cause?.code || inner?.code || e?.code || '');
  const msg = [e?.cause?.message, inner?.message, e?.message].filter(Boolean).join(' ');
  const has = (re) => re.test(code) || re.test(msg);
  const nas = what === 'NAS';

  if (has(/ENOTFOUND|EAI_AGAIN|Unable to resolve host|hostname could not be found|getaddrinfo|No address associated/i))
    return `${what} 주소를 찾을 수 없어요. 주소에 오타가 없는지, 인터넷에 연결돼 있는지 확인해 주세요.`;
  if (has(/CERT|certificate|SSL|TLS|Trust anchor|self[- ]signed|altname/i))
    return `${what}의 보안 인증서를 확인할 수 없어요. 주소가 맞는지 확인해 주세요.` + (nas ? ' NAS 의 인증서가 만료됐거나 자체 서명 인증서면 Let\'s Encrypt 인증서로 바꿔 주세요.' : ' 공용 Wi-Fi 의 로그인 화면이 가로채고 있을 수도 있어요.');
  if (has(/ECONNREFUSED|Connection refused|Could not connect to the server/i))
    return nas
      ? 'NAS 가 연결을 거부했어요. 주소의 포트 번호(예: 5006)와 NAS 의 WebDAV · HTTPS 설정이 켜져 있는지 확인해 주세요.'
      : `${what}가 연결을 거부했어요. 서버 주소가 맞는지 확인하고, 잠시 뒤 다시 시도해 주세요.`;
  if (has(/ETIMEDOUT|TimeoutError|timed out|timeout|after \d+ms|CONNECT_TIMEOUT|EHOSTUNREACH|ENETUNREACH|network is unreachable/i))
    return nas
      ? 'NAS 에 연결할 수 없어요 (응답 없음). 게스트 Wi-Fi 이거나 공유기 · 방화벽이 막고 있는지, 집 밖이라면 NAS 의 외부 접속이 열려 있는지 확인해 주세요.'
      : `${what}에 연결할 수 없어요 (응답 없음). 인터넷 연결을 확인하고, 회사 · 학교 Wi-Fi 라면 다른 네트워크에서도 시도해 주세요.`;
  if (has(/ECONNRESET|socket hang up|connection (was )?(lost|reset|abort)/i))
    return `${what}와의 연결이 중간에 끊겼어요. 잠시 뒤 다시 시도해 주세요.`;
  if (has(/fetch failed|Failed to fetch|NetworkError|network/i))
    return `${what}에 연결할 수 없어요. 주소와 인터넷 연결을 확인해 주세요.`;
  return e?.message || String(e);
}

// HTTP 상태 코드 → 한국어
function httpErrorKo(status, what = '서버') {
  if (status === 401) return '아이디 또는 비밀번호가 맞지 않아요.';
  if (status === 403) return `${what}가 접근을 막았어요. 이 계정에 그 폴더의 읽기 · 쓰기 권한이 있는지 확인해 주세요.`;
  if (status === 404 || status === 409) return '주소의 폴더를 찾을 수 없어요. 주소 끝의 경로(예: /home)를 확인해 주세요.';
  if (status === 405) return '이 주소는 WebDAV 를 지원하지 않아요. WebDAV 주소와 포트(예: 5006)인지 확인해 주세요.';
  if (status === 423) return `${what}에서 다른 프로그램이 파일을 쓰고 있어요. 잠시 뒤 다시 시도해 주세요.`;
  if (status === 507) return `${what}의 저장 공간이 부족해요.`;
  if (status >= 500) return `${what}에 문제가 생겼어요 (HTTP ${status}). 잠시 뒤 다시 시도해 주세요.`;
  return `HTTP ${status}`;
}

module.exports = { netErrorKo, httpErrorKo };
