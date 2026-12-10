# Design: 브라우저 시간표 계산 설정 정리와 규칙 켜고 끄기

Status: Approved by user (2026-12-10)

## Objective and scope

브라우저 시간표 계산(`solver.html`) 2단계 '설정'에 흩어진 설정과 규칙을 카테고리별 접이식 패널로 정리한다.
각 규칙은 드롭다운으로 켜고 끈다. 지금 엔진에 고정된 정책 규칙도 끌 수 있게 하되, 시간표 성립에 필요한 필수 규칙은 끌 수 없다.
규칙 목록은 한 곳(카탈로그)에서 정의해 이후 추가·수정·삭제가 쉽도록 한다.
1단계 점검, 3단계 시작점, 4단계 계산(프리셋·단계별 시간·워커 수)은 작업 순서 단계이므로 그대로 둔다.

## Current system and constraints

- 2단계 화면(`solver.html`, `assets/solver/app.js`): 부장, 강사·주당 출근 일수, 불편 가중치 4개, 하루 2회 허용 과목, 종속 과목, 블록 금지 칸이
  각각 fieldset으로 나열되고, '이전 설정 파일 불러오기'와 '적용되는 규칙 보기'(고정 규칙·미적용 옵션 표)가 따로 접혀 있다.
- 고정 정책 규칙은 브라우저 엔진 `modules/allocation/shared/timetable-cpsat.js` `buildCpModel`, 검사기 `timetable-checker.js`,
  Python 로컬 솔버 `timetable-solver/tt_solver/`(`engine.py`, `checker.py`, `validation.py`)에 직접 들어 있다.
- JS 빌더와 Python 엔진은 `modules/allocation/tests/fixtures/timetable-cpsat/` 기준 fixture(Python `tools/export_golden.py` 생성)로 모델 동일성을 검증한다.
- 모델의 `options`에 있는 `artBlock`, `noLunchBlock`, `spread`, `coverage`, `coverageSubjects`, `bujaFridayP1Forbidden`은 엔진이 쓰지 않는 이전 노트북 값이다.
- 설정 초안은 학기별 `sessionStorage`에 보관하고 `validateModel`로 복원한다.

## Selected approach (사용자 결정 2026-12-10)

### 범위: 정책 규칙도 켜고 끄기

- 옵션 형식: `options.rules = {<규칙 id>: boolean}`. 값이 없으면 켜짐(true)이다. 기존 모델·설정·초안·result는 그대로 같은 결과를 낸다.
  boolean이 아닌 값은 입력 오류다. 모르는 id는 무시해 이후 규칙 삭제 뒤에도 이전 초안·파일이 열린다. JS와 Python이 같은 규칙을 따른다.
- 끌 수 있는 정책 규칙(기본 모두 켜짐):

| id | 규칙 | 카테고리 | 끄면 |
| --- | --- | --- | --- |
| `leadFridayFirst` | 부장 금1 반수업 제외(진로 예외) | 교사 역할 | 부장도 금1 배치 가능 |
| `firstLastDays` | 일반교사 1·7교시 각 2~3일 | 교사 근무 규칙 | 일수 제한 없음 |
| `dailyMin` | 일반교사 매일 2시간 이상 | 교사 근무 규칙 | 하루 최소 없음 |
| `dailyMax` | 요일별 최대 월4·화5·수3·목5·금5 | 교사 근무 규칙 | 요일별 상한 없음 |
| `lunchBreak` | 점심 보장 | 교사 근무 규칙 | 점심 앞뒤 연속 허용 |
| `maxRun3` | 최대 3연강 | 교사 근무 규칙 | 4연강 이상 허용 |
| `subjectOncePerDay` | 같은 과목 하루 1회(하루 2회 허용 과목 예외) | 과목·블록 배치 | 하루 횟수 제한 없음 |
| `artSplit` | 미술 인접 2시간 + 다른 날 1시간(4→5 제외) | 과목·블록 배치 | 미술도 일반 과목 규칙을 따름 |
| `careerFridayFirst` | 3학년 진로 금1 | 과목·블록 배치 | 진로 시간 자유 배치 |
| `dependents` | 종속 과목 | 과목·블록 배치 | 목록은 보존하되 적용 안 함 |
| `blockTimeBan` | 블록 금지 칸 | 과목·블록 배치 | 목록은 보존하되 적용 안 함 |

- 강사 출근 일수는 강사별 '제한 없음'이, 불편 가중치는 '없음(0)'이 끄기 역할을 하므로 별도 스위치를 두지 않는다.
- 필수 규칙(끌 수 없음, 표시만): 교사 실제 시간 중복 금지, 학급 31칸 빈칸·중복 없음, 블록 하루 1회·같은 학년 블록 중복 금지, 같은 세부분반·과목 슬롯 중복 금지, 배당 시수 일치.
- 엔진·검사기·Python 모두 꺼진 규칙의 제약과 검사를 건너뛴다. 불편 점수 식은 바꾸지 않되, 규칙을 끈 경우에도 점수 범위(`scoreBounds`/`score_bounds`)와
  검사기 재계산이 엔진과 일치해야 한다(예: `firstLastDays`를 끄면 1·7교시 항이 음수가 될 수 있음). 0단계 완화는 지금처럼 `dailyMin`만 끈다.
