// App Store Connect API: 아이폰 앱을 TestFlight 에 올릴 때 쓴다 (.github/workflows/ios-release.yml)
//   node .github/asc.mjs check            저장소 Secrets 에 넣은 값 네 개가 맞는지 먼저 본다 (틀리면 어느 칸인지 알려 준다)
//   node .github/asc.mjs key              API 키(.p8)를 파일 모양 그대로 표준 출력에 쓴다
//   node .github/asc.mjs wait <빌드번호>   애플이 올린 빌드를 다 처리할 때까지 기다린다
// 공개 저장소라 이 로그는 누구나 볼 수 있다: 이름 · 이메일 같은 계정 정보가 든 응답은 찍지 않는다
import crypto from 'node:crypto';
import fs from 'node:fs';

const HOST = process.env.ASC_HOST || 'https://api.appstoreconnect.apple.com';
const BUNDLE = 'org.dailymemo.app';
const NAMES = ['ASC_ISSUER_ID', 'ASC_KEY_ID', 'ASC_KEY_P8', 'APPLE_TEAM_ID'];
const env = Object.fromEntries(NAMES.map((n) => [n, (process.env[n] || '').trim()]));

function fail(message) {
  console.log(`::error::${message}`);
  process.exit(1);
}

// 메모장으로 열어 복사하면 줄바꿈이나 앞뒤 줄이 빠지기도 한다 → 내용만 추려 원래 모양으로
function pem() {
  let text = env.ASC_KEY_P8.replace(/\\n/g, '\n');
  if (!text.includes('-----')) {
    const decoded = Buffer.from(text, 'base64').toString('latin1');
    if (decoded.startsWith('-----BEGIN')) text = decoded;
  }
  const body = text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const out = `-----BEGIN PRIVATE KEY-----\n${(body.match(/.{1,64}/g) || []).join('\n')}\n-----END PRIVATE KEY-----\n`;
  let key;
  try {
    key = crypto.createPrivateKey(out);
  } catch {
    fail('ASC_KEY_P8 이 올바른 키가 아니에요. AuthKey_….p8 파일을 메모장으로 열어 처음(-----BEGIN)부터 끝(PRIVATE KEY-----)까지 그대로 넣어 주세요');
  }
  if (key.asymmetricKeyType !== 'ec') fail('ASC_KEY_P8 이 애플 API 키가 아니에요');
  return out;
}

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

function token() {
  const now = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: 'ES256', kid: env.ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: env.ASC_ISSUER_ID, iat: now - 30, exp: now + 900, aud: 'appstoreconnect-v1' })}`;
  return `${data}.${crypto.sign('sha256', Buffer.from(data), { key: pem(), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function get(path) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(HOST + path, { headers: { authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(30000) });
      if (res.status >= 500 && i < 4) throw new Error(`HTTP ${res.status}`);
      const body = await res.json().catch(() => ({}));
      return { status: res.status, data: body.data, code: body.errors?.[0]?.code || '' };
    } catch (err) {
      if (i >= 4) fail(`애플 서버에 연결하지 못했어요 (${err.message})`);
      await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
    }
  }
}

function refused(r) {
  if (r.status === 401) fail('애플이 키를 받아들이지 않았어요. ASC_KEY_ID(키 ID) · ASC_ISSUER_ID(Issuer ID) · ASC_KEY_P8 이 같은 "팀 키"의 값인지 봐 주세요 (애플 로그인용 키가 아니에요)');
  if (r.code.includes('AGREEMENT')) fail('App Store Connect 의 계약에 아직 동의하지 않았어요. 로그인하면 위쪽에 나오는 안내에서 동의해 주세요');
  if (r.status === 403) fail(`이 키로는 볼 수 없어요 (${r.code}). 키의 접근 권한이 "관리자(Admin)" 인지 봐 주세요`);
  if (r.status !== 200) fail(`애플 서버가 ${r.status} 로 답했어요 (${r.code})`);
}

async function app() {
  const r = await get(`/v1/apps?filter[bundleId]=${BUNDLE}&fields[apps]=bundleId`);
  refused(r);
  const found = r.data.find((a) => a.attributes.bundleId === BUNDLE);
  if (!found) fail(`App Store Connect 에 번들 ID 가 ${BUNDLE} 인 앱이 없어요. 앱 → + → 신규 앱에서 먼저 만들어 주세요`);
  return found.id;
}

const commands = {
  async check() {
    const missing = NAMES.filter((n) => !env[n]);
    const ready = (v) => process.env.GITHUB_OUTPUT && fs.appendFileSync(process.env.GITHUB_OUTPUT, `ready=${v}\n`);
    if (missing.length === NAMES.length) {
      console.log('::notice::애플 키가 없어서 TestFlight 에는 올리지 않아요');
      return ready(false);
    }
    if (missing.length) fail(`Secrets 에 ${missing.join(', ')} 이(가) 없어요`);
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(env.ASC_ISSUER_ID)) fail('ASC_ISSUER_ID 모양이 달라요. "Issuer ID" 는 12345678-1234-… 처럼 - 가 네 개 든 36자예요');
    if (!/^[A-Z0-9]{10}$/.test(env.ASC_KEY_ID)) fail('ASC_KEY_ID 모양이 달라요. "키 ID" 는 대문자와 숫자 10자예요');
    if (!/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID)) fail('APPLE_TEAM_ID 모양이 달라요. "팀 ID" 는 대문자와 숫자 10자예요');
    await app();
    // 서명 인증서를 애플이 만들어 관리하게 하려면 관리자 키여야 한다 (사용자 목록은 관리자만 볼 수 있다)
    const admin = await get('/v1/users?limit=1&fields[users]=roles');
    if (admin.status === 403) fail('키의 접근 권한이 "관리자(Admin)" 가 아니에요. 만든 키의 권한은 바꿀 수 없으니 관리자 키를 새로 만들어 주세요');
    refused(admin);
    console.log('키와 앱 등록을 확인했어요');
    ready(true);
  },
  key() {
    process.stdout.write(pem());
  },
  async wait(build) {
    const id = await app();
    let last = '';
    for (const end = Date.now() + 50 * 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, Number(process.env.ASC_WAIT) || 30_000))) {
      const r = await get(`/v1/builds?filter[app]=${id}&filter[version]=${build}&fields[builds]=version,processingState,usesNonExemptEncryption`);
      refused(r);
      const b = r.data[0]?.attributes;
      const state = b?.processingState || '아직 목록에 없음';
      if (state !== last) console.log(`${new Date().toISOString().slice(11, 19)} 빌드 ${build}: ${state}`);
      last = state;
      if (state === 'FAILED' || state === 'INVALID') fail('애플이 이 빌드를 받아들이지 않았어요. 이유는 개발자 계정으로 온 이메일에 있어요');
      if (state === 'VALID') {
        console.log(`::notice::TestFlight 에 빌드 ${build} 이(가) 올라갔어요${b.usesNonExemptEncryption == null ? ' (수출 규정 질문에 답하면 설치할 수 있어요)' : ''}`);
        return;
      }
    }
    console.log('::warning::애플이 아직 처리하고 있어요. App Store Connect 의 TestFlight 에서 확인해 주세요');
  },
};

await commands[process.argv[2]](...process.argv.slice(3));
