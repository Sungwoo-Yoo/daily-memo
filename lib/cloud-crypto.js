'use strict';
// 클라이언트 쪽 암호 (daily-memo-server/PROTOCOL.md 1장). 서버 저장소의 client/crypto.js 와 같은 내용
const crypto = require('crypto');

const KDF = { alg: 'scrypt', N: 131072, r: 8, p: 1 };
const scrypt = (pw, kdf) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(pw, Buffer.from(kdf.salt, 'base64'), 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r + 64 * 1024 * 1024 },
      (e, k) => (e ? reject(e) : resolve(k))));
const hkdf = (key, info) => Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), info, 32));

async function deriveKeys(secret, kdf) {
  const master = await scrypt(Buffer.from(String(secret).normalize('NFKC'), 'utf8'), kdf);
  return { authKey: hkdf(master, 'dm-auth'), wrapKey: hkdf(master, 'dm-wrap') };
}
const newKdf = (over = {}) => ({ ...KDF, salt: crypto.randomBytes(16).toString('base64'), ...over });

function seal(key, plain) {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, body, c.getAuthTag()]);
}
function open(key, box) {
  if (box.length < 29 || box[0] !== 1) throw new Error('알 수 없는 암호문 형식');
  const d = crypto.createDecipheriv('aes-256-gcm', key, box.subarray(1, 13));
  d.setAuthTag(box.subarray(box.length - 16));
  return Buffer.concat([d.update(box.subarray(13, box.length - 16)), d.final()]);
}

// 복구 코드: 24자 Crockford base32 → XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function newRecoveryCode() {
  const b = crypto.randomBytes(24);
  let s = '';
  for (const x of b) s += B32[x & 31];
  return s.match(/.{4}/g).join('-');
}
const normRecovery = (code) =>
  String(code).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

const docId = (vaultKey, docKey) => crypto.createHmac('sha256', vaultKey).update('doc:' + docKey).digest('hex').slice(0, 32);
const blobId = (vaultKey, name) => crypto.createHmac('sha256', vaultKey).update('blob:' + name).digest('hex').slice(0, 32);

function sealUpdate(vaultKey, docKey, update) {
  const k = Buffer.from(docKey, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(k.length);
  return seal(vaultKey, Buffer.concat([len, k, Buffer.from(update)]));
}
function openUpdate(vaultKey, box) {
  const p = open(vaultKey, box);
  const n = p.readUInt32BE(0);
  return { docKey: p.subarray(4, 4 + n).toString('utf8'), update: new Uint8Array(p.subarray(4 + n)) };
}

// 가입에 필요한 값을 한 번에 만든다
async function makeAccount(password, opts = {}) {
  const vaultKey = crypto.randomBytes(32);
  const kdf = newKdf(opts.kdf);
  const k = await deriveKeys(password, kdf);
  const recoveryCode = newRecoveryCode();
  const recKdf = newKdf(opts.kdf);
  const rk = await deriveKeys(normRecovery(recoveryCode), recKdf);
  return {
    vaultKey,
    recoveryCode,
    body: {
      kdf,
      authKey: k.authKey.toString('base64'),
      wrappedKey: seal(k.wrapKey, vaultKey).toString('base64'),
      recovery: { kdf: recKdf, authKey: rk.authKey.toString('base64'), wrapped: seal(rk.wrapKey, vaultKey).toString('base64') },
    },
  };
}

module.exports = { KDF, deriveKeys, newKdf, seal, open, newRecoveryCode, normRecovery, docId, blobId, sealUpdate, openUpdate, makeAccount };
