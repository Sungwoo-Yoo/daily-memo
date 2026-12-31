# Microsoft Store 에 올리기 (Windows)

스토어에서 설치하면 Microsoft 가 서명해 주기 때문에 SmartScreen("Windows의 PC 보호") 경고가 뜨지 않습니다.
업데이트도 스토어가 알아서 합니다 (스토어 버전은 앱 안의 GitHub 자동 업데이트를 쓰지 않음).

> GitHub · 사이트에서 직접 받는 `.exe` 설치 파일은 그대로 서명이 없어서, 그쪽 경고는 남습니다.
> 사이트의 Windows 다운로드 버튼을 스토어 링크로 바꾸면 대부분의 사용자는 경고 없이 설치할 수 있어요.

## 1. 개발자 계정 (한 번만)

1. https://partner.microsoft.com/dashboard 에서 **Microsoft Store** 개발자로 가입합니다.
   개인 계정은 무료이고 신분증 확인이 있습니다. (회사 계정은 사업자 확인 · 등록비가 있을 수 있어요)
2. **앱 및 게임 → 새 제품 → MSIX 또는 PWA 앱** → 이름 예약: `Daily Memo - 하루`
   (이미 쓰이는 이름이면 다른 이름으로)
3. 예약한 앱의 **제품 관리 → 제품 ID(Product identity)** 에서 세 값을 확인합니다.
   - `Package/Identity/Name` (예: `12345Haru.DailyMemo-`)
   - `Package/Identity/Publisher` (예: `CN=ABCD1234-...`)
   - `Package/Properties/PublisherDisplayName` (예: `하루랩`)

이 세 값은 `package.json` 의 `build.appx` 에 들어 있습니다 (비밀 값이 아니라 공개되는 값이에요).
스토어의 값과 한 글자라도 다르면 패키지를 올릴 때 거절됩니다. 이름 끝의 `-` 도 스토어가 준 그대로입니다.

## 2. 패키지 만들기

`main` 에 올리면 GitHub Actions 의 `store` 작업이 `DailyMemo-Store-<버전>.appx` 를 만듭니다.
Actions → 해당 실행 → Artifacts → **store-appx** 를 내려받아 압축을 풉니다.
(Windows 에서 직접: `npm ci && npm run dist:store` → `dist/` 폴더)

## 3. 제출

Partner Center 의 앱 → **제출 시작**:

- **가격 및 사용 가능 여부**: 무료 (클라우드 구독은 사이트 결제라 스토어 수수료 대상 아님 — 앱 안에서는 결제 페이지를 브라우저로 엽니다)
- **속성**: 범주 `생산성`, 개인정보 처리방침 주소 `https://dailymemo.org/privacy/`
- **연령 등급**: 설문 작성 (메모 앱 → 전체 이용가)
- **패키지**: 받은 `.appx` 업로드
- **스토어 등록 정보 (한국어)**: `docs/store/listing-ko.md` 의 문구와 `docs/store/screenshots/` 의 그림 (1920×1080)
- **제출 옵션**: 이 앱은 `runFullTrust`(일반 데스크톱 앱 권한)를 씁니다. 이유를 묻는 칸에
  "Electron 데스크톱 앱으로 사용자가 고른 폴더에 메모 파일을 저장하고, 트레이 · 전역 단축키를 씁니다" 라고 적습니다.

심사는 보통 1~3일 걸립니다. 통과하면 `https://apps.microsoft.com/detail/<스토어 ID>` 주소가 생깁니다.

## 4. 새 버전

`package.json` 의 `version` 을 올리고 → Actions 의 새 `.appx` 를 **새 제출**로 올리면 됩니다.
스토어는 같은 버전 번호를 다시 받지 않습니다.

### 저절로 제출하기

아래 비밀 값 네 개를 GitHub 저장소 → Settings → Secrets and variables → Actions 에 넣어 두면,
릴리스할 때 `ms-store` 작업이 새 `.appx` 를 스토어에 제출합니다 (심사는 그대로). 비워 두면 건너뜁니다.

| 이름 | 값 |
|---|---|
| `MS_STORE_TENANT_ID` | 파트너 센터에 연결한 Entra ID 의 테넌트 ID |
| `MS_STORE_SELLER_ID` | 파트너 센터 → 계정 설정 → Legal info → Developer 의 Seller ID (숫자) |
| `MS_STORE_CLIENT_ID` | 계정 설정 → 사용자 관리 → Microsoft Entra 애플리케이션에서 만든 앱의 클라이언트 ID (역할: 관리자) |
| `MS_STORE_CLIENT_SECRET` | 그 앱에서 만든 키. 만들 때 한 번만 보입니다. 지금 키는 **2029-01-01 만료** — 그 전에 새로 만들어 이 값만 바꿉니다 |

넣은 다음 Actions → **ms-store** → Run workflow 로 열쇠가 맞는지 확인합니다 (제출은 하지 않음).

## 참고

- 스토어 버전 설정 폴더는 Windows 가 앱별로 따로 둡니다. 기존 `.exe` 버전에서 옮겨 올 때는
  메모 폴더를 같은 곳으로 지정하면 메모는 그대로 보입니다 (클라우드를 쓰면 로그인만 하면 됩니다).
- 앱 안 설정 → 업데이트 에는 "Microsoft Store 에서 자동으로 업데이트돼요" 라고 나옵니다.
