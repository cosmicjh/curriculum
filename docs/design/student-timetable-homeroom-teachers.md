# Design: 학생 시간표 원반 수업 담당 교사 표시

Status: Approved by user (2026-12-17)

## Objective and scope

- 학생 시간표에서 원반(자기 학급)에서 하는 수업, 즉 1학년 공통과목과 2학년 학교지정과목 칸에도 담당 교사를 표시한다.
- 모든 학년의 원반 수업에 같은 규칙을 적용한다(사용자 결정). 3학년에 원반 수업이 있으면 그 칸에도 표시한다.
- 학생 조회, 이미지 저장, 학급별 일괄 인쇄는 같은 `Core.studentTimetable` 결과와 `timetableHTML`을 쓰므로 함께 반영된다.

## Current system and constraints

- `src/core.js` `studentTimetable(rt, student)`
  - 선택분반 칸(`isElective`)에는 배치표(`store.allocation`)와 교사 시간표 연결로 `teachers`를 채운다.
  - 원반 수업 칸은 그 교시의 교사 시간표 연결(`rt.slots`) 중 분반이 없고 `classKeys`에 `학년-반`이 있는 첫 연결을 찾는다(`common`). 그 연결의 원본 과목명만 `subject`로 넣는다.
- 연결(binding)에는 교사 시간표 원본의 교사명(`teacher`)이 이미 있다. 압축 런타임(`packRuntime`/`unpackRuntime`)도 교사명을 보존한다.
- 화면 `assets/app.js` `timetableHTML`은 칸 종류와 관계없이 `c.teachers`가 있으면 `.teachers`로 표시한다. CSS `.tt .teachers`도 공통이다.

## Selected approach

- 원반 수업 칸에 `teachers`를 넣는다. 같은 교시에 분반이 없고, 해당 학급이 `classKeys`에 있고, 원본 과목명이 `common`과 같은(`norm` 비교) 연결의 교사명이다. 순서를 유지하고 중복을 제거한다.
  - 함께 가르치는 교사가 여럿이면 모두 표시한다.
  - 다른 학급이나 다른 과목으로 연결된 교사는 넣지 않는다.
- 기존 `subject` 선택(첫 연결의 원본 과목명)은 그대로 둔다. 창체 등 고정 교시, 빈 칸, `배정 확인` 칸에는 `teachers`를 넣지 않는다.
- 배치표 존재 여부와 관계없이 교사 시간표 원본으로 표시한다.
- API·저장·백업 형식, 런타임 캐시 형식, 화면 코드, CSS는 바꾸지 않는다.

## Rejected alternatives

- 배치표의 학년별 담임(`homerooms`)으로 표시: 담임은 과목 담당 교사가 아니다.
- 시수배당(확정 배당)의 반수업 교사로 표시: 실제 교시 정보가 없어 칸별 담당 교사를 정할 수 없다.

## Compatibility and risks

- 원본 Core.gs 골든 비교 시험의 가상 자료 3-1 화1 `국어` 칸에 교사가 붙는다. 사용자가 이를 의도한 차이로 승인했다(2026-12-17). 골든 JSON은 그대로 두고, 시험 안에서 해당 칸만 보정하고 이유를 주석으로 남긴다(기존 교실 보정과 같은 방식).
- 학생에게 원반 수업 교사명이 추가로 보인다. 선택분반 교사명은 이미 보이므로 공개 범위는 같은 성격이다.
- `scripts/compare-backups.mjs`의 학생 시간표 해시는 이 변경 이전 결과와 달라진다.

## Testable acceptance conditions

- 단위: 원반 수업 칸 `teachers`가 해당 학급·교시·과목의 교사 시간표 교사와 같다. 두 교사가 함께 가르치면 둘 다 표시하고, 다른 학급 연결 교사는 제외한다.
- 단위: 선택분반·창체·빈 칸 결과는 이전과 같다.
- 골든 시험은 위 보정 한 곳만 다르고 통과한다.
- `git diff --check` 통과. 전체 `test:all`은 PR CI에서 확인한다.
