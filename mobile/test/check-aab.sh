#!/usr/bin/env bash
# 플레이스토어용 AAB 확인: 화면이 들어 있고, 구독(바깥 결제) 기능이 빠졌고, 시험 코드가 없는지
set -euo pipefail
A=$1
unzip -p "$A" base/assets/public/index.html > /tmp/aab-index.html
grep -q 'src="mobile.js"' /tmp/aab-index.html
if grep -q selftest /tmp/aab-index.html; then echo "::error::시험 코드가 들어 있어요"; exit 1; fi
unzip -p "$A" base/assets/public/mobile.js > /tmp/aab-mobile.js
if grep -q '결제 주소가 서버 주소와 달라요\|\\uACB0\\uC81C \\uC8FC\\uC18C\\uAC00' /tmp/aab-mobile.js; then echo "::error::스토어용인데 결제 페이지 열기가 들어 있어요"; exit 1; fi
ls -la "$A"
# Play Console 의 질문에 답할 때 볼 권한 목록
find android/app/build/intermediates/merged_manifest* -path '*elease*' -name AndroidManifest.xml 2>/dev/null | head -1 | xargs -r grep -oE 'uses-permission[^>]*android:name="[^"]+"' | grep -oE '"[^"]+"' | sort -u || true
echo "AAB 확인 완료"
