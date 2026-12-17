# Design: 브라우저 시간표 계산 설정의 서버 저장

Status: Approved by user (2026-12-17)
선행 설계: `docs/design/timetable-solver-settings.md`, `docs/design/timetable-solver-rule-params.md`, `docs/design/timetable-solver-teacher-day-hours.md`

## Objective and scope

브라우저 시간표 계산(`solver.html`)의 설정을 시수배당 학기마다 서버에 저장하고, 페이지를 열 때 자동으로 적용한다. 설정 항목은 규칙 켜고 끄기, 수업 칸, 교사별 배치 가능 칸·요일 시간, 강사·부장, 가중치, 목록 설정, 단계 시간이다.
탭을 닫거나 다른 PC에서 열어도 설정이 유지되고, 관리자끼리 같은 설정을 쓴다.

## Current system and constraints

- 설정 초안은 탭의 `sessionStorage`(학기별 키)에만 보관하고 `validateModel`로 복원한다. 이전 설정 JSON 불러오기(`고교학점제_설정` v1)도 있다.
- 서버는 Cloudflare Worker + D1이다. 관리자 인증은 쿠키 방식이고, 계산 페이지는 Worker 도메인에서만 열린다.
- 기존 표는 쓸 수 없다. `tool_transfers.kind`는 CHECK로 `hours`, `students`만 허용한다. `terms.settings`는 운영 학기 설정과 버전 관리가 얽힌다.
- 계산 기준 학기는 시수배당 학기(`model.source.term`)이며, 운영 학기와 다를 수 있다. 이 학기가 `terms` 표에 없을 수도 있다.

## Selected approach (사용자 결정 2026-12-17)

### 저장소(D1)

- 새 마이그레이션 `migrations/0018_solver_settings.sql`을 추가한다.
  `solver_settings(term_id TEXT PRIMARY KEY, content TEXT NOT NULL CHECK(json_valid(content)), revision INTEGER NOT NULL, saved_at TEXT NOT NULL)`
  - `terms` 외래 키는 두지 않는다. 시수배당 학기가 `terms`에 없을 수 있기 때문이다. 학기 형식은 `validTerm`으로 검사한다.
- 플랫폼 백업·복원 형식은 바꾸지 않는다. 이 표는 백업에 넣지 않는다.

### API(관리자 전용)

- 기존 Worker API 패턴(읽기·쓰기 동작 목록, 관리자 인증, 오류 형식)을 따른다.
  - 읽기 `solverSettings {term}` → `{term, revision, savedAt, settings}` 또는 `null`
  - 쓰기 `saveSolverSettings {term, settings, expectedRevision}`
    - 새로 저장하면 `expectedRevision: 0`, 성공하면 `revision + 1`이다.
    - 서버의 리비전과 다르면 409 `SETTINGS_CHANGED`로 거부한다.
- 교사·학생·비인증 요청은 거부한다.
- 서버 검증
  - `settings`는 객체다. `options`는 객체이고, `limits`는 0~86400 숫자 3개다. 크기는 직렬화 기준 256KB 이하다. 그 밖의 최상위 키는 받지 않는다.
  - 워커 수처럼 기기마다 다른 값은 저장하지 않는다.
  - 세부 규칙 검증은 브라우저 `validateModel`이 모델 기준으로 한다.

### 화면

- 2단계 설정 위쪽에 텍스트 버튼 두 개('서버에 저장', '서버 설정 불러오기')와 상태 한 줄을 둔다.
  상태 예: "서버 저장 12-17 10:20", "저장 안 된 변경 있음", "서버에 저장된 설정 없음".
- 열 때 적용 순서
  1. 이 탭에 서버와 다른 초안이 있으면 그 초안
  2. 서버 설정
  3. 모델 기본값
  - 서버 설정이 현재 배당과 맞지 않으면(`validateModel` 오류) 적용하지 않는다. 기본값을 보이고 이유를 상태로 알린다.
- 저장 안 된 변경 여부는 현재 설정과 마지막으로 불러오거나 저장한 서버 설정을 비교해 정한다. 워커 수는 비교하지 않는다.
- 저장 충돌(409)이 나면 확인 창을 띄운다. '덮어쓰기'를 고르면 최신 리비전으로 다시 저장하고, '서버 설정 불러오기'를 고르면 서버 설정으로 바꾼다.
- 계산·로딩 중에는 두 버튼을 잠근다. 공통 UI 규칙을 따르고, 390px에서 가로 스크롤이 없어야 한다.

## Rejected alternatives

- 변경할 때마다 자동 저장: 시험 삼아 바꾼 값이 공유 설정에 바로 반영된다. 사용자가 버튼 저장을 골랐다.
- `tool_transfers`·`terms.settings` 재사용: CHECK 제약과 버전 관리 충돌 때문에 쓰지 않는다.
- 백업 포함: 백업 형식이 바뀐다. 필요하면 후속으로 다룬다.

## Compatibility, privacy and risks

- 고위험 변경이다(DB 마이그레이션, 인증·권한). 병합 전에 새 Codex 스레드에서 읽기 전용 독립 검토를 한다.
- 배포 순서: 운영 D1 마이그레이션 적용 → Worker 배포 → 병합. 운영 DB 마이그레이션은 사용자 승인 후 실행한다.
- 설정에는 교사 이름이 들어간다(학교 업무 자료, 학생 정보 없음). 관리자만 읽고 쓴다.
- 기존 탭 초안과 설정 파일 불러오기는 그대로 둔다.
- 솔버 엔진, 검사기, Python, fixture는 바꾸지 않는다.

## Testable acceptance conditions

- API 시험
  - 관리자 저장 → 읽기 → 리비전 증가
  - 409 충돌
  - 교사·학생·비인증 거부
  - 잘못된 학기, 크기 초과, 형식 오류 거부
  - `terms`에 없는 학기 저장
- 브라우저 1회
  - 저장 → 새로고침 → 자동 적용
  - 저장 안 된 변경 표시와 불러오기
  - 충돌 확인 창
  - 390px
- 최소 검증(각 1회): 새·바뀐 단위·API 시험 `node --test`, `node tests/browser-solver.mjs`, `git diff --check`
