'use strict';
// 자동 백업: 메모 전체를 zip 하나로 묶어 백업 폴더에 둔다 (최근 N개 유지)
// 이미지가 몇 GB 여도 앱이 멈추거나 메모리가 차지 않게 한 파일씩 읽어 바로 이어 쓴다
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');

const deflateRaw = promisify(zlib.deflateRaw);
const NAME_RE = /^DailyMemo-backup-\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?\.zip$/;
// 메모 폴더로 다른 파일이 든 폴더를 골랐을 수 있다 → 앱이 쓰는 것만 담는다
const PARTS = /^(daily|pinned|attachments|\.history|\.trash|(todos|recurring)\.json.*)$/;
const PACKED = /\.(png|jpe?g|gif|webp)$/i; // 이미 압축된 것
const CHUNK = 1024 * 1024;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = zlib.crc32 || ((buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
});

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

// files: [{ name: 'daily/2026-12-01.md', data 또는 file(경로), mtime }]. write(buf): 이어 쓰기
// 4GB 나 65,535개를 넘으면 zip64 로 적는다 (윈도우 · 맥 · 리눅스 모두 풀 수 있다)
async function writeZip(files, write) {
  const central = [];
  let offset = 0;
  let count = 0;
  let wait = [];
  let size = 0;
  const put = async (...bufs) => {
    for (const b of bufs) {
      wait.push(b);
      size += b.length;
      offset += b.length;
    }
    if (size >= CHUNK) await flush();
  };
  const flush = async () => {
    if (size) await write(Buffer.concat(wait));
    wait = [];
    size = 0;
  };
  for (const f of files) {
    let raw = f.data;
    let mtime = f.mtime;
    if (!raw) {
      try {
        raw = await fs.promises.readFile(f.file);
        mtime = (await fs.promises.stat(f.file)).mtime;
      } catch (e) {
        if (e.code === 'ENOENT') continue; // 백업하는 사이 지웠다
        throw e;
      }
    }
    const name = Buffer.from(f.name, 'utf8');
    let body = raw;
    if (raw.length && !PACKED.test(f.name)) {
      const small = await deflateRaw(raw);
      if (small.length < raw.length) body = small;
    }
    const { time, date } = dosTime(mtime || new Date());
    const far = offset >= 0xffffffff;
    const head = Buffer.alloc(26);
    head.writeUInt16LE(far ? 45 : 20, 0);
    head.writeUInt16LE(0x0800, 2); // UTF-8 파일 이름
    head.writeUInt16LE(body === raw ? 0 : 8, 4);
    head.writeUInt16LE(time, 6);
    head.writeUInt16LE(date, 8);
    head.writeUInt32LE(crc32(raw), 10);
    head.writeUInt32LE(body.length, 14);
    head.writeUInt32LE(raw.length, 18);
    head.writeUInt16LE(name.length, 22);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE((3 << 8) | (far ? 45 : 20), 4); // 유닉스에서 만든 것으로 적어야 unzip 이 한글 이름을 그대로 푼다
    head.copy(cen, 6);
    cen.writeUInt32LE((0o100644 << 16) >>> 0, 38); // 일반 파일, rw-r--r--
    cen.writeUInt32LE(far ? 0xffffffff : offset, 42);
    const extra = Buffer.alloc(far ? 12 : 0);
    if (far) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(8, 2);
      extra.writeBigUInt64LE(BigInt(offset), 4);
      cen.writeUInt16LE(extra.length, 30);
    }
    central.push(Buffer.concat([cen, name, extra]));
    count++;
    const sig = Buffer.alloc(4);
    sig.writeUInt32LE(0x04034b50, 0);
    await put(sig, head, name, body);
  }
  const start = offset;
  for (const c of central) await put(c);
  const cenSize = offset - start;
  if (count >= 0xffff || start >= 0xffffffff || cenSize >= 0xffffffff) {
    const z = Buffer.alloc(56 + 20);
    z.writeUInt32LE(0x06064b50, 0);
    z.writeBigUInt64LE(44n, 4);
    z.writeUInt16LE(45, 12);
    z.writeUInt16LE(45, 14);
    z.writeBigUInt64LE(BigInt(count), 24);
    z.writeBigUInt64LE(BigInt(count), 32);
    z.writeBigUInt64LE(BigInt(cenSize), 40);
    z.writeBigUInt64LE(BigInt(start), 48);
    z.writeUInt32LE(0x07064b50, 56);
    z.writeBigUInt64LE(BigInt(offset), 64);
    z.writeUInt32LE(1, 72);
    await put(z);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(count, 0xffff), 8);
  end.writeUInt16LE(Math.min(count, 0xffff), 10);
  end.writeUInt32LE(Math.min(cenSize, 0xffffffff), 12);
  end.writeUInt32LE(Math.min(start, 0xffffffff), 16);
  await put(end);
  await flush();
  return { files: count, bytes: offset };
}

function collect(dataDir) {
  const out = [];
  const walk = (rel) => {
    for (const ent of fs.readdirSync(path.join(dataDir, rel), { withFileTypes: true })) {
      if (!rel && !PARTS.test(ent.name)) continue;
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(r);
      else if (ent.isFile() && !/\.tmp-\d+$/.test(ent.name)) out.push({ name: r, file: path.join(dataDir, r) });
    }
  };
  walk('');
  return out;
}

const p2 = (n) => String(n).padStart(2, '0');

async function runBackup({ dataDir, backupDir, keep = 30, now = new Date() }) {
  if (!backupDir) throw new Error('백업 폴더를 골라주세요');
  if (path.resolve(backupDir).startsWith(path.resolve(dataDir) + path.sep) || path.resolve(backupDir) === path.resolve(dataDir)) {
    throw new Error('백업 폴더는 메모 폴더 밖이어야 해요');
  }
  fs.mkdirSync(backupDir, { recursive: true });
  const list = collect(dataDir);
  // 메모 폴더가 비었으면 (외장 디스크가 빠짐 등) 빈 백업이 예전 백업을 밀어내지 않게 한다
  if (!list.length) throw Object.assign(new Error('메모 폴더가 비어 있어 백업하지 않았어요'), { code: 'empty' });
  for (const f of fs.readdirSync(backupDir)) if (/\.zip\.part$/.test(f) && NAME_RE.test(f.slice(0, -5))) fs.rmSync(path.join(backupDir, f), { force: true }); // 쓰다 만 것
  const stamp = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}`;
  let name = `DailyMemo-backup-${stamp}.zip`;
  for (let i = 2; fs.existsSync(path.join(backupDir, name)); i++) name = `DailyMemo-backup-${stamp}-${i}.zip`;
  const tmp = path.join(backupDir, name + '.part');
  let done;
  try {
    const out = await fs.promises.open(tmp, 'w');
    try {
      done = await writeZip(list, (b) => out.writeFile(b));
      await out.sync();
    } finally {
      await out.close();
    }
    fs.renameSync(tmp, path.join(backupDir, name));
  } catch (e) {
    fs.rmSync(tmp, { force: true }); // 공간이 모자라면 쓰다 만 것이 자리를 차지하지 않게
    throw e;
  }
  // 오래된 백업 정리 (이 앱이 만든 파일만)
  const old = fs
    .readdirSync(backupDir)
    .filter((f) => NAME_RE.test(f))
    .sort()
    .reverse()
    .slice(Math.max(1, keep));
  for (const f of old) fs.rmSync(path.join(backupDir, f), { force: true });
  return { file: path.join(backupDir, name), ...done, removed: old.length };
}

module.exports = { runBackup, writeZip, crc32 };