- 기존 fixture(규칙 기본값)는 바이트 단위로 바뀌지 않아야 한다. 규칙을 여러 개 끈 가상 사례를 Python으로 새 기준 fixture로 만들어 JS와 동일성을 검증한다.
- Python 로컬 솔버는 모델 JSON 또는 덮어쓰기의 `options.rules`를 따른다. 로컬 웹 화면(`timetable-solver/web`)에 스위치를 추가하는 일은 범위 밖이다.

### 카탈로그(단일 정의)

- `modules/allocation/shared/`에 규칙 카탈로그 모듈을 둔다: 카테고리 순서, 규칙 id·이름·짧은 설명·기본값, 필수 규칙 목록.
  화면은 카탈로그로 패널과 드롭다운을 만들고 `validateModel`은 카탈로그 id로 `rules`를 정규화한다.
- Python은 같은 id 목록을 가진다. JS 카탈로그와 Python id 목록이 같은지 시험으로 확인한다.
- 이후 규칙 추가·수정·삭제는 카탈로그 + 엔진(JS·Python) + 검사기 + 시험을 함께 고치는 것으로 끝나야 한다.

### 화면: 카테고리별 접이식

- 2단계 '설정'을 다섯 패널로 바꾼다(`<details>`). 접힌 상태에서도 요약이 보인다.
  1. 필수 규칙 · "N개 항상 적용" — 목록만.
  2. 교사 역할 · "부장 n명 · 강사 n명" — 부장 지정(검색)과 `leadFridayFirst`, 강사 지정과 강사별 주당 출근 일수.
  3. 교사 근무 규칙 · "n개 중 n개 사용" — 일반교사 규칙 5개(강사 제외 안내 한 줄).
  4. 과목·블록 배치 · "n개 중 n개 사용" — 과목 하루 1회와 그 아래 하루 2회 허용 과목, 미술, 3학년 진로, 종속 과목 목록, 블록 금지 칸 목록.
  5. 불편 가중치 · 현재 강도 요약 — 기존 4개 드롭다운.
- 규칙마다 `사용 / 사용 안 함` 드롭다운. 목록 설정은 꺼도 편집 내용을 보존하고 적용만 하지 않는다.
- '적용되는 규칙 보기' 표와 미적용 옵션 표시는 패널로 대체해 없앤다. '이전 설정 파일 불러오기'는 패널 아래 접힌 항목으로 남긴다.
- 기존 동작 유지: 학기별 설정 초안 보관·복원(`rules` 포함), 계산·로딩 중 입력 잠금, 설정 파일 불러오기, 결과·엑셀 형식.
- 공통 UI 규칙: 모노톤, Pretendard, 텍스트 컨트롤, 불필요한 안내 문구 없음, 키보드·레이블 접근성, 1440px·390px에서 가로 스크롤 없음.

## Rejected alternatives

- 화면 정리만(엔진 변경 없음): 정책 규칙을 끌 수 없어 사용자 요구를 채우지 못한다.
- 카테고리 선택 드롭다운 하나로 한 카테고리만 표시: 여러 카테고리를 한눈에 보기 어렵다.
- 브라우저 엔진만 변경: Python 로컬 솔버·검사기와 결과가 달라져 동일성 보장이 깨진다.

## Compatibility and risks

- 고위험(시간표 솔버 동작). 병합 전 새 Codex 스레드에서 설계·코드·시험을 대조하는 독립 검토를 한다(시험 재실행 없이).
- 규칙 기본값은 모두 켜짐이므로 기존 결과·fixture·result.json·엑셀은 같아야 한다. 모델 내보내기 형식은 바꾸지 않는다.
- 규칙을 많이 끄면 시간표 품질이 떨어질 수 있다. 꺼진 규칙은 패널 요약으로 보인다.
- 서버 API, D1, 마이그레이션, 검증 계약(`docs/VALIDATION.md`)은 바꾸지 않는다.

## Testable acceptance conditions

- 규칙 기본값에서 기존 fixture 동일성·검사기·WASM 시험이 그대로 통과한다.
- 규칙을 끈 새 가상 사례에서 JS와 Python 모델이 같고, 검사기는 꺼진 규칙을 위반으로 보지 않으며 켜진 규칙은 계속 잡는다. 점수 재계산이 일치한다.
- 잘못된 `rules` 값은 거부하고 모르는 id는 무시한다. JS 카탈로그와 Python id 목록이 같다.
- 브라우저: 다섯 패널과 요약, 규칙 드롭다운으로 끄고 계산, 초안 복원, 계산 중 잠금, 390px 가로 스크롤 없음.
- 최소 검증: `node --test modules/allocation/tests/timetable-cpsat.test.mjs`(필요 시 `tests/solver-assets.test.mjs`), Python 단위 시험 1회,
  `node tests/browser-solver.mjs` 1회, `git diff --check`. 로컬 `test:all`과 반복 실행은 하지 않고 PR CI가 전체를 확인한다.
