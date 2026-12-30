; 설치 첫 화면 (electron-builder 는 기본으로 첫 화면을 보여 주지 않는다). 왼쪽 그림: build/installerSidebar.bmp
; 자동 업데이트로 실행될 때는 건너뛴다
!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !define MUI_WELCOMEPAGE_TITLE "Daily Memo를 설치할게요"
  !define MUI_WELCOMEPAGE_TEXT "앱을 열면 오늘 날짜의 빈 페이지가 펼쳐져요. 생각나는 걸 적고, 할 일을 챙기고, 자정이 지나면 새 장으로 넘어가요.$\r$\n$\r$\n이미 쓰고 있다면 그대로 설치하세요. 쓰던 메모는 지워지지 않아요.$\r$\n$\r$\n[다음]을 누르면 시작해요."
  !insertmacro MUI_PAGE_WELCOME
!macroend

; 업데이트할 때는 아무것도 묻지 않는다: 진행 막대만 잠깐 보이고, 끝나면 앱이 저절로 다시 켜진다.
; (그냥 두면 "누가 쓸까요" 와 "마침" 을 눌러야 끝난다. 처음 설치할 때는 그대로 묻는다)
; 새 버전의 설치 파일에 들어가는 것이라, 예전 버전을 쓰던 사람이 올라올 때도 바로 적용된다
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} ${isUpdated}
      ; 전에 설치한 그대로. 모든 사용자용으로 설치했으면 그쪽을 고친다 (윈도우가 관리자 확인을 묻는다)
      ${if} $hasPerMachineInstallation == "1"
      ${andIf} $hasPerUserInstallation == "0"
        ${ifNot} ${UAC_IsAdmin}
          ShowWindow $HWNDPARENT ${SW_HIDE}
          !insertmacro UAC_RunElevated
          ; "아니요" 를 눌러 설치하지 못했으면 쓰던 버전을 다시 켠다 (업데이트하려고 앱을 이미 껐다)
          ${if} $0 != 0
            Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
          ${endIf}
          Quit
        ${endIf}
        StrCpy $isForceMachineInstall "1"
      ${else}
        StrCpy $isForceCurrentInstall "1"
      ${endIf}
    ${endIf}
  !endif
!macroend

!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function finishIfUpdated
    ${if} ${isUpdated}
      ${if} ${isForceRun}
        HideWindow
        Call StartApp
      ${endIf}
      Abort
    ${endIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE finishIfUpdated
  !insertmacro MUI_PAGE_FINISH
!macroend
