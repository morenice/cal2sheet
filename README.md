# cal2sheet

개인 Google 계정의 캘린더 이벤트를 매월 자동으로 Google Sheets에 정리하는 Apps Script.
시간을 어디에 썼는지 돌아보고 다음 계획을 세우는 데 쓸 데이터를 만든다.

- 구글 캘린더의 내용을 구글 시트에 월별/연도별 정리 자동화 스크립트
- 구글 시트에서 메뉴로 기능 제공 (캘린더 불러오기, 시트 채우기 및 초기화)

## 시트 구조

| 탭 | 내용 |
|---|---|
| `월별 상세 YYYY` | 이벤트 행 단위 목록 (연도별 탭 자동 생성) |
| `주별 집계` / `월별 집계` | 캘린더별 건수·시간 합계 |
| `분기 요약` | 월별 집계에서 수식으로 자동 산출 |
| `설정` | 수집할 캘린더 선택(체크박스), 실행 로그·수집 현황 |

메뉴(**📅 캘린더 정리**): 지난달/특정 연-월/특정 분기 생성, 백필, AI 요약용 내보내기, 캘린더 목록 갱신, 수집 현황 갱신, 데이터 초기화, 월간 자동 실행(매월 1일 04시) 켜기/끄기. 같은 기간을 다시 실행하면 삭제 후 재기록되므로 중복이 없다(멱등).

## 빠른 시작

### 방법 A: clasp (권장)

```bash
npm i -g @google/clasp && clasp login   # 개인 Gmail로 승인
cp .clasp.json.example .clasp.json      # 스크립트 ID 기입 (커밋 금지 — gitignore됨)
clasp push
```

- 스크립트 ID: 시트에서 **확장 프로그램 > Apps Script**를 한 번 열어 프로젝트 생성 후, 프로젝트 설정(⚙️)에서 복사
- 최초 1회 <https://script.google.com/home/usersettings> 에서 Google Apps Script API 사용 설정
- `src/appsscript.json`이 시간대를 `Asia/Seoul`로 고정하므로 별도 시간대 설정 불필요

### 방법 B: 수동 붙여넣기

시트의 **확장 프로그램 > Apps Script**에서 `src/Code.gs` **전체**를 붙여넣고 저장(부분 교체 금지), 프로젝트 설정에서 시간대를 서울로 변경.

### 최초 설정

1. 시트 새로고침 → **📅 캘린더 정리 > 캘린더 목록 갱신** (첫 실행 시 본인 계정으로 권한 승인)
2. `설정` 탭에서 수집할 캘린더 체크 → **지난달 생성**으로 확인 → **월간 자동 실행 켜기**

## 개발

```bash
TZ=Asia/Seoul node --test test/pure.test.mjs
```

- 작업 규칙·아키텍처·설계 결정: [AGENTS.md](AGENTS.md) (AI 에이전트로 유지보수하는 저장소다)
- 수정 후 실제 시트 검증: [docs/verification.md](docs/verification.md)
