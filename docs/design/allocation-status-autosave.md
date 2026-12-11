# Design: 시수배당표 제출·확정 시 자동 저장

Status: Approved by user (2026-12-11)

## Objective and scope

시수배당표에서 '검증 후 제출', '관리자 확정', '입력 다시 열기'를 누르면 해당 교과군을 바로 저장한다.
교과군마다 저장 버튼을 다시 누르지 않아도 된다.

## Current system and constraints

- 세 버튼은 `modules/allocation/app/workbook.js`의 `mutate`로 화면 상태만 바꾼다(`C.changeStatus`).
  교과군은 저장 전 상태가 되고, `saveSheet(id)`를 따로 눌러야 서버에 반영된다.
- `saveSheet`는 학교 설정(`saveGlobal`)과 해당 교과군을 버전·충돌 보호와 함께 저장한다.

## Selected approach

- 세 동작이 성공하면 같은 교과군에 대해 `saveSheet(id)`를 바로 실행한다.
  이 교과군의 다른 저장 전 입력도 함께 저장된다. 제출은 검증을 통과한 현재 내용 기준이므로 같이 저장하는 것이 맞다.
- 저장 중에는 같은 버튼을 다시 누를 수 없다. 기존 `cloud.saving` 잠금을 그대로 쓴다.
- 저장에 실패하면(충돌·권한·네트워크) 기존 저장 오류 안내를 보인다. 바뀐 상태는 저장 전으로 남기고, 사용자는 기존 저장 버튼으로 다시 시도할 수 있다.
- 서버 API·권한·버전 보호·데이터 형식은 바꾸지 않는다. 교사 모드의 제출도 같은 방식이다.
  서버가 교사의 상태 저장을 거부하는 경우가 있으면 구현 전에 확인한다.
- `modules/allocation/app/workbook.css`는 바꾸지 않는다(UI 기준 해시).

## Testable acceptance conditions

- 관리자: 제출, 확정, 다시 열기를 할 때마다 저장 표시가 '저장됨'이고, 서버 교과군 상태가 바뀌어 있다.
- 교사: 제출 후 저장됨이 되고, 서버 상태가 submitted다.
- 저장 실패(가상 409 등)일 때 오류 안내가 나오고 상태는 저장 전으로 유지된다.
- 최소 검증: 해당 브라우저 시험 1회, `git diff --check`.
