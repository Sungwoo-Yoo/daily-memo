// 휴대폰용 crypto: 데스크톱 코드가 쓰는 Node crypto 함수만, 검증된 순수 JS 구현(@noble)으로
import { Buffer } from 'buffer';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { scrypt as nscrypt, scryptAsync } from '@noble/hashes/scrypt.js';
import { gcm } from '@noble/ciphers/aes.js';

const HASHES = { sha1, sha256 };
const bytes = (v, enc) => (typeof v === 'string' ? Buffer.from(v, enc || 'utf8') : Buffer.from(v.buffer ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : v));
const out = (u8, enc) => {
  const b = Buffer.from(u8);
  return enc ? b.toString(enc) : b;
};
const hashFn = (alg) => {
  const h = HASHES[String(alg).toLowerCase()];
  if (!h) throw new Error('지원하지 않는 해시: ' + alg);
  return h;
};

export function createHash(alg) {
  const h = hashFn(alg).create();
  const o = {
    update(d, enc) {
      h.update(bytes(d, enc));
      return o;
    },
    digest: (enc) => out(h.digest(), enc),
  };
  return o;
}

export function createHmac(alg, key) {
  const h = hmac.create(hashFn(alg), bytes(key));
  const o = {
    update(d, enc) {
      h.update(bytes(d, enc));
      return o;
    },
    digest: (enc) => out(h.digest(), enc),
  };
  return o;
}

export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return Buffer.from(b);
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length');
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a[i] ^ b[i];
  return x === 0;
}

export function hkdfSync(alg, ikm, salt, info, len) {
  const r = hkdf(hashFn(alg), bytes(ikm), bytes(salt), bytes(info), len);
  return r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength);
}

const scryptOpts = (o = {}) => ({ N: o.N || o.cost || 16384, r: o.r || o.blockSize || 8, p: o.p || o.parallelization || 1 });
export function scryptSync(pw, salt, len, o) {
  return Buffer.from(nscrypt(bytes(pw), bytes(salt), { ...scryptOpts(o), dkLen: len }));
}
export function scrypt(pw, salt, len, o, cb) {
  if (typeof o === 'function') {
    cb = o;
    o = {};
  }
  scryptAsync(bytes(pw), bytes(salt), { ...scryptOpts(o), dkLen: len, asyncTick: 20 }).then(
    (k) => cb(null, Buffer.from(k)),
    (e) => cb(e)
  );
}

// AES-256-GCM: Node 처럼 update/final 로 쓰지만 실제 암호화는 final 에서 한 번에 (메모 크기라 충분)
function gcmCipher(alg, key, iv, decrypt) {
  if (String(alg).toLowerCase() !== 'aes-256-gcm') throw new Error('지원하지 않는 암호: ' + alg);
  const chunks = [];
  let tag = null;
  return {
    update(d) {
      chunks.push(bytes(d));
      return Buffer.alloc(0);
    },
    final() {
      const c = gcm(bytes(key), bytes(iv));
      const data = Buffer.concat(chunks);
      if (decrypt) {
        if (!tag) throw new Error('auth tag 없음');
        return Buffer.from(c.decrypt(Buffer.concat([data, tag])));
      }
      const r = c.encrypt(data);
      tag = Buffer.from(r.subarray(r.length - 16));
      return Buffer.from(r.subarray(0, r.length - 16));
    },
    getAuthTag: () => tag,
    setAuthTag(t) {
      tag = bytes(t);
    },
  };
}
export const createCipheriv = (alg, key, iv) => gcmCipher(alg, key, iv, false);
export const createDecipheriv = (alg, key, iv) => gcmCipher(alg, key, iv, true);

export default { createHash, createHmac, randomBytes, timingSafeEqual, hkdfSync, scryptSync, scrypt, createCipheriv, createDecipheriv };
