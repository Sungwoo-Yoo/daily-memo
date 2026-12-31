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
printf '%s' "$MAC_CERT_CER" | tr -d ' \r\n' | openssl base64 -d -A > "$D/cert.cer" || stop 'MAC_CERT_CER 를 읽을 수 없어요 (base64 글자가 아님)'
openssl x509 -inform DER -in "$D/cert.cer" -out "$D/cert.pem" 2> /dev/null || stop 'MAC_CERT_CER 가 인증서가 아니에요'
openssl pkey -in "$D/key.pem" -noout 2> /dev/null || stop 'MAC_CERT_KEY 가 비밀 키가 아니에요 (BEGIN 줄부터 END 줄까지 모두 넣기)'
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
rm -f "$D/key.pem"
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
