# 교육과정 편성·운영 지원 도구

스터디룸은 개인 시간표와 같은 Worker·D1의 학생 명부를 사용합니다. 기존 좌석 QR로 출석하고, 교사와 관리자는 로그인 후 **스터디룸**에서 조회합니다. [운영·검증 안내](docs/STUDYROOM_INTEGRATION.md)

접속 주소: [cosmicjh.github.io/curriculum](https://cosmicjh.github.io/curriculum/) · [관리자](https://cosmicjh.github.io/curriculum/admin.html)

새 주소로 북마크를 갱신해 주세요. 기존 스터디룸 좌석 QR은 Apps Script를 거쳐 기존 Cloudflare 출석 화면에 연결됩니다.

두 도구의 소스와 빌드를 `cosmicjh/curriculum` 저장소에서 관리합니다. 교사 로그인 후 **개인 시간표 · 결보강 · 이동수업 배치표 · 교과 명렬표 · 학급 인쇄** 탭을 전환하며, 결보강에 다시 로그인할 필요가 없습니다. **관리자에서 한 번 등록·수정한 교사·시간표·선택분반·수업 연결·요일별 교시를 두 기능이 함께 사용합니다.** 저장은 기존 `school-timetable-db` 하나로 통합하고, 결보강 계획서와 예약도 이 DB에 보존합니다. [통합 구조와 배포 안내](docs/teacher-tools.md) · [이동수업 배치표 사용 안내](docs/room-allocations.md)

결보강은 별도 문서나 로그인 화면을 열지 않고 시간표 페이지의 기능으로 직접 표시합니다. 글꼴·인쇄 영역·세션을 공유하고, 재로그인이 필요하면 시간표의 공통 로그인 화면에서 처리합니다.

첫 화면에서 **학생·교사·관리자**를 선택합니다. 학생은 비밀번호 없이 로그인하며, 교사와 관리자는 비밀번호를 입력합니다. 관리자 → 설정 → 학기·운영 설정에서 교사·관리자 비밀번호를 변경할 수 있습니다. 로그인하면 사이드바 맨 위에서 학생 시간표를 열 수 있고, 로그아웃하면 사용자 선택 화면으로 돌아갑니다.

관리자의 첫 메뉴인 **분반배정**에서 신청 엑셀을 열고 브라우저에서 배정을 계산합니다. 검증된 완전배정은 시수배당 가져오기 또는 현재 학기의 학생 배정 미리보기로 넘길 수 있습니다. 학생 배정을 저장하기 전에 기존 재학생 명부와 대조합니다. 실제 요일·교시·담당 교사·교실은 기존 시간표와 이동수업 배치표에서 관리합니다.

관리자 → 설정 → 학기·운영 설정의 **새 학기 만들기**에서 학년도를 입력해 학기를 생성합니다. 생성한 학기를 선택하고 **학기 전환**을 누르면 학교 전체의 운영 학기가 바뀝니다. 새 학기는 현재 학교의 시정·창체 설정으로 시작하며 학생·분반 자료는 해당 학기에 등록합니다. 시수배당표의 학기는 별도로 전환합니다.

도구 간 전달 자료는 운영 D1에 학기별 최신본으로 보관합니다. 분반배정의 **시수배당으로 보내기**는 과목·학년·분반·시간블록·시수와 2+1 결합 관계를 보내며 학생 명단은 제외합니다. 시수배당표에서 **서버 분반배정**으로 같은 학기의 자료를 다시 불러올 수 있습니다. **학생 배정 미리보기**로 전달한 명단은 관리자 학생 메뉴의 **서버 분반배정**에서 다시 확인하고 등록합니다. 시수배당의 확정 분반은 **교육과정 편성·운영 지원 도구로 전달**한 뒤 선택분반에서 미리보기로 반영하거나, 분반배정의 **시수배당 분반 수 불러오기**로 계산 설정에 반영합니다.

전달 자료를 적용할 때는 서버의 자료 식별자를 사용합니다. 새 전달로 대체된 미리보기는 다시 불러와야 합니다. 등록된 학생·분반·시수배당 자료는 각 도구의 기존 백업에 포함되며, 적용 전 전달 자료까지 복구하려면 D1 전체 백업을 사용합니다.

운영 브랜치는 **main**입니다. 전용 Worker·D1을 그대로 사용하며, 화면은 GitHub Pages에서 직접 표시하고 API·데이터는 기존 Cloudflare를 유지합니다. [main 전환·임시 자원 정리 기록](docs/MAIN_RELEASE_2026-11-02.md)을 확인하세요.

`cosmicjh/curriculum`의 Pretendard·엑셀 등록·PNG·인쇄 기능을 유지하고, Apps Script 브리지를 Workers API와 D1으로 교체했습니다. 글꼴은 공통 파일로 재사용하고 관리자·교사 메뉴는 공통 화면 틀을 사용합니다. GitHub Pages 화면은 허용된 출처의 API를 호출하며 주소창은 github.io에 유지됩니다. GitHub는 소스 관리와 화면 자동 게시에 계속 사용합니다.

이 저장소는 개인시간표·결보강·스터디룸·분반배정·시수배당과 솔버의 원본을 함께 관리합니다. 교사는 시수배당을 입력·제출하고, 관리자는 구조를 편집하고 확정·재개합니다. 시수배당도 공통 DB의 `ca_` 테이블을 사용합니다. [승인 설계](docs/design/platform-consolidation.md) · [시수배당 이관과 원복](docs/COURSE_ALLOCATION_MIGRATION.md)

GitHub Pages에서는 관리자·교사 세션을 탭 메모리와 sessionStorage에 두므로 같은 탭에서 새로고침해도 로그인이 유지됩니다. 관리자는 마지막 메뉴로 돌아옵니다. 독립적으로 연 새 탭에서는 다시 로그인하며, 교사가 ‘로그인 유지’를 선택하면 기존처럼 localStorage로 새 탭에서도 로그인할 수 있습니다. 브라우저의 탭 복제나 opener가 있는 같은 출처 새 창에는 sessionStorage가 복사되어 로그인이 이어질 수 있습니다. 같은 탭에서 `cosmicjh.github.io`의 다른 저장소 페이지에 있는 스크립트도 유효한 탭 토큰을 읽을 수 있습니다. Workers 직접 접속은 HttpOnly 쿠키를 사용합니다. [주소와 인증 안내](docs/GITHUB_PAGES_2026-11-02.md)

## 로컬 실행

Node.js 22 이상(검증: 24), pnpm 11.25.0.

```sh
pnpm install --frozen-lockfile
pnpm setup:local
pnpm db:migrate:local
pnpm dev
```

`http://127.0.0.1:8787`에 접속합니다. 첫 화면에서 역할을 선택합니다. 기존 `/student.html`, `/teacher.html`, `/admin.html` 주소는 해당 역할을 미리 선택합니다. 새 DB의 교사·관리자 초기 비밀번호는 각각 `1234`입니다. 관리자 → 설정에서 변경합니다. `setup:local` 재실행·재배포는 기존 비밀번호를 덮어쓰지 않습니다.

로컬 명령은 자동 생성되는 Git 제외 파일 `wrangler.local.json`과 로컬 D1 에뮬레이터를 사용합니다. `local-timetable-emulator`는 로컬 저장소 식별자이며 Cloudflare DB ID가 아닙니다. 운영용 `wrangler.jsonc`에는 실제 배포한 계정과 개인시간표 전용 D1 ID를 설정했습니다.

새 개발용 시수배당을 열려면 빈 로컬 DB에서 `node scripts/wrangler.mjs d1 execute DB --local --file tests/course-empty-fixture.sql`로 가상 교과군을 한 번 넣습니다. 이전 DB 두 개를 사용하는 리허설은 `node tests/course-migration.mjs`로 별도 실행합니다. 운영 자료는 원본 DB에서 대조 후 이관합니다. [절차](docs/COURSE_ALLOCATION_MIGRATION.md)

실제 자료는 관리자 → 설정 → 학기·운영 설정 → 백업 불러오기에서 기존 JSON을 복원하거나, 자료 등록에서 기존 엑셀 5개를 미리보기 후 등록합니다. 학교의 전체교사시간표 행·열을 변경할 필요가 없습니다. 운영 자료·비밀값은 `private/` 등 Git 제외 위치에 보관합니다.

## 검증

```sh
pnpm test             # 계산 규칙 + 실제 임시 D1 통합 테스트
pnpm test:browser     # Edge(Windows) / Chromium, 모바일·PNG·인쇄·엑셀·입력 보호
pnpm test:section-assignment # 역할 선택, 학생 로그인, 분반배정 및 결과 연동
pnpm test:pages-browser # 격리된 두 출처에서 쿠키 없는 로그인·저장 검증
pnpm test:worker      # Wrangler D1 마이그레이션·dry-run·실제 dev 라우팅
pnpm test:course-migration # 가상 시수배당 DB 이관과 원복
pnpm test:all
pnpm benchmark        # 학생 900명·분반 288개·배정 7,200개·교사 120명
pnpm benchmark:browser # FHD·통신 속도 제한·화면 표시/메뉴/저장 측정
```

[성능 측정과 개선 결과](docs/PERFORMANCE.md)를 확인하세요. 벤치마크는 가상 자료와 격리된 로컬 D1을 사용하며 운영 자료를 쓰지 않습니다. CI에서는 기능 검증만 실행하고 시간 측정은 수동으로 실행합니다.

Linux/macOS에서 브라우저가 없으면 `pnpm exec playwright install --with-deps chromium`을 먼저 실행합니다. 테스트는 가상 자료와 각각 새 로컬 D1을 사용합니다. 원격 DB를 초기화하지 않습니다. 결과·화면·PNG는 Git 제외 `test-results/`에 생성됩니다.

## 배포 설정

| 항목 | 값 |
| --- | --- |
| GitHub 저장소 | `cosmicjh/curriculum` |
| Workers 프로젝트 / Wrangler name | `school-timetable` |
| 저장소 루트 | `/` |
| Worker 진입점 | `src/worker.js` |
| Pages build | `pnpm build:pages` → `.cache/pages-site` |
| Worker build | `pnpm build` |
| deploy | `pnpm run deploy` |
| Static Assets | `assets.directory: ./dist`, `binding: ASSETS` |
| API | `https://school-timetable.cosmicjh.workers.dev/api/*` |
| 허용된 화면 출처 | `https://cosmicjh.github.io` |
| D1 | `DB`, 새 `school-timetable-db`, `migrations/` |
| 시수배당 저장 | 같은 `DB`, `ca_` 업무 테이블, `0012_course_allocation.sql` · `0013_course_allocation_import.sql` · `0014_course_allocation_progress.sql` · `0015_course_allocation_source_freeze.sql` · `0016_course_allocation_thaw_guard.sql` |
| 결보강 저장 | 같은 `DB`, `swap_plans`·`swap_reservations`, `migrations/0002_shared_class_swap.sql` |

새 Worker와 Pages를 게시하기 전에 D1 마이그레이션을 적용합니다. `0009_student_login.sql`은 학생 로그인을, `0010_tool_transfers.sql`은 학기별 도구 전달 자료를 추가합니다. 기존 교사·관리자 비밀번호와 세션을 보존합니다. 다른 계정의 최초 구성과 재배포·이관·복구 순서는 [배포 안내](docs/DEPLOYMENT.md)를 따릅니다. 화면은 GitHub Pages로 게시하며 Cloudflare Pages 프로젝트는 사용하지 않습니다.

## 구현과 결과

- [자료 등록 연결 오류 수정](docs/IMPORT_FIX_2026-11-02.md)
- [GitHub 주소에서 직접 접속](docs/GITHUB_PAGES_2026-11-02.md)
- [main 전환과 임시 자원 정리](docs/MAIN_RELEASE_2026-11-02.md)
- [기존 API·기능 대응과 저장 구조](docs/ARCHITECTURE.md)
- [배포·GitHub 연동·무료 한도·복구](docs/DEPLOYMENT.md)
- [기존 백업 / 엑셀 이관과 결과 비교](docs/MIGRATION.md)
- [실제로 수행한 검증과 남은 원격 작업](docs/VALIDATION.md)

핵심 파일은 `src/worker.js`(API·권한·조회), `src/storage.js`(조건 조회·트랜잭션·버전별 캐시), `src/domain.js`(수정 보호·검증), `src/core.js`(첨부 Core.gs의 계산), `src/auth.js`(쿠키·인증), `migrations/0001_timetable.sql`, `assets/transport.js`, `assets/app.js`, `assets/font.css`, `wrangler.jsonc`입니다.
