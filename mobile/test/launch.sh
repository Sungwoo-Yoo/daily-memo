#!/usr/bin/env bash
# 시작 화면 시험 (안드로이드 12 에뮬레이터): 보통 크기와, 삼성 One UI 4 처럼 시스템이 로고를 절반 크기로 그릴 때
#  bash mobile/test/launch.sh <새 apk> [예전 apk]
set -u
NEW=$1 OLD=${2:-} bad=0
small() { # 시스템 시작 화면의 아이콘 크기를 160dp → 80dp 로
  adb root >/dev/null; sleep 3; adb wait-for-device
  adb shell cmd overlay fabricate --target android --name small android:dimen/starting_surface_icon_size 0x05 0x5001
  adb shell cmd overlay enable --user 0 com.android.shell:small
  adb shell cmd overlay list | grep -F '[x] com.android.shell:small' || { echo '::error title=launch::아이콘 크기를 바꾸지 못함'; bad=1; }
  adb shell pkill -f com.android.systemui; sleep 15
}
run() { node mobile/test/launch.cjs "$@" || bad=1; }
if [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" -lt 31 ]; then adb install -r "$NEW"; run launch-old-android --report; exit $bad; fi
adb shell wm size; adb shell wm density
if [ -n "$OLD" ]; then adb install -r "$OLD"; run old-normal --report; fi
[ -n "$OLD" ] && adb uninstall org.dailymemo.app
adb install -r "$NEW"; run launch-normal
small
run launch-small
if [ -n "$OLD" ]; then adb uninstall org.dailymemo.app; adb install -r "$OLD"; run old-small --report; fi
exit $bad
