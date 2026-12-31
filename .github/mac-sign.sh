#!/usr/bin/env bash
# Mac 프로그램 서명 · 공증 준비 (build.yml 의 Mac 작업에서). 비밀 값이 없으면 아무것도 하지 않는다 (예전처럼 ad-hoc 서명).
#   MAC_CERT_KEY  인증서를 신청할 때 만든 비밀 키 (-----BEGIN PRIVATE KEY----- … 그대로)
#   MAC_CERT_CER  애플이 준 developerID_application.cer 를 base64 로 바꾼 글자
#   ASC_KEY_ID · ASC_ISSUER_ID · ASC_KEY_P8  공증에 쓰는 App Store Connect 키 (아이폰 앱을 올릴 때와 같은 것)
# 저장소가 공개라 로그도 공개다 → 인증서의 이름은 가린다
set -euo pipefail
if [ -z "${MAC_CERT_KEY:-}" ] && [ -z "${MAC_CERT_CER:-}" ]; then
  echo '::notice::Mac 서명 비밀 값이 없어 서명 없이 만들어요'
  exit 0
fi
stop() { echo "::error::$1"; exit 1; }
for v in MAC_CERT_KEY MAC_CERT_CER ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_P8; do [ -n "${!v:-}" ] || stop "비밀 값 $v 이(가) 없어요"; done

# 맥에 원래 있는 openssl 을 쓴다 (따로 깐 새 openssl 이 만든 .p12 는 키체인이 읽지 못한다)
openssl() { if [ "$(uname)" = Darwin ]; then /usr/bin/openssl "$@"; else command openssl "$@"; fi; }
ASC_KEY_ID="$(printf '%s' "$ASC_KEY_ID" | tr -d ' \r\n')"
ASC_ISSUER_ID="$(printf '%s' "$ASC_ISSUER_ID" | tr -d ' \r\n')"

umask 077
D="$RUNNER_TEMP/macsign"
mkdir -p "$D"
printf '%s\n' "$MAC_CERT_KEY" | tr -d '\r' > "$D/key.pem"
# base64 는 node 로 푼다 (맥의 openssl 은 긴 한 줄을 못 읽을 수 있다). 인증서 글(BEGIN CERTIFICATE)을 그대로 넣어도 된다
node -e '
  const fs = require("fs"), v = process.env.MAC_CERT_CER.replace(/^\uFEFF/, "").trim();
  const bad = (m) => { console.log("::error::MAC_CERT_CER " + m); process.exit(1); };
  if (/PRIVATE KEY/.test(v)) bad("에 비밀 키가 들어 있어요 (MAC_CERT_KEY 와 바뀜)");
  if (/CERTIFICATE REQUEST/.test(v)) bad("에 신청서가 들어 있어요 (애플에서 받은 .cer 파일이어야 함)");
  if (/ToBase64String|Set-Clipboard|\.cer/i.test(v)) bad("에 파일 내용이 아니라 명령어나 파일 이름이 들어 있어요");
  const t = v.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(t)) bad("에 base64 가 아닌 글자가 있어요 (길이 " + t.length + ")");
  let d = Buffer.from(t, "base64");
  if (/^-----BEGIN CERTIFICATE-----/.test(d.toString("latin1"))) d = Buffer.from(d.toString("latin1").replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, ""), "base64");
  const want = d[0] === 0x30 && d[1] === 0x82 ? d.readUInt16BE(2) + 4 : 0;
  if (!want) bad("가 인증서가 아니에요 (다른 파일, 길이 " + d.length + ")");
  if (want > d.length) bad("가 중간에 잘렸어요 (" + d.length + " / " + want + ")");
  // 무슨 파일인지: 앞머리의 모양으로 안다 (내용은 찍지 않는다)
  const in1 = d.subarray(4, 7).toString("hex"), in2 = d.subarray(8, 11).toString("hex");
  if (in1 === "020100") bad("에 비밀 키가 들어 있어요");
  if (in1 === "020103") bad("에 .p12 파일이 들어 있어요");
  if (in1.startsWith("06")) bad("에 .p7b 파일이 들어 있어요");
  if (in2 === "020100") bad("에 신청서가 들어 있어요 (애플에서 받은 .cer 파일이어야 함)");
  let x;
  try { x = new (require("crypto").X509Certificate)(d.subarray(0, want)); }
  catch (e) { bad("를 인증서로 읽지 못했어요 (길이 " + want + "/" + d.length + ", 앞머리 " + in1 + " " + in2 + ", " + (e.code || e.name) + ")"); }
  fs.writeFileSync(process.argv[1], x.toString());
' "$D/cert.pem"
openssl x509 -in "$D/cert.pem" -noout || stop '맥의 openssl 이 인증서를 읽지 못했어요'
openssl pkey -in "$D/key.pem" -out "$D/key2.pem" 2> /dev/null || stop 'MAC_CERT_KEY 가 비밀 키가 아니에요 (BEGIN 줄부터 END 줄까지 모두 넣기)'
[ "$(openssl x509 -in "$D/cert.pem" -noout -pubkey)" = "$(openssl pkey -in "$D/key.pem" -pubout)" ] || stop '인증서와 비밀 키가 서로 짝이 아니에요'
openssl x509 -in "$D/cert.pem" -noout -checkend 0 > /dev/null || stop '인증서 기한이 지났어요'

CN="$(openssl x509 -in "$D/cert.pem" -noout -subject -nameopt multiline,utf8,-esc_msb | sed -n 's/^ *commonName *= *//p')"
NAME="${CN#Developer ID Application: }"
[ "$NAME" != "$CN" ] || stop '"Developer ID Application" 인증서가 아니에요 (다른 종류를 골랐어요)'
echo "::add-mask::$NAME"
echo "::add-mask::${NAME% (*}"

# 애플의 중간 인증서까지 묶는다 (맥에 없을 수도 있다)
CA=()
if curl -sSfL --retry 3 -m 30 -o "$D/ca.cer" https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer && openssl x509 -inform DER -in "$D/ca.cer" -out "$D/ca.pem"; then CA=(-certfile "$D/ca.pem"); fi
PW="$(openssl rand -hex 24)"
echo "::add-mask::$PW"
openssl pkcs12 -export -inkey "$D/key.pem" -in "$D/cert.pem" ${CA[@]+"${CA[@]}"} -out "$D/cert.p12" -passout "pass:$PW"
rm -f "$D/key.pem" "$D/key2.pem"
node .github/asc.mjs key > "$D/AuthKey_$ASC_KEY_ID.p8"
{
  echo "CSC_LINK=$D/cert.p12"
  echo "CSC_KEY_PASSWORD=$PW"
  echo "APPLE_API_KEY=$D/AuthKey_$ASC_KEY_ID.p8"
  echo "APPLE_API_KEY_ID=$ASC_KEY_ID"
  echo "APPLE_API_ISSUER=$ASC_ISSUER_ID"
  echo "MAC_SIGN_NAME=$NAME"
} >> "$GITHUB_ENV"
echo '서명 준비 완료'
