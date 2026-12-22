'use strict';
/* exported compressImage */
// 넣은 이미지를 줄여서 저장한다: 긴 변 2560px 이하, WebP(품질 85%).
// 클라우드에는 압축 → 암호화 순서로 올라간다 (암호문은 더 줄일 수 없으므로 압축은 앱에서).
//  - 아이폰 · 아이패드(WebKit)는 WebP 로 저장하지 못한다 → 사진은 JPEG, 투명하거나 캡처 같은 그림은 PNG
//  - GIF(움직이는 그림)는 그대로, 압축해도 작아지지 않으면 원본을 쓴다
//  - 원본을 쓸 때도 촬영 위치 같은 사진 정보는 뺀다 (공유 링크로 나갈 수 있으므로)
const IMG_MAX_EDGE = 2560;
const IMG_QUALITY = 0.85;
const IMG_LIGHT = 150 * 1024; // 작고 이미 가벼운 그림은 손대지 않는다 (아이콘·작은 캡처가 흐려지지 않게)
const IMG_BIG_PNG = 1024 * 1024; // PNG 로 이보다 크고 JPEG 가 훨씬 작으면 사진으로 본다

async function compressImage(file) {
  const src = new Uint8Array(await file.arrayBuffer());
  const type = file.type;
  const orig = () => ({ bytes: stripMeta(src, type), ext: type.split('/')[1] });
  if (type === 'image/gif') return orig();
  const url = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    // <img> 로 읽는다: 휴대폰 사진의 회전 정보가 어느 브라우저에서나 적용된다
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('이미지를 읽지 못함'));
      img.src = url;
    });
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh) return orig();
    const scale = Math.min(1, IMG_MAX_EDGE / Math.max(nw, nh));
    if (scale === 1 && file.size < IMG_LIGHT) return orig();
    canvas.width = Math.max(1, Math.round(nw * scale));
    canvas.height = Math.max(1, Math.round(nh * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: type !== 'image/jpeg' });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await encodeImage(canvas, ctx, type);
    // PNG 로만 줄일 수 있을 때는 크기를 줄여도 커지는 일이 있다 → 원본이 더 작으면 원본
    if (!blob || ((scale === 1 || blob.type !== 'image/webp') && blob.size >= file.size)) return orig();
    return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: blob.type.split('/')[1] };
  } catch {
    return orig();
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0; // 아이폰은 캔버스 메모리를 늦게 돌려준다
  }
}

// 지원하지 않는 형식을 달라고 하면 브라우저는 PNG 를 준다 → 작은 그림으로 한 번만 확인
let webpOk = null;
function canWebp() {
  return (webpOk ||= new Promise((r) => {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    c.toBlob((b) => r(!!b && b.type === 'image/webp'), 'image/webp');
  }));
}

async function encodeImage(canvas, ctx, type) {
  const to = (t) => new Promise((r) => canvas.toBlob(r, t, IMG_QUALITY));
  if (await canWebp()) return to('image/webp');
  if (type === 'image/jpeg') return to('image/jpeg');
  const png = await to('image/png');
  if (png && png.size < IMG_BIG_PNG) return png;
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) return png; // 투명한 곳이 있음
  const jpg = await to('image/jpeg');
  return jpg && (!png || jpg.size * 3 < png.size) ? jpg : png;
}

// 원본에서 사진 정보(위치 · 기기 · 시각)를 뺀다. 화질은 그대로. 모르는 모양이면 손대지 않는다
function stripMeta(b, type) {
  try {
    const out = type === 'image/jpeg' ? stripJpeg(b) : type === 'image/png' ? stripPng(b) : type === 'image/webp' ? stripWebp(b) : null;
    return out || b;
  } catch {
    return b;
  }
}

const joinBytes = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};
const tagAt = (b, i, n = 4) => String.fromCharCode(...b.subarray(i, i + n));

function stripJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts = [b.subarray(0, 2)];
  let orient = 1;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xd9) {
      i += 2;
      break;
    }
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    if (end > b.length) return null;
    const app2 = m === 0xe2 && tagAt(b, i + 4, 11) !== 'ICC_PROFILE'; // 색 정보만 남긴다 (여러 장 묶음 표시 등은 뺌)
    if (m === 0xe1) orient = exifOrientation(b.subarray(i + 4, end)) || orient;
    else if (!app2 && m !== 0xed && m !== 0xfe) parts.push(b.subarray(i, end));
    i = end;
    if (m === 0xda) {
      // 그림 자료: 다음 표식까지
      let j = i;
      while (j + 1 < b.length && !(b[j] === 0xff && b[j + 1] !== 0 && b[j + 1] !== 0xff && (b[j + 1] < 0xd0 || b[j + 1] > 0xd7))) j++;
      if (j + 1 >= b.length) return null;
      parts.push(b.subarray(i, j));
      i = j;
    }
  }
  // 끝 표식 뒤에 붙은 것(아이폰의 다른 장, 움직이는 사진)도 버린다
  parts.push(new Uint8Array([0xff, 0xd9]));
  // 회전 정보는 남겨야 사진이 눕지 않는다. JFIF(APP0)가 있으면 그 뒤에
  if (orient > 1) {
    const at = parts[1] && parts[1][1] === 0xe0 ? 2 : 1;
    parts.splice(at, 0, new Uint8Array([
      0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8,
      0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orient, 0, 0, 0, 0, 0, 0,
    ]));
  }
  return joinBytes(parts);
}

function exifOrientation(s) {
  if (tagAt(s, 0) !== 'Exif' || s.length < 14) return 0;
  const t = s.subarray(6);
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const le = tagAt(t, 0, 2) === 'II';
  const ifd = v.getUint32(4, le);
  const n = v.getUint16(ifd, le);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (v.getUint16(e, le) !== 0x0112) continue;
    const o = v.getUint16(e + 8, le);
    return o >= 1 && o <= 8 ? o : 0;
  }
  return 0;
}

function stripPng(b) {
  if (tagAt(b, 1, 3) !== 'PNG') return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts = [b.subarray(0, 8)];
  for (let i = 8; i + 12 <= b.length;) {
    const end = i + 12 + v.getUint32(i);
    if (end > b.length) return null;
    const t = tagAt(b, i + 4);
    if (!['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME'].includes(t)) parts.push(b.subarray(i, end));
    if (t === 'IEND') return joinBytes(parts);
    i = end;
  }
  return null;
}

function stripWebp(b) {
  if (tagAt(b, 0) !== 'RIFF' || tagAt(b, 8) !== 'WEBP') return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts = [b.slice(0, 12)];
  for (let i = 12; i + 8 <= b.length;) {
    const size = v.getUint32(i + 4, true);
    const end = i + 8 + size + (size & 1);
    if (i + 8 + size > b.length) return null;
    const t = tagAt(b, i);
    if (t !== 'EXIF' && t !== 'XMP ') {
      const c = b.slice(i, end);
      if (t === 'VP8X') c[8] &= ~0x0c; // "사진 정보 있음" 표시도 끈다
      parts.push(c);
    }
    i = end;
  }
  const out = joinBytes(parts);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { stripMeta };
