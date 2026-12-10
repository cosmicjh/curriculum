# Design: 시수배당 학기 기준 시간표 제작

Status: Approved by user (2026-12-10)

## Objective and scope

통합시간표 운영 학기(예: 2026-2)와 관계없이 시수배당표 현재 학기(예: 2027-1)의 확정 배당으로 시간표를 만들 수 있게 한다.
대상은 관리자 **시간표** 탭(확정 배당 점검·솔버 모델 내보내기)과 **브라우저에서 계산** 페이지다.

## Current system and constraints

- `assets/app.js` `loadSolver`와 `assets/solver/app.js` `load`는 `courseWorkspace` GET `/workspace`로 시수배당 작업본을 읽는다.
  학기(`global.school.year-semester`)가 `adminBootstrap`의 운영 학기(`store.term`)와 다르면 오류를 내고 내보내기·계산을 막는다.
- 모델은 시수배당 작업본만으로 만든다(`exportSolverModel`). `model.source.term`, 내보내기 파일명, 계산 페이지의 설정 초안·IndexedDB 결과 키는 이미 시수배당 학기를 쓴다.
- 시수배당 → 통합시간표 전달(`storeCourseTransfer`)과 분반배정 대상 학기(`docs/design/section-assignment-term.md`)는 이미 운영 학기가 아닌 학기를 허용한다.
- 시수배당 학기는 운영 학기와 독립이며, 다르면 "통합시간표 2026-2" 같은 보조 표시를 둔다(`docs/design/allocation-term-switch.md`).

## Selected approach (사용자 결정 2026-12-10)

- 두 화면에서 학기 일치 검사를 없앤다. 시수배당표 현재 학기의 확정 배당으로 점검·내보내기·계산한다.
- **학기·차이 표시**: 점검 상태에 대상 학기를 보인다(예: "2027-1 · 점검 통과"). 운영 학기와 다를 때만 "통합시간표 2026-2" 보조 표시를 둔다.
  공통 UI 규칙(모노톤, 텍스트, 불필요한 안내 문구 없음)을 따른다.
- 서버 API, D1 스키마, 솔버 엔진(`timetable-cpsat.js`, 검사기, Python), 모델·result.json·엑셀 형식은 바꾸지 않는다. 읽기 전용 흐름을 유지한다.

## Rejected alternatives

- 검사만 제거(표시 없음): 어느 학기를 만드는지 알기 어렵다.
- 학기가 다를 때 확인 창: 다음 학기 작업이 일반적인 흐름이라 매번 묻는 것은 불필요하다.

## Compatibility and risks

- 데이터 쓰기·권한·학생 데이터 경로 변경 없음. 기존 운영 학기와 같은 경우의 동작은 그대로다.
- 시수배당 학기를 실수로 다른 학기로 둔 경우 그 학기로 만들어진다. 대상 학기와 차이 표시로 알 수 있게 한다.

## Testable acceptance conditions

- 시간표 탭: 시수배당 학기가 운영 학기와 달라도 점검이 통과하고 내보내기가 활성화된다. 파일명과 `model.source.term`은 시수배당 학기다. 차이 표시는 다를 때만 나온다.
- 계산 페이지: 시수배당 학기가 운영 학기와 달라도 점검 통과와 계산 시작이 가능하다. 상태에 대상 학기가 보인다.
- 검증(최소): `node tests/solver-browser.mjs`, `node tests/browser-solver.mjs` 각 1회, `git diff --check`. `tests/pages-browser.mjs`의 학기 차단 단계는 기대값을 새 동작으로 고치고 CI에서 확인한다.
