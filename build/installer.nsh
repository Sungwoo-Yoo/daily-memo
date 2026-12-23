; 설치 첫 화면 (electron-builder 는 기본으로 첫 화면을 보여 주지 않는다). 왼쪽 그림: build/installerSidebar.bmp
; 자동 업데이트로 실행될 때는 건너뛴다
!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !define MUI_WELCOMEPAGE_TITLE "Daily Memo를 설치할게요"
  !define MUI_WELCOMEPAGE_TEXT "앱을 열면 오늘 날짜의 빈 페이지가 펼쳐져요. 생각나는 걸 적고, 할 일을 챙기고, 자정이 지나면 새 장으로 넘어가요.$\r$\n$\r$\n이미 쓰고 있다면 그대로 설치하세요. 쓰던 메모는 지워지지 않아요.$\r$\n$\r$\n[다음]을 누르면 시작해요."
  !insertmacro MUI_PAGE_WELCOME
!macroend
