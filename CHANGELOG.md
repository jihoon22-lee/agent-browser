# 변경 기록

## [Unreleased]

## [0.14.0] - 2026-12-27

대형 DOM 성능 돌파, 실웹 정확도 강화(가림 보정·리치 에디터·한글 IME·가상 스크롤 표·AXTree/SoM), A2UI 외부 라이브러리 및 Zod 완전 제거(번들 514 KB 절감·Dependabot 알림 0건), 장기 상주 안정성(3세대 로그 로테이션·패닉 로그·WSL vsock 백오프·버전 어긋남 배너), 플레이북 제어흐름·자가복구 1클릭 패치/롤백·녹화기 2.0·Microsoft Edge 공식 지원·범용 MCP 클라이언트 스니펫을 담은 품질·마감 릴리스입니다. 확장 권한과 기본 설치 경로는 그대로입니다.

- **대형 DOM 스냅샷 성능 및 토큰 효율 (P1)**:
  - `readPage()`의 강제 전체 레이아웃(`body.innerText`) 의존을 대형 문서·스코프 스냅샷에서 가시 텍스트 스트리밍 TreeWalker(`readTextNonReflow`)로 전환하고, 협력적 비동기 DOM 탐색(`walkDeepAsync`)과 단일 패스 포인터 매처(`createPointerMatcher`), 전체 스냅샷 응답 예산 활용을 적용했습니다. Windows Chrome 159 50표본×3세트 실측에서 `snapshot-5000` 중앙 p95 **44.0ms**(v0.12.2 65.5ms 대비 -32.8%), `tabs` 중앙 p95 **3.3ms**(신뢰 입력 2.8ms)를 달성했습니다.
  - `browser_snapshot`에 `scope: "auto" | "viewport" | "dialog" | "landmark" | "full"` 스코프(열린 모달 우선, 1,200+ 컨트롤 대형 페이지 뷰포트+버퍼 우선, 반복 `<nav>`/`<footer>` 요약 접기)와 동일 문서·동일 작업 연속 호출 자동 증분(`autoDelta`)을 추가했습니다.
- **실웹 정확도·복합 위젯·AXTree/SoM (P2)**:
  - `position: fixed/sticky` 상·하단 바 가림 시 가림 높이를 계산해 자동 스크롤 보정 후 재검사하며, 모달·배너 가림 오류에 최우선 닫기 후보(`details.suggestedDismiss` 및 인라인 후보 안내)를 구조화해 제공합니다(자동 동의·결제 클릭 금지 유지).
  - ProseMirror/TipTap/Lexical/Slate/Quill/CKEditor/Monaco 리치 텍스트 에디터 교체·정규화, 한글·CJK IME 조합 이벤트 안전 입력, 비동기 ARIA `combobox` 옵션 대기(최대 1,500ms, 출현 즉시 조기 종료), 날짜/시간 `formatHint`, 가상 스크롤 표 수집(`browser_extract { kind: "table", virtualScroll: true, maxScrolls }`), 안정화 대기(`browser_wait { settle: true, settleQuietMs }`) 및 실패 시 `details.observedDelta`, 읽기 전용 도구의 유일 구조 지문 1회 재바인딩을 추가했습니다.
  - 신뢰 입력 활성 시 CDP `Accessibility.getFullAXTree`로 DOM 휴리스틱이 놓친 상호작용 컨트롤을 보충하며, 고급 기능+이미지 지원 모델 검증 시 선택적 Set-of-Mark(`browser_screenshot { som: true }`, `browser_pointer { captureId, mark }`) 오버레이를 제공합니다.
- **자체 순수 React/TS A2UI 런타임 전환 & Zod 보안 알림 해소 (P3)**:
  - `@a2ui/react`, `@a2ui/web_core`, `zod` 의존성을 완전히 제거하고 자체 경량 A2UI 런타임(`surface-runtime.ts`, `basic-components.tsx`)으로 전환했으며 보조 사이드패널 뷰를 코드 분할했습니다.
  - `extension/dist` 총 크기가 **1,760 KB → 1,258 KB (-502 KB)**로 줄고, `chunks/a2ui-*.js`(**539 KB → 0 KB**)와 제3자 패키지(**214 → 191건**)가 감축되어 기존 GitHub Dependabot Zod 알림 2건이 완전히 해소되었습니다.
- **장기 상주 안정성·WSL 내성·버전 동기화 (P4)**:
  - Bridge 로그를 3세대 회전(`serve.log` → `.1` → `.2`, 각 5 MB · 최대 15 MB, Windows 파일 잠금 안전 폴백)으로 교체하고 민감 정보를 마스킹하는 `panic.log`(1 MB 상한) 훅과 `doctor --json`·`diagnose.ps1` 점검 항목을 추가했습니다.
  - WSL 읽기 전용 프로브와 최초 MCP 연결에 지수 백오프 재시도(200→600→1,200ms)·`WSL_VSOCK_TRANSIENT` 진단 카운터·`(path, mtime, size)` CLI 버전 캐시를 추가했습니다(쓰기 명령·프로세스 시작 재시도 금지 유지).
  - `auth.hello` `browserName`(`chrome|edge|chromium`) 및 `auth.prove` `bridgeVersion`을 교환해 Bridge↔확장 버전 어긋남 시 기본 제어를 유지하면서 상단 새로고침 안내 배너를 표시합니다.
  - Windows Bridge 메모리·핸들·CPU 추세 계측 스크립트(`scripts/measure-endurance.ps1`)와 대형 DOM/지속 반복 내구성 E2E(`soak-endurance.spec.ts`)를 추가했습니다.
- **자동화 마감·녹화기 2.0·Microsoft Edge·범용 MCP 스니펫 (P5)**:
  - 플레이북에 `optional` 단계, `saveAs`(`{{steps.<key>}}` 변수 저장), `repeatNext`(최대 30페이지 페이지네이션)를 추가했습니다.
  - AI 자가복구 성공 시 대체 단계 Diff를 제안해 1클릭 패치 적용(`playbook.applyPatch`, 직전 3개 리비전 JSON 백업)과 1클릭 롤백(`playbook.rollback`)을 지원합니다.
  - 녹화기 2.0이 열린 Shadow DOM·동일 출처 `iframe`·hover 메뉴 트리거를 기록하고, URL 전환 시 자동 `waitFor` 제안·단계별 `optional` 토글·저장 전 1클릭 드라이런을 제공합니다.
  - Microsoft Edge(`edge://extensions`, 설치기 Edge 폴백, Windows Edge 159 E2E 통과)를 공식 확인했고, 확장 설정에 6개 MCP 클라이언트(Claude Code · Claude Desktop · Codex CLI · Gemini CLI · Cursor · Windsurf)용 실제 Bridge 경로 설정 스니펫 복사 UI와 연결된 MCP 클라이언트 표시·`notifications/progress` 진행률 보고를 추가했습니다.

## [0.13.0] - 2026-12-26

하네스 버전 지원을 특정 스냅샷 고정에서 **런타임 프로토콜 계약 프로브 기반 연속 지원**으로 전환하고, 현재 하네스·버전별 사용 가능한 기능과 버전 변경 이력을 제품 UI·진단·문서에서 한눈에 확인할 수 있도록 통합했습니다. 이번 릴리스부터 **OpenCode v1 지원은 종료**됩니다. 확장 권한과 기본 설치 경로는 그대로입니다.

- **Breaking — OpenCode v1 지원 종료**:
  - OpenCode v1(`1.18~1.19`) 어댑터·런타임 분기·문서를 제거하고, OpenCode `1.x` 실행 파일이나 외부 서버 감지 시 v2.2 이상으로 업그레이드하도록 명확히 차단합니다.
  - 기존 `runtime.json`의 v1 기록 역직렬화와 설치 관리자의 기존 `mcp.browser` → `mcp.servers.browser` 설정 자동 이전 경로는 기존 사용자 업데이트 보호를 위해 유지합니다.
- **공식 기준선 및 런타임 계약 프로브 기반 연속 버전 지원**:
  - 공식 지원 기준선을 **OpenCode v2.2+**, **Pi 1.8+**, **OMP 19.8+**로 정의하고, 대표 릴리스 16개 바이너리(OpenCode `2.2.7`·`2.3.0`·`2.3.1`·`2.3.2`·`2.4.0`·`2.4.6`·`2.5.1`·`2.6.7`, Pi `1.8.0`~`1.12.0`, OMP `19.8.0`·`19.8.11`·`19.8.14`)를 LLM 호출 없이 격리 실측했습니다.
  - 필수 계약(OpenAPI · Pi RPC · OMP ACP)을 런타임에 프로브해 4상태 판정 — **검증됨(`verified`)**, **호환 · 미검증(`compatible`)**, **지원 종료 구버전(`legacy`)**, **미지원(`incompatible`)** — 으로 분류합니다. 기준선 이후 신규 마이너·메이저 버전도 필수 계약을 충족하면 즉시 호환 동작합니다.
  - Bridge가 OpenCode v2 선택 기능(`automation`, `fsWrite`, `contextUsage`, `codeMode`, `mcpElicitation` 포함)과 Pi(`registerMcpServer`·RPC)·OMP(ACP `initialize`/`loadSession`/`configOptions`)를 단일 통합 프로브해 `runtime.ensure`, `runtime.status`, `doctor.run` (`doctor --json`)에 동일한 `compatibility` 리포트를 반환합니다.
- **사이드 패널·확장 설정·진단 호환성 가시화**:
  - 사이드 패널 기본 작업 화면은 지원 기능만 깔끔하게 유지하면서, 상단 연결 상태 옆에 4상태 호환성 배지(`검증됨`/`호환`/`구버전`/`미지원`)를 추가했습니다. 배지를 누르면 19개 전체 기능의 지원 상태·미지원 사유·버전 변경 이력과 접기식 API/RPC/ACP 세부 계약 드로어가 열립니다.
  - 확장 설정(프로필별 확인 결과 및 하네스 간 비교표)과 연결 진단(`DoctorChecks`의 `버전 호환성` 항목)에서도 동일한 기능표·사유·세부 계약을 확인할 수 있습니다.
- **단일 원천(SSOT)·자동 생성 문서·로컬 프로브 CLI·주간 업스트림 CI 추적**:
  - `protocol/compatibility.json`을 Bridge(Rust)·Extension(TypeScript)·문서 생성기가 공유하는 단일 원천으로 구축했습니다.
  - `scripts/generate-compatibility-doc.mjs`가 자동 생성하는 [하네스 호환성 매트릭스](docs/compatibility.md)를 Windows 배포 ZIP에 포함하고, `scripts/ci-checks.mjs`에서 문서 드리프트를 자동 검사합니다.
  - 로컬 격리 실측 CLI(`scripts/compat-probe.mjs`)와 주 1회 Linux/Windows 양쪽 최신 릴리스 자동 프로브 워크플로(`.github/workflows/upstream-compat.yml`)를 추가했습니다.

## [0.12.2] - 2026-12-25

자동화가 같은 동작을 반복하거나 잘못된 대상을 선택하는 문제를 고치고, 대형 페이지·배치·카드 갱신에서 반복하던 처리를 줄였습니다. 확장 권한과 기본 설치 경로는 그대로입니다.

- **배치를 중단하면** 실행 중인 브라우저 작업의 중지도 요청합니다. 결과를 확인하지 못한 행은 재시작 후에도 자동으로 실행하지 않습니다. 실제 처리 여부를 확인한 뒤 건너뛰거나 대기열로 돌릴 수 있습니다. 실패 행 재시도에서 확인 대기 행은 제외합니다. 마지막 클릭 도중 대화상자가 열려 입력이 중단되면 성공으로 기록하지 않습니다.
- **인계 승인**은 현재 단계에만 적용합니다. 재개 시 브라우저·탭·플레이북 버전과 승인한 문서를 대조합니다. 같은 이름의 버튼은 녹화한 역할과 행 문맥으로 구분합니다. 이름이 같은 다른 행의 입력을 합치지 않으며, 녹화 한도를 넘으면 알립니다.
- **같은 시각의 예약**은 한 건씩 실행합니다. 실행 도중 Bridge가 종료되면 예약을 정지하고 인박스에 남깁니다. OpenCode v2 예약의 메시지 ID와 작업 위치를 수정했습니다. 지시 전달, 작업 완료, 후속 실행 실패를 구분하고 중복된 감시 보고를 다시 실행하지 않습니다.
- **파일을 가져올 때** 열 이름 충돌로 셀이 사라지거나 긴 입력이 잘리는 문제를 수정했습니다. 파일 경로와 시트를 바꾸면 미리보기를 다시 읽어야 합니다. 배치 캔버스는 한 번에 50행을 표시합니다. 실행 중에는 원본과 별도로 진행 내용을 저장합니다. 감사 기록 저장이 실패하면 실제 작업 결과와 함께 경고합니다.
- **대화에 카드가 있을 때** 렌더러를 불러오고, 긴 대화에서 바뀐 카드만 다시 분석합니다. 요청을 보낼 때 작업 탭의 승인된 사이트 메모를 확인합니다. 새로고침이나 오류 수집을 확인하지 못한 QA 결과에는 통과 표시를 하지 않습니다.
- **업데이트하기 전에** 실행 중인 배치를 정지하고 결과를 확인한 다음 Bridge와 확장을 함께 업데이트하세요. 이전 버전에서 만든 인계 중 대상과 버전을 확인할 수 없는 항목은 실행 없이 종료하고 실제 결과를 확인하세요. ZIP은 기존 Windows 압축 해제 도구와 호환되는 DEFLATE 형식을 유지합니다.

## [0.12.1] - 2026-12-24

v0.12.0 출시 직후 상세 코드 리뷰로 확인한 19건의 결함(녹화 전달, 작업 점유 해제·단일 탭 배치, 예약 직렬화·시간대·격리 프롬프트 실행, 런타임 인계 감지, 감사 마스킹·썸네일, 파일 경계, MV3 감시·QA·v2 사이트 메모 정리)을 수정한 패치 릴리스입니다. 설정 형식과 확장 권한은 v0.12.0과 동일하며, 업데이트 후 `chrome://extensions`에서 확장을 새로고침합니다.

- **시연 녹화 · 하이브리드 재실행 수정**:
  - 콘텐츠 스크립트에서 전송하는 `recorder-event`가 백그라운드 확장 페이지 게이트에 막히지 않도록 라우팅 순서를 수정하고(확장 ID·탭 검증 유지), 녹화 상태 저장을 직렬화했으며 탭 종료 시 녹화 상태를 정리합니다.
  - 녹화 시 편집 가능 요소 값이 `accessibleName`으로 새지 않도록 차단하고, Shadow DOM(`composedPath`)·`blur`·`Enter` 전 입력 플러시·`-webkit-text-security`/다중 `autocomplete` 토큰 민감 감지를 보강했습니다. 검토 모달에서 단계 삭제 시 미사용 변수를 함께 정리하고 편집한 이름 기준으로 ID와 Markdown을 재생성합니다.
  - `run_playbook_hybrid`가 생성한 작업(`op_id`)을 완료·자가복구·인계·오류 모든 경로에서 RAII 가드로 해제하도록 고쳐 연속 실행 시 `BROWSER_BUSY` 교착을 제거하고, 백그라운드 예약 탭을 종료 시 정리합니다.
  - 민감 변수 자리표시자 우회(`{{x}}secret`)와 `SKILL.md` 가져오기 시 `allowUnattendedWrite: true` 강제 주입을 차단하고, 결제 단계는 1회 명시 승인(`allowWriteOnce`) 외에는 무인 허용으로 건너뛸 수 없도록 고정했습니다.
  - `browser.hitlCheck`로 무인·배치 실행 전후 실제 페이지의 로그인 만료·2FA·CAPTCHA를 감지(숨김/스크립트 텍스트 제외·열린 Shadow DOM 포함)하고, 쓰기·전환·인계·실패 시 경량 썸네일 캡처와 민감 값 전역 마스킹(`redact_params_with_secrets`·`scrub_secrets`)을 적용했습니다.
- **예약 실행 · 페이지 감시 · 사이트 메모리 수정**:
  - `ScheduleTrigger`의 camelCase 직렬화(`atMs`/`tzOffsetMinutes`)를 맞춰 1회 예약(`at`)과 한국 시각 등 로컬 시간대 cron 예약이 정상 저장·발화되도록 수정하고, 윤년(2/29) 탐색·불가능한 날짜(`31 2`) 거부·스텝 오버플로 가드를 추가했습니다.
  - Bridge 스케줄러가 OpenCode v2·v1·Pi RPC·OMP ACP에서 예약/감시용 실제 격리 프롬프트를 직접 실행하도록 구현(준비된 프로필·하네스가 없으면 정직한 오류 보고)하고, 삭제된 예약 부활 방지·동시 실행(세마포어 2)·예약 프로필 선택 UI를 추가했습니다.
  - `chrome.alarms` 기반 페이지 감시에서 `chrome.storage.local` 캐시 폴백·Bridge 연결 대기·`tabs.onUpdated` 선등록·비분리 DOM `innerText` 측정·기준선 직렬화 저장·중복 알람 주기 보존·알림 클릭 핸들러 중복 등록 방지(`permissions.onAdded` 포함)를 적용했습니다.
  - OpenCode v2에서 사이트 메모가 없는 페이지로 이동할 때 이전 도메인의 `agent-browser-site-notes` 지침이 잔류하지 않도록 삭제하고, 도메인 바·자동화 허브에서 런타임 필수 변수 입력 모달(민감 변수 비밀번호 마스킹)과 인계 재개 시 배치 행 상태 동기화를 추가했습니다.
- **배치 러너 · 파일 보안 · 감사 · QA 루프 수정**:
  - `batch.runNext`를 단일 작업 탭(`job.tabId`) 재사용과 원자적 행 점유로 고쳐 행마다 새 탭이 열리지 않도록 하고, 실행 중 일시정지/취소 상태 보존·작업 중단·`.tsv` 탭 구분 파싱·중복 헤더 보존·XLSX 날짜 서식 및 ZIP 폭탄 상한(50 MiB/1,000항목)·스트리밍 크기 제한·심볼릭 링크/민감 경로/UNC/Windows 예약명 차단·등록 프로필 디렉터리 경계 검사를 적용했습니다.
  - 저장소 항목 상한(200건)·Windows 원자적 파일 교체 재시도·감사 0 타임스탬프/손상 파일 정리·바이트 상한 도달 시 이전 기록 일괄 정리·목록 응답 썸네일 경량화를 반영했습니다.
  - QA 루프를 새로고침 전 스냅샷→새로고침→플레이북 실행→새로고침 후 캡처·`sinceMs` 이후 에러/실패 요청 필터로 분리하고, 디버거 미부착 시 오탐 `PASS` 제거 및 버그 리포트 HTML data-URI 인젝션 차단을 적용했습니다.

## [0.12.0] - 2026-12-24

- **시연 녹화 · 하이브리드 재실행 (OpenCode v2 · Pi · OMP 공통)**: Chrome 탭에서 직접 클릭·입력·선택·이동을 시연하면 비밀번호·OTP를 자동 마스킹한 시맨틱 플레이북으로 기록하고, 녹화 직후 단계 검토·`{{변수}}` 편집 모달을 거쳐 Bridge `data/playbooks/`에 저장합니다. 1차 재실행은 LLM 호출 없이 `browser_batch`로 고속 수행하며, UI 변경으로 실패할 때만 현재 스냅샷과 함께 AI 자가복구 프롬프트를 제공합니다. OpenCode·Pi·OMP 공용 `SKILL.md` 양방향 내보내기/가져오기를 지원합니다.
- **Bridge 통합 예약 실행 · Zero-LLM 페이지 감시 · 선택 알림**: 상주 `browser-bridge.exe`가 cron(5칸)·일정 간격(`every`)·1회(`at`) 예약을 OpenCode v2·Pi·OMP 공통으로 실행합니다(Chrome 연결 시 백그라운드 탭 실행, 미연결 놓침 시 건너뛰기/재연결 시 1회 실행 선택, 작업별 격리 세션). `chrome.alarms` 기반 Zero-LLM 페이지 감시는 로컬 스냅샷 Diff로 변경·키워드·표 새 행·수치 임계치를 확인해 조건 충족 시에만 알립니다. `notifications` 선택 권한을 설정에서 켜면 클릭 이동 가능한 Windows 데스크톱 토스트 알림을 제공합니다.
- **도메인별 자동 플레이북 · 승인 기반 사이트 메모리**: Origin 및 선택적 URL 경로 패턴에 맞는 플레이북을 대화 탭 상단 슬림 1줄 칩으로 즉시 제안합니다. 사이트 메모(`data/site-notes/`)는 사용자의 명시 승인 후에만 저장되며 해당 사이트 작업 시 1KB 예산 안에서 자동 주입됩니다.
- **로컬 파일 ↔ 웹 순차 배치 러너 · 파일 핸드오프**: CSV·JSON·XLSX(Rust Bridge 고정 MIT `calamine` 파싱, 확장 번들 증가 없음)를 단일 작업 탭에서 1행씩 순차 실행하고 일시정지·실패 행만 CSV 내보내기/재시도를 지원합니다. 넓은 캔버스(`canvas.html?mode=batch`)에서 컬럼↔변수 매핑과 행별 진행표를 다루며, 작업 폴더 하위 내보내기 및 명시 파일 업로드·연결 다운로드 핸드오프를 제공합니다.
- **자동 인계(HITL) · 경량 시각 감사 리플레이**: 무인·배치 실행 중 로그인 이탈·2FA·CAPTCHA·미승인 제출/삭제/결제·연속 실패를 감지하면 자동 일시정지하고 배지·인박스·선택 알림으로 사용자에게 인계합니다(수동 통과 후 1클릭 재개). 쓰기·전환·실패 시점의 마스킹된 파라미터·DOM Diff·경량 썸네일을 `data/audit/`(최근 50회·7일·100MB 자동 순환)에 보관하고 `canvas.html?mode=audit`에서 타임라인 스크럽 리플레이를 제공합니다.
- **Dev/QA 라이브 디버깅 루프 · 4탭 정보구조**: 기존 보안 경계(요청/응답 헤더·본문 비수집)를 유지하면서 `@에러로그`·`@실패요청` 원클릭 컨텍스트 첨부, 수정 후 새로고침→플레이북 재실행→에러 0건·전/후 `ScreenshotCompare` QA 검증 루프, 스크립트 없는 Markdown/HTML 버그 리포트 내보내기를 추가했습니다. 최상위 탭을 **대화 · 자동화 · 세션 · 브라우저** 4개로 확장했습니다.

## [0.11.0] - 2026-12-21

- **턴 단위 접이식 활동 그룹**: 한 응답 안에서 여러 메시지에 걸친 연속 도구 호출, 추론 과정, 짧은 1~2줄 평문 진행 멘트를 하나의 접이식 활동 그룹으로 묶습니다. 실행 중에는 진행 중인 1~2단계만 간략 표시하고 완료되면 자동으로 접으며, 미복구 오류나 실행 불확실 단계는 펼친 상태를 유지합니다.
- **통합 A2UI 위젯·순수 SVG 차트·점진 스트리밍**: `Chart`(막대·선·파이·도넛·스파크라인), `Gauge`, `SegmentedBar`, `Callout`, `Accordion`, `CodeBlock`, `Timeline`, `Comparison`, `Checklist`, `FollowUpChips`, `ActionBar`(복사·내보내기·입력란 채우기·탭 전환·요소 강조), `ElementLink`, `ScreenshotCompare` 위젯을 추가했습니다. 닫히지 않은 A2UI 블록의 점진 스트리밍 렌더링, 입력창 3단 A2UI 모드(`자동`/`적극`/`끄기`), 일반 Markdown 표·코드·경고 인용의 자동 리치 위젯 승격, 작업 성과·사용량·복구 카드의 통합 위젯 적용을 지원합니다.
- **새 탭 팝아웃 캔버스·서피스 고정·멀티턴 갱신**: A2UI 카드의 **크게 보기**로 전용 확장 탭(`canvas.html`)에서 차트·대형 표·비교를 넓은 화면으로 보고, 대화 상단에 고정한 서피스를 후속 턴의 `updateDataModel`/`updateComponents`로 제자리 갱신합니다.
- **웹페이지 우클릭 메뉴 & 멀티탭 일괄 첨부·비교**: 일반 HTTP(S) 페이지·선택 영역·링크에서 우클릭 메뉴로 바로 질문하거나 비교 목록에 추가할 수 있습니다. `@열린탭들` 또는 **멀티탭** 버튼으로 최대 8개 탭을 일괄 첨부하고 A2UI 비교표를 요청할 수 있습니다.
- **로컬 페이지 전·후 스냅샷 비교**: 작업 도구에서 페이지 본문·표 기준점을 저장(기본 세션 보관, 선택 시 영구 고정)하고 LLM 호출 없이 현재 화면과의 변경점을 로컬에서 바로 비교합니다.
- **작업 흐름 → 스킬 추출 · Pi/OMP 패리티 · 검색/리포트**: 완료된 활동 그룹에서 민감 입력값을 자리표시자로 치환한 스킬·커맨드 초안을 로컬에서 즉시 생성(선택적 AI 다듬기 지원)하고, Pi·OMP에서도 패널 내장 `@` 브라우저 참조와 `/` 명령 자동완성을 제공합니다. 대화 내 찾기(접힌 그룹 자동 펼침), 책갈피, 스크립트 없는 정적 HTML 리포트 내보내기를 추가했습니다.

## [0.10.0] - 2026-12-21

- OpenCode v2와 함께 Windows·WSL의 Pi 1.10.0(RPC), OMP 19.8.0(ACP)을 지원합니다. 기존 OpenCode v1과 저장된 프로필도 계속 사용할 수 있습니다.
- 설치 마법사와 확장 설정에서 사용할 하네스를 찾고, PowerShell 설치 시에도 기본 프로필을 지정할 수 있습니다. 각 CLI의 모델·인증을 사용합니다.
- Pi·OMP에서 만든 대화의 검색·재개·이름 변경·목록 제거, 스트리밍, 모델·추론 선택, 질문과 중단을 지원합니다. OMP에는 모드와 일회성 명령 권한 확인도 있습니다.
- 하네스를 섞어 탭별로 최대 4개 대화를 진행할 수 있습니다. 세션 화면에서 진행 중인 대화로 이동하거나 해당 요청만 중단하세요. 중단 후 재연결해도 입력을 다시 보내지 않습니다.
- 제출·삭제 클릭 확인, 프레임, 캡처, 첨부 업로드와 PDF 저장을 Pi와 OMP에도 연결했습니다. Pi는 실제 모델과 도구 호출을 확인한 경우에 좌표 입력을 허용합니다. OMP의 좌표 입력과 외부 Pi·OMP 서버는 지원하지 않습니다.

## [0.9.5] - 2026-12-20

- 클릭 뒤 중복 대기를 줄이고 누름 도중 사라진 버튼을 새 대상에 다시 보내지 않도록 했습니다. 가린 창이 다른 사이트의 iframe이어도 해당 문서를 확인할 수 있으면 닫기 후보를 보여 줍니다.
- ARIA 체크박스·라디오·스위치·목록·콤보 상자를 조작하고 선택 상태를 확인합니다. 큰 페이지의 읽기와 검색, WSL 실행 환경의 시작과 진단을 개선했습니다.
- 패널에서 선택 요소로 커맨드·스킬 초안을 만들고 여러 탭에서 추출한 표를 CSV·Markdown으로 저장할 수 있습니다. 호출과 대기 시간, 오류 원인별 집계만 JSON·Markdown으로 내보낼 수 있습니다.
- 설정이나 작업 도구에서 제출·삭제 성격의 클릭에 대해 일회성 확인을 켤 수 있습니다. 기본값은 꺼짐입니다. 감지 범위는 [사용 설명서](docs/user-guide.md)를 확인하세요.
- 패널의 대화별 작업·확인 카드 구분, 한글 입력, 이벤트 재연결과 첨부 파일 복구를 수정했습니다. 탭 번호가 바뀌거나 하위 문서가 교체될 때 이전 대상을 재사용하지 않도록 했습니다.
- Windows 설치 관리자와 PowerShell에서 OpenCode v2 등록·업데이트·복구를 바로잡았습니다. 설치 관리자가 `opencode.exe`, `opencode.cmd`, `opencode.bat`를 자동으로 찾습니다. 사용자가 변경한 설정과 관리 폴더 권한을 유지합니다.

## [0.9.4] - 2026-12-15

- 신뢰 입력으로 클릭할 때 포인터 이동 후 대상을 다시 검사합니다. 독립적인 하위 버튼, 이미 달라진 체크 항목, 동명 선택지와 일부만 읽은 목록의 모호한 대상을 거부합니다. 묶음 도중 값이 원복되면 이후 제출을 중지합니다.
- 선택 항목의 표시 이름과 실제 상태, 슬라이더의 변경분, 긴 이모지 표의 잘림을 바로잡았습니다. 번호의 일부인 특수 숫자를 독립된 선택지로 고르지 않습니다. 가려진 대상과 가린 창 안의 후보를 구분하고 현재 화면에서 누를 수 있는 후보를 보여 줍니다.
- 클릭 완료를 관찰하는 중복 대기를 줄이고 큰 페이지를 읽을 때 사용하지 않는 요소 정보와 중복 스크립트 주입을 줄였습니다. 원하는 결과가 있다면 새로 생긴 문구·버튼·필드 상태를 직접 확인할 수 있습니다.
- 패널에서 단계별 검증 결과와 실행 불확실 상태를 구분하고, 현재 화면을 확인한 뒤 남은 일만 새 요청으로 이어갈 수 있습니다. 작업 도구에 세션별 성과와 커맨드·스킬의 예상 결과 및 검증 조건을 추가했습니다.
- OpenCode v2에서 취소한 백그라운드 작업이 다시 표시되는 문제를 수정했습니다. WSL 프로필에서 `HOME`을 명시하면 실행 파일 확인과 서버 시작, 터미널 연결에 같은 경로를 사용합니다. WSL에서 버전 조회가 실패하면 한 번 더 확인합니다. 새로 시작한 서버의 브라우저 연결이 특정 WSL 전송 오류로 끊기면 처음 한 번만 연결을 다시 시도합니다.
- 기존 설정과 페어링을 유지합니다. 업데이트 후에는 Chrome의 개발자 모드를 켜 둔 상태에서 확장 버전을 확인하고, 이전 버전으로 남아 있으면 새로고침하세요. 자세한 사용법은 [사용 안내](docs/user-guide.md)와 [브라우저 지원 범위](docs/browser-capabilities.md)에 있습니다.

## [0.9.3] - 2026-12-14

코드 리뷰를 바탕으로 보안·안정성 결함(Phase 0), 콘텐츠·MV3·A2UI·Bridge 신뢰성과 번들 최적화(Phase 1), 정적 품질 게이트·타입 안전·설치기 보강(Phase 2), 대형 모듈 분해(Phase 3)를 반영한 패치 릴리스입니다. 설정 형식은 그대로 유지됩니다. 업데이트 뒤 `chrome://extensions`에서 확장을 한 번 새로고침해야 합니다.

- **보안·안정성 (P0):**
  - OpenCode v2 파일 읽기(`readFileContent`)에 경로 정규화와 `/api/fs/read/` 접두 검증을 적용했습니다.
  - A2UI `FormCard`에 정규식 ReDoS 가드와 동기 중복 제출 방지를 추가하고, `QuestionCard`의 조건부 React Hook 호출을 분리했습니다.
  - Bridge 관리 런타임 상태 조회(`Manager::status`)에서 느린 MCP 프로브 전에 프로필 락을 해제(5초 타임아웃 적용)하고, `request.begin`의 유휴 작업 정리를 소켓 이벤트 루프 밖으로 분리했습니다.
  - GUI 설치기의 `RequireIdleRuntimes`가 OpenCode v2(`/api/session/active`)를 지원하도록 수정하고, C#/PowerShell 롤백 단계를 독립 예외 처리로 격리했으며 `uninstall.ps1`의 `-RemoveData` 삭제를 설치 락 내부로 옮겼습니다.
- **콘텐츠·MV3·A2UI·Bridge 신뢰성 및 번들 최적화 (P1):**
  - `react` 청크 분리, `A2uiCard` 지연 로딩, 테마 팔레트 경량화로 초기 동기 번들 크기를 크게 줄였습니다(`options.js` 883.4 KB → 301.3 KB, `sidepanel.js` 1,088.5 KB → 507.5 KB, `themes` 청크 284.0 KB → 32.3 KB). Cargo 릴리스 프로필에 `lto = "thin"`, `codegen-units = 1`, `strip = "symbols"`를 적용했습니다.
  - `visibility: visible` 상속, 슬롯 Shadow DOM `trusted-verify`, 스냅샷 페이지네이션 전진 보장, WebMCP 직렬화/타임아웃 안전성을 고쳤습니다.
  - MV3 서비스 워커의 불필요한 알람·마커 재실행을 줄이고, `debugReads` 동시 시작 직렬화 및 도메인 정리, SSE `onEvent` 예외 격리, v2 장기 턴(>200 엔트리) 완료 판별을 보강했습니다.
  - A2UI `updateComponents` 중복 정규화와 v0.9 `Modal`/중복 `createSurface` 병합을 고치고, 세션 전환 시 오래된 아티팩트·메타데이터 잔류, `autoSend` 경합, `sameMessage` 대용량 직렬화를 개선했습니다.
  - Bridge 프로덕션 코드의 `std::sync::Mutex::lock().unwrap()` 104건을 모두 `MutexExt::lock_or_recover`로 교체해 패닉 연쇄와 `Drop` 중단을 방지했습니다(`clippy::unwrap_used --lib` 117 → 17).
- **품질 게이트·하드닝·모듈 분해 (P2~P3):**
  - Biome 린트, TypeScript `noUnusedLocals`/`noUnusedParameters`, `cargo fmt --check`, Vitest V8 커버리지(측정치 88.36% lines)를 도입했습니다.
  - Extension 프로덕션 코드의 명시적 `any`를 64건에서 2건으로 줄였습니다(-96.9%).
  - Bridge의 TCP 연결(128)·관리 요청(16) 동시성 상한, `CreatedOperation` 조기 가드, Windows 프로세스 핸들 직접 식별, WSL 런타임 필드 영속화, `ToolView` 구독자별 알림 추적을 추가했습니다.
  - WinForms `SetupForm.Flow.cs`의 스레드·폐기 가드, `setup.ps1`의 `-V2` 및 `settings-backups` 정렬, `Read-VerifiedPackage` 예약 경로 차단을 보강했습니다.
  - 대형 파일(`router/mod.rs`, `runtime/mod.rs`, `operation/mod.rs`, `a2ui/parser.ts`, `Workbench.tsx`, `InstallerEngine.cs`)을 역할별 모듈과 테스트 파일로 분리했습니다.

## [0.9.2] - 2026-12-14

`browser_fill`에 글자 단위 입력 선택 사항을 더한 패치 릴리스입니다. 함께 검토한 두 가지(결과에 붙는 스냅샷이 화면이 멈출 때까지 기다리기, 입력이 불러온 요소를 결과에 싣기)는 같은 100개 실사이트 과제로 3회씩 쟀을 때 성공률·호출 수·실패 호출 비율을 바꾸지 못하고 브라우저 호출만 느리게 해서 넣지 않았습니다. 설치 프로그램과 설정 형식은 바뀌지 않았습니다. 업데이트 뒤 `chrome://extensions`에서 확장을 한 번 새로고침해야 합니다.

- **글자 단위 입력 (`browser_fill`의 `typing`):** `typing:true`를 주면 칸을 비운 뒤 텍스트를 한 글자씩 키 이벤트(keydown·keypress·beforeinput·input·keyup)와 함께 넣고, change는 포커스가 그 칸을 떠날 때 보냅니다. 키 입력에 반응하는 칸(자동완성, 입력 마스크, 글자마다 검증하는 칸)을 위한 선택 사항이고, 주지 않으면 전과 같이 값을 한 번에 넣고 input·change를 한 번씩 보냅니다. 키 이벤트에는 키보드가 주는 번호(`keyCode`·`which`·`charCode`, US 자판 기준)가 들어가 번호로 키를 거르는 칸에도 통하고, 글자마다 같은 행의 글자 수 표시나 안내문이 바뀌어도 끝까지 입력합니다. 다른 요소에 키를 누르면(`browser_press`에 ref) 그 키보다 먼저 change를 보냅니다. textarea와 text·search·tel·url·password·email input의 200자 이하 텍스트에 적용하며, 그 밖에는 한 번에 넣고 `verified.typed:false`로 알립니다. DOM 이벤트(`isTrusted:false`)이고 IME 조합 이벤트는 보내지 않습니다. 도구 정의가 58자, Code Mode 안내가 9자 늘어 안내 크기 상한을 3500자에서 3510자로 올렸습니다. 실사이트 과제에서의 효과는 아직 재지 않았습니다.

## [0.9.1] - 2026-12-12

0.9.0의 실사이트 측정에서 실패한 도구 호출을 종류별로 나눠, 다음 호출을 줄일 수 있는 것부터 고친 패치 릴리스입니다. 같은 100개 과제로 다시 쟀을 때 attach 없이 온 첫 호출과 인자 형식 때문에 생기던 거절은 줄었고, 전체 실패율·모델 왕복·성공 판정은 실행 간 변동 범위 안이었습니다. 설치 프로그램과 설정 형식은 바뀌지 않았습니다. 업데이트 뒤 `chrome://extensions`에서 확장을 한 번 새로고침해야 합니다.

- **attach 없이 온 첫 호출 (OpenCode v2):** 작업을 한 번도 만든 적 없는 대화가 attach 없이 페이지 도구를 부르면, 전에는 `OPERATION_REQUIRED`(ID 생략)나 `OPERATION_INVALID`(지어낸 ID)로 거절했습니다. 이제 활성 탭에 붙이고, 읽기·`browser_navigate`·navigate로 시작하거나 읽기 단계뿐이거나 `tabs attach` 하나뿐인 batch는 그대로 실행하며 결과의 `data.attached`로 어느 탭인지 알립니다. 그 밖의 동작은 모델이 보지 못한 페이지에 실행하지 않고, 붙인 페이지의 스냅샷을 돌려줘 다음 호출이 바로 그 동작이 되게 합니다. 지어낸 ID는 그 작업의 이름으로 기억하고, batch 단계로 쓴 `tabs attach`는 탭 전환으로 처리합니다. 작업이 끝난 적 있는 대화(해제·사용자 중지), OpenCode 1.x, 끝난 작업의 ID는 전과 같이 거절합니다.
- **가려진 대상:** 클릭하려는 요소가 쿠키 동의 창이나 대화상자에 가려 있으면, 거절 결과에 가리는 층의 글과 그 층의 버튼·링크(8개까지, 각각 ref 포함)를 실어 다음 호출에서 바로 닫거나 답할 수 있게 했습니다. 전에는 가리는 요소의 태그와 이름만 알려 줬고, 그 요소는 대개 ref가 없는 컨테이너였습니다. 가리는 요소가 빈 배경막이면 그 위에 놓인 배너·대화상자의 버튼을, 웹 컴포넌트 대화상자면 slot으로 들어간 버튼을 찾아 싣습니다. 이름 없는 닫기 아이콘은 id·class를 `hint`로 달아 함께 싣습니다. 제품이 대신 누르지는 않습니다.
- **웹 컴포넌트 버튼:** 실제 `<button>`은 shadow root에 두고 글자는 slot으로 보여 주는 버튼(디자인 시스템 컴포넌트)이 스냅샷에 이름 없이 나오던 문제를 고쳤습니다. 이제 slot에 보이는 글자가 이름이 되어 `find`로도 지정할 수 있습니다. 그런 버튼의 글자 위를 누를 때 "다른 요소에 가려 있다"고 거절하던 문제도 함께 고쳤습니다.
- **뜻이 분명한 호출 더 받기:**
  - 조건 없이 `timeoutMs`만 준 `browser_wait`는 그 시간만큼(10초까지, 생략하면 1초) 기다립니다. 전에는 거절했습니다.
  - `browser_press`의 키 이름으로 `Down`·`Up`·`Left`·`Right`·`Return`·`Esc`·`Del`·`Spacebar`와 대소문자가 다른 이름, `Shift+Tab`처럼 조합을 한 문자열로 쓴 것도 읽습니다.
  - `waitFor`를 조건 하나짜리 배열이나 `["text", "…"]` 꼴로 쓴 것도 읽습니다.
  - `browser_scroll`의 `ref`가 요소 ref 모양이 아니면(`"main-content"` 등) 페이지를 스크롤하고 결과의 `note`로 알립니다.
  - `find`에 맞는 요소가 없으면 이름에 같은 단어가 가장 많은 요소 5개까지를 `details.candidates`로 알려 줍니다. 실행하지는 않습니다.
- **보여 준 적 없는 ref의 답:** 0.9.0은 스냅샷이 내준 적 없는 번호의 ref에 언제나 "목록의 다음 부분을 `elementOffset`으로 읽으라"고 답하고 그 위치의 스냅샷을 붙였습니다. 목록을 끝까지 보여 준 스냅샷에는 다음 부분이 없어 빈 목록이 붙었고, `query`·`since`로 걸러 낸 스냅샷의 위치는 거르지 않은 목록의 위치와 달랐습니다. 이제 거르지 않은 스냅샷의 목록이 실제로 더 이어질 때만 그 부분을 안내하고, 나머지는 평소처럼 첫 부분의 스냅샷을 붙입니다. 크기 제한으로 잘린 뒤쪽 번호도 보여 준 적 없는 ref로 다룹니다.

## [0.9.0] - 2026-12-11

모델이 같은 일을 더 적은 왕복으로 끝내도록 브라우저 도구를 다듬은 마이너 릴리스입니다. 한 번의 호출에 여러 단계를 담는 `browser_batch`를 페이지 이동과 탭 전환까지 넓히고, 요소를 이름으로 지정하는 `find`, 뜻이 분명한 호출을 거절하지 않고 실행하는 규칙, 실패한 뒤의 페이지를 결과에 함께 싣는 동작을 추가했습니다. OpenCode v2용 Code Mode는 설정으로 켤 수 있습니다(기본 꺼짐). 같은 합성 업무 6종을 5회씩 실행한 측정에서 v0.8.0 대비 성공은 29/30 → 30/30, 모델 단계 중앙값은 10 → 8, 토큰 중앙값은 약 20% 줄었습니다(측정 기록은 저장소의 `docs/status.md`).

- **여러 단계 한 번에 (`browser_batch`):**
  - 단계에 `navigate`와 `tabs`(new·switch·close·release)를 쓸 수 있어, 양식을 채우고 다음 페이지로 넘어가 결과를 읽는 흐름을 호출 한 번에 담습니다(1~20단계).
  - 페이지가 바뀐 뒤의 단계는 ref 대신 `find`로 대상을 지정합니다.
  - 단계 이름으로 `check`·`uncheck`·`type`과 `browser_fill`·`browser_browser_click`처럼 접두사가 붙은 도구 이름도 받습니다. 단계의 인수를 `arguments` 객체 안에 넣어 쓴 것도 읽습니다. 읽지 못한 이름은 어떤 이름이었는지 알려 줍니다.
  - 실행한 뒤 실패한 batch는 멈춘 자리의 페이지 스냅샷을 결과에 싣습니다. 사용자가 중단한 경우에는 더 읽지 않습니다.
- **이름으로 대상 지정 (`find`):** `browser_click`·`browser_fill`·`browser_select`·`browser_press`에 ref 대신 화면에 보이는 이름을 줄 수 있습니다. 실제로 고른 요소는 결과의 `resolved`로 알려 주고, 같은 이름이 여럿이면 고르지 않고 후보를 돌려줍니다.
- **뜻이 분명한 호출은 실행:**
  - 이미 작업이 있는 대화의 `attach`는 그 작업 안의 탭 전환으로 처리하고, OpenCode v2에서는 `operationId`를 생략해도 그 대화의 작업을 씁니다. 모델이 지어낸 작업 이름은 그 대화 안에서 이름으로 기억합니다(v1은 패널 요청 안에서만).
  - `browser_tabs close`가 같은 작업의 다른 탭을 `tabId`로 닫고, `browser_click`의 `newTab`과 `waitFor`를 함께 쓰면 새 탭에서 조건을 검사합니다.
  - ref와 `find`를 함께 주면 ref를 쓰고, select의 `label`·`value`는 `option`으로, fill의 `value`는 `text`로 읽으며, 조건이 비어 있는 `waitFor`는 없는 것으로 봅니다.
- **결과가 다음 호출을 줄이도록:**
  - `waitFor` 조건이 맞지 않은 click·press와 실행 뒤 실패한 batch는 그때의 페이지 스냅샷을 함께 돌려줍니다.
  - 체크박스·라디오·스위치를 click하면 `verified.checked`로 바뀐 상태를 알려 줍니다.
  - 입력 칸이 여럿인 페이지의 스냅샷과, 입력 칸을 한 턴에 하나씩 채우는 호출의 결과에 batch로 묶으라는 `hint`를 붙입니다.
  - 서버 안내문과 도구 설명을 "순서가 있는 단계는 한 번의 batch로", "결과에 붙은 스냅샷을 그대로 쓰고 끝에 release를 따로 부르지 않는다"로 고쳤습니다.
- **슬라이더와 select:**
  - `<input type="range">`가 스냅샷에 `slider`로(현재 값·`min`·`max`와 함께) 나오고, `browser_fill`에 숫자를 주면 그 값으로 맞춥니다. 전에는 `textbox`로 나오면서 입력은 거절됐습니다.
  - `browser_select`는 정확히 같은 option이 없으면 대소문자·공백·HTML 엔티티만 다른 label, 그다음 그 글자를 온전한 단어로 포함하는 단 하나의 label을 고릅니다("Most Helpful" → "Sort by: Most Helpful"). 맞는 것이 없으면 요청과 단어가 가장 많이 겹치는 option부터 알려 줍니다(전에는 목록의 처음 20개).
- **Code Mode (OpenCode v2.4 이상, 기본 꺼짐):**
  - 확장 설정 **코드 모드**를 켜면 Bridge가 시작하는 v2 런타임에서 모델이 여러 브라우저 동작을 스크립트 한 번(`execute`)으로 실행합니다. 다음 런타임 시작부터 적용되며, 설치 프로그램이 쓰는 설정과 OpenCode 1.x는 바뀌지 않습니다.
  - 이 모드에서 도구 서버는 `agentbrowser`로 등록되고, 결과는 예외 없이 값(`ok`·`error`)으로 돌아오며, 페이지는 모든 도구에서 같은 `page` 모양으로 옵니다.
  - 사이드 패널은 스크립트 안의 브라우저 호출을 카드로 보여 주고 실행 중임을 표시합니다. Bridge가 작업을 만든 세션을 상태에 실어, 스크립트 안에서 시작한 작업도 그 대화에 연결됩니다.
- **잘린 요소 목록의 다음 부분:** 스냅샷이 요소 일부만 보여 줄 때(동작 결과에 붙는 스냅샷은 40개까지) ref 번호가 목록에서의 순서를 따르도록 바꿔, `elementOffset=40`으로 읽은 다음 부분은 `e41`부터 시작합니다. 보여 준 적 없는 번호의 ref(목록 끝에서 번호를 이어 센 것)를 쓰면 "새 스냅샷을 찍으라"는 답 대신 그 요소가 있는 부분을 읽는 방법을 알려 주고, 실패 결과에 그 부분의 스냅샷을 붙입니다. 전에는 같은 앞부분만 다시 보여 줘 같은 실패가 되풀이됐습니다.
- **패널 표시:** `find`로 지정한 대상은 따옴표 붙은 이름으로, batch는 실행한 단계 수로 보여 줍니다.
- **고친 문제:** batch 안에서 모델에게 전달되지 않은 스냅샷이 "새로 읽어야 함" 제한을 풀던 문제를 고쳤습니다.
- **실사이트 측정:** 공개 벤치마크(Online-Mind2Web) 과제 100개를 실제 사이트에서 v0.8.0과 한 번씩 실행한 결과, 모델 단계 중앙값은 28.5 → 23(약 19% 감소), 실패한 도구 호출 비율은 23.9% → 19.6%였고, 성공한 과제 수는 43 대 42로 달라지지 않았습니다. 판정 모델과 과제 구성이 달라 공개 리더보드 수치와는 비교할 수 없습니다.
- **측정 도구 (개발용):** 결과로 채점하는 합성 업무 6종과 실행·비교 스크립트, 공개 벤치마크(Online-Mind2Web) 과제를 격리된 Chromium에서 실행하고 판정하는 드라이버를 추가했습니다. 과제 원문·페이지 내용·실행 기록은 저장소에 넣지 않습니다.

## [0.8.0] - 2026-12-11

브라우저 작업을 사용자에게 확인받는 경로, 사이드 패널의 연결·프로젝트 관리 기능, 브라우저 도구 확장(스냅샷 차분·디버거 읽기·PDF 저장), 설치 프로그램의 수정 파일 보존을 추가하고, OpenCode v2 연동과 A2UI 렌더링, Bridge·Extension 수명 주기 안정성을 보강한 마이너 릴리스입니다.

- **브라우저 작업 확인 (OpenCode v2.4+):**
  - 편집된 입력 때문에 거부된 탭 닫기와, 에이전트 자신의 동작이 띄운 나가기 경고(beforeunload) 수락을 사이드 패널의 **브라우저 작업 확인** 카드(**진행 허용** / **거부**)로 사용자가 직접 확인할 수 있습니다. 질문에는 사이트 호스트만 표시합니다.
  - 카드는 해당 탭 닫기·대화상자 호출이 실제로 기다리는 대화에만 나타나며, 패널이 닫혀 있으면 확장 아이콘에 대기 표시가 켜집니다. 늦게 도착했거나 더 이상 맞지 않는 응답(예: 질문 뒤 현재 탭이나 페이지가 바뀐 경우)의 허용은 아무것도 실행하지 않고 원래의 거부 결과를 돌려줍니다. 검사할 수 없는 영역이 있는 탭은 묻지 않고 그대로 둡니다.
  - OpenCode 1.x와 확인을 물을 수 없는 클라이언트의 거부 동작은 그대로입니다.
- **브라우저 도구 확장:**
  - `browser_snapshot`에 `since`를 추가했습니다. 이전 `snapshotId` 이후 추가·변경·제거된 요소와 텍스트 줄만 돌려줍니다. 바뀌지 않은 요소의 ref는 그대로 쓸 수 있고, 이전 스냅샷이 목록에 싣지 않았던 요소는 추가된 요소로 새 ref와 함께 돌려줍니다. 문서가 바뀌었거나 ID를 알 수 없거나 만료됐으면 전체 스냅샷으로 되돌립니다.
  - `browser_extract`에 `console`·`network`·`accessibility` 종류를 추가했습니다. 고급 기능(신뢰 입력)이 켜져 있어야 하며, `network`는 헤더·본문 없이 `{method, url, status, type}`만 담습니다. 기록하는 동안 응답 본문을 보관하지 않고, 기록한 콘솔 객체는 해제합니다.
  - `browser_downloads`에 `savePdf`를 추가했습니다. 현재 페이지를 PDF로 인쇄해 다운로드 폴더에 저장하고 파일 이름과 `size`를 돌려줍니다. 12 MiB를 넘는 PDF는 저장하지 않습니다.
  - 실험 설정 **페이지 WebMCP 도구 (실험)**(기본 꺼짐)을 켜면 `browser_webmcp`(`list`, `call`)로 페이지가 노출한 WebMCP 도구를 읽고 호출합니다. 사용자 확인이 필요하다고 표시된 도구와, 표시가 있지만 확인 필요 여부를 읽을 수 없는 도구(읽기 전용 표시가 있는 도구 제외)는 실행하지 않고 사용자 확인을 요청하도록 안내합니다. 페이지 도구가 실패하면 그 오류 문구는 `error.details.pageError`에 데이터로 담습니다.
  - `browser_tabs`·`browser_click`·`browser_press`·`browser_pointer`·`browser_dialog`·`browser_downloads` 설명을 다듬어 도구 목록 크기를 예산 안에 맞췄습니다.
  - `browser_tabs`의 `close`가 현재 탭 자신의 `tabId`를 받습니다. 전에는 방금 전환한 탭을 ID로 지정해 닫으면 현재 탭인데도 거절해 에이전트가 같은 호출을 반복했습니다. 다른 탭의 ID에는 그 탭으로 전환한 뒤 `tabId` 없이 닫으라고 안내합니다.
  - 설정이나 선택 권한이 필요한 도구(`browser_bookmarks`·`browser_pointer`·`browser_dialog`·`browser_downloads`·`browser_webmcp`)는 선택한 브라우저에서 쓸 수 있는 동안에만 목록에 나타나며, 변경되면 `notifications/tools/list_changed`로 알립니다. 도구마다 `title`을 붙이고 읽기 전용 도구에는 `readOnlyHint`를 붙였습니다.
- **사이드 패널 연결·프로젝트 관리 (OpenCode v1/v2):**
  - MCP 서버를 JSON 대신 상태 행(연결됨·연결 중·사용 안 함·실패·인증 필요)으로 보여 주고 **다시 연결**을 제공합니다. 연결된 서버는 프로세스가 재시작되므로 먼저 확인합니다.
  - 작업 공간의 Git 브랜치 배지를 v1과 v2 모두에서 표시합니다.
  - 사이드 패널을 열고 닫을 때(Chrome 141/142 이상) 끝난 요청의 브라우저 임대를 바로 정리합니다. 실행 중인 작업과 서버는 멈추지 않습니다.
  - v2 예약 작업(automation) 패널에서 주기·cron·일회성 작업을 만들고 일시 중지, 재개, 지금 실행할 수 있습니다. 서버가 지원할 때만 표시되며, 목록은 패널에 작업 폴더가 정해져 있을 때만 불러옵니다(폴더가 없으면 이유를 안내합니다). 프롬프트 작업의 마지막 결과는 세션 ID 대신 프롬프트를 보낸 대화 제목으로 표시합니다.
  - 환경 서랍에서 서버의 프로젝트 목록을 보고 폴더를 전환할 수 있습니다.
  - 입력창의 **요소 선택**으로 지금 보고 있는 탭의 요소를 직접 골라 첨부할 수 있습니다. 선택하는 동안의 클릭은 페이지에 전달되지 않으며, 같은 출처·교차 출처 iframe과 열린 shadow DOM 안의 요소도 고를 수 있고, 들어갈 수 없는 프레임은 프레임 자체를 고릅니다. 탭을 바꾸거나 페이지가 이동하거나 에이전트의 입력이 시작되면 선택이 끝나며, Esc로 취소하거나 2분이 지나도 끝납니다. 컨트롤 값은 읽지 않습니다.
  - **작업 도구 → 커맨드·스킬로 저장**으로 프롬프트를 커맨드 또는 스킬로 저장합니다. 항상 경로와 내용을 미리 보여 주며, v2에서 서버가 파일 쓰기를 지원하면 확인 뒤 저장하고 기존 파일은 덮어쓰지 않습니다. Windows 장치 이름(`con`, `nul`, `com1` 등)은 이름으로 쓸 수 없습니다. v1에서는 경로·내용 복사만 제공합니다.
  - OpenCode v2의 오래된 대화 기록을 위로 스크롤하는 위치에서 단계적으로 불러오며, 세션 누적 토큰·비용, 모델·에이전트 변경의 "다음 메시지부터 적용" 안내, 실패한 컴팩션 표시, 권한 카드의 요청 도구 이름을 추가했습니다.
  - OpenCode v2 서버에서 아티팩트 기능이 꺼져 있는데도(`experimental.artifacts` 미설정) 패널이 아티팩트 목록을 계속 조회해 403 응답이 반복되던 문제를 고쳤습니다. 서버가 거절하면 그 연결에서는 다시 묻지 않습니다.
- **A2UI 렌더링·안내 보강:**
  - `@a2ui/react`·`@a2ui/web_core` 0.17.0, `@a2ui/markdown-it` 0.2.5로 올리고 v1.0 렌더링을 보강했습니다. 중첩 깊이를 라이브러리 한도(50)로 제한하고, 처리 오류가 메시지 목록 전체를 무너뜨리지 않게 했으며, v0.9의 경로·호출 바인딩을 v1.0 `@path`·`@call` 형태로 변환하고, Modal을 320px 폭에 맞췄습니다.
  - 모델 JSON 복구(문자열 안 제어 문자 이스케이프, `/* */` 주석 제거)와 닫는 `a2ui` 펜스 인식, `updateDataModel`의 `value` 누락 무시를 고쳤습니다.
  - 폼 입력은 id, 라벨 순으로 액션 필드에 연결하고, 맨 위 배열의 컴포넌트 묶음은 하나의 화면으로 만들며, 숫자 필드의 `when` 조건이 맞지 않던 문제와 A2UI 액션이 입력창 초안을 대체하던 문제를 고쳤습니다.
  - 10만 셀이 넘는 표는 전체를 만들지 않고 페이지 단위로 추출합니다.
  - `A2UI_SYSTEM_PROMPT`와 `SKILL.md`를 0.17 카탈로그에 맞추고, 컴포넌트가 인라인된 v0.9 `createSurface`를 원문 JSON 대신 렌더링하며, 폼 입력이 있는 v0.9 스트림이 원문으로 떨어지던 문제를 고쳤습니다. 렌더링 실패 때는 구체적인 검증 문제를 최대 3개까지 함께 표시합니다.
- **Bridge·Extension 수명 주기 안정화:**
  - `opencode --version` 확인이 실패해도 v1로 간주하지 않습니다. 한 번 재시도한 뒤 기록된 버전을 쓰고 진단에 `API_VERSION_UNVERIFIED` 경고를 표시하며, 서버가 다른 버전이면 올바른 옵션으로 한 번 다시 시작합니다. `doctor`는 프로필 하나가 실패해도 나머지를 보고합니다.
  - 확장 연결이 끊겼다 인증되면 진행 중인 패널 요청을 다시 시작하고, 이미 끝난 요청은 다시 시작되지 않습니다(`OPERATION_INVALID`).
  - 서비스 워커 재시작 뒤 디버거 세션을 다시 찾아 이어받거나 해제하고, 언로드된 작업 탭은 읽기 때 한 번 다시 불러오며 쓰기는 `STALE_ELEMENT`로 실행 없이 되돌립니다. 탭 ID가 바뀌면 `tab.replaced`로 작업을 새 ID에 옮기고, 앞으로/뒤로 가기 캐시에서 복원된 페이지의 작업 표시를 지웁니다. 페이지에 닿지 못한 명령이 "실행됨"으로 보고되던 문제도 고쳤습니다.
  - 패널 밖에서 시작해 요청에 묶이지 않은 작업이 이후 요청을 막던 문제를 고쳤습니다. 그 작업은 마지막으로 쓴 MCP 연결이 10초 넘게 닫혀 있거나, 그 세션이 유휴인데 새 요청이나 작업이 브라우저를 필요로 할 때 종료합니다.
  - 응답이 끝나고 세션이 유휴가 되면 대기 중인 질문·권한·인박스 항목이 없는 한 요청 임대를 즉시 종료하고, 잃어버린 `request-finish` 응답을 백오프로 다시 시도합니다. v2 재연결 뒤 응답이 중복 표시되던 문제와 존재하지 않는 커맨드의 404 처리도 고쳤습니다.
- **설치 프로그램 (GUI·PowerShell):**
  - 설치한 파일이나 `browser` MCP 항목을 사용자가 수정했어도 업데이트·제거가 멈추지 않습니다. 수정된 파일은 `<이름>.user-modified-<UTC 시각>` 형태의 다른 이름으로 옆에 보관하고 패키지 파일을 설치하며, 수정한 MCP 항목은 건드리지 않습니다. 보관·건너뛴 항목은 마지막에 목록으로 표시하고(GUI 결과 화면, PowerShell `Kept`·`Skipped`), 시작·진단은 수정된 파일을 오류 대신 보고합니다.
  - 삭제한 MCP 항목은 `-RegisterMissing`이나 GUI의 명시적 등록으로 다시 등록합니다.
  - Windows PowerShell 5.1에서 `-Quiet` 없이 실행한 `setup.ps1`·`uninstall.ps1`이 작업을 모두 마친 뒤 보관·건너뜀 요약을 출력하다 "인수 형식이 일치하지 않습니다"로 끝나던 문제를 고쳤습니다.
  - 큰 글꼴과 좁은 창에서도 설치 단계 표시줄이 한 줄을 유지하고, 머리글과 상태 문구가 설치 창 안에 들어옵니다.
- **프로토콜·호환성:**
  - MCP 프로토콜 2026-07-28을 지원하고 `rmcp`를 3.13.0으로 올렸습니다. `initialize`와 `tools/list`는 상주 Bridge를 기다리지 않고 즉시 응답하며, Bridge가 관리하는 런타임은 프록시가 이 Bridge에 연결된 뒤에야 `ready`가 됩니다.
  - OpenCode v2의 `_meta["ai.opencode/sessionID"]`로 도구 호출을 해당 세션(하위 세션이면 그 세션을 시작한 대화)의 패널 요청에 묶습니다. 열린 요청이 없는 세션은 소거법으로 연결하지 않고 `BROWSER_BUSY`를 돌려주며, 대화마다 별도 프록시 레인을 씁니다.
  - OpenCode v2가 Code Mode로 `browser` 서버에 데스크톱 앱 브라우저 설명을 덧붙이던 문제를 피하려고, 관리 런타임 오버레이와 설치 프로그램(GUI·PowerShell)의 v2 등록에 `codemode: false`를 설정해 브라우저 도구를 네이티브로 제공합니다. 이전에 등록한 v2 항목은 다음 업데이트에서 다시 씁니다. v1 항목은 그대로입니다.

## [0.7.1] - 2026-12-10

전체적인 실행 안정성, 작업 완료 인식 신뢰성, A2UI 렌더링·답변 출력 정돈, 사이드 패널·설정 화면 UI/UX 완성도를 전반적으로 개선한 패치입니다.

- **작업 완료 인식 & 스트리밍 안정화 (OpenCode v1/v2):**
  - v2 Durable Session Log(`followSessionLog`)에 지수 백오프 재연결, 읽기 비활성 감시(watchdog), 정상 EOF 시 폴링 복구(`onDisconnected` + `finally`)를 추가하고, 초기 세션 열기(`after=0`) 시 과거 이벤트 전체 재재생으로 인한 상태·오류 오염을 차단했습니다.
  - `/api/event`와 `followSessionLog`를 단일 이벤트 파이프라인으로 통합해 중복 제거 경합으로 부수효과(`operationBindings`·`diff`·`todos`·사용 한도 갱신)가 누락되는 문제를 해소했습니다.
  - v2 `listMessages()`를 최신 기준(`order=desc`) 조회 후 시간순 정렬로 전환해 200건 초과 세션에서 최신 턴이 잘리거나 완료 판정이 멈추는 문제를 해결했습니다.
  - `completedRequest()`가 v2 `/command`(서버 발급 ID), 실행 중 `steer`/`queue` 후속 지시, 후행 `skill`/`synthetic`/`compaction` 메시지, `idle` 종료 마커(`turnIdle`)를 정확히 인식하도록 개선하고, 30초 유예 후 대기 질문·권한·인박스가 없는 고아 임대를 안전 회수하도록 보강했습니다.
  - 스트리밍 중 300ms 전체 `resync()` 폭주, `LiveActivityDock` `"컨텍스트 압축 중"` 미해제, v2 `retry` 상태 덮어쓰기, `session.tool.success` 바인딩 지연, v1 `session.error` 상태 미해제 및 `created: 0` 경과 시간 버그를 수정했습니다.
- **A2UI 렌더링·파싱 보강 & 답변 출력 정돈:**
  - `A2uiCard`의 스트리밍 종료 프레임 원문 폴백 깜빡임을 제거하고, `root` 컴포넌트 해석을 검증하며, 렌더링 실패 시 원문 JSON을 `<details>` 접이식으로 감춰 채팅 가독성을 높였습니다.
  - `SafeMarkdown`에 CommonMark 펜스(4+ 백틱/물결표), JSON 문자열 내부 백틱 인식, `a2ui*`/명확한 A2UI `json` 펜스 감지, 완료된 미닫힘 펜스 영구 스켈레톤 방지, 수평선(`---`), 파이프 없는 표, 취소선(`~~`), 문단 병합을 추가했습니다.
  - `parser.ts`의 `V09_BASIC_CATALOG_ID` URL 불일치, 여러 줄 나열 JSON·trailing comma·주석, v0.8(`beginRendering`/`surfaceUpdate`) 변환, `updateComponents` 루트·폼 자동 바인딩, 다중 최상위 컴포넌트 자동 `Column` 래핑, `DataTable` `{label, key}` 빈 셀 버그, 알 수 없는 컴포넌트 타입 폴백, 커스텀 컴포넌트 허용 키 화이트리스트를 보강했습니다.
  - v2 `deliverInstructions()`의 반전된 404/405/501 조건과 초기 capability 프로브 경합, A2UI 비활성화 시 타 세션 잔류 지시문(`agent-browser-a2ui`) 삭제, 회복된 이전 스텝 에러 `ToolCard` 자동 펼침 억제, 메타데이터 없는 `[A2UI 액션: ...]` 접이식 칩 렌더링을 반영했습니다.
- **Bridge · MCP · Service Worker 견고화:**
  - MCP 프록시 `REPLY_WAIT`를 서버 최대 실행 예산(105초)에 맞추고, 재페어링 후 `AUTH_FAILED` 시 `config.json` 토큰을 재로드하며 불필요한 `serve` 재기동·쿨다운을 생략합니다.
  - Bridge WSL `probe_cli_version` 타임아웃을 18초로 확장하고 `status()`에서 감지한 `api_version`·`capabilities`를 영속화하며, Extension WebSocket 유휴 타임아웃(75초)과 연결 종료 후 45초 유예 고아 오퍼레이션/요청 자동 정리, `operation.abort`의 미연결 요청 취소 응답을 추가했습니다.
  - `BridgeConnection`의 미페어링 지수 백오프, `send()` 실패 즉시 거부, 닫힌 소켓 재연결 보강, 백그라운드 초기 `"connecting"` 상태 및 `tabId: 0` 조회 가드를 적용했습니다.
- **사이드 패널 & 설정(Options) UI/UX 폴리싱:**
  - `button.quiet` 명시도 충돌, `FormCard`/A2UI 라디오·체크박스 정렬, `.workbench small` 전역 줄바꿈, v2 Revert 스테이징 배너 100px 잘림, 도구 스텝 레일 3px 어긋남, 다크 테마 `--hover` 무반응·라이트 카드 대비, 명시 테마 그림자 및 A2UI 파생 hover 변수를 수정했습니다.
  - 방향 감지 자동 스크롤 + `ResizeObserver` 핀 고정, `LiveActivityDock` 최대 높이 캡, 컴포저·상단 메타 행 공간 최적화, `SessionMenu` 자동 위로 펼침(`.flip-up`), `SessionTree` SVG 셰브론, 한국어 `word-break: keep-all`, Options 페이지 폰트 크기·행 정렬·경고색을 정돈했습니다.
- **전체 검토에서 확인한 결함 수정:**
  - 재동기화가 대기 질문·대기 권한·세션 상태 조회 중 하나만 실패해도 상태와 메시지 갱신을 건너뛰어 끝난 작업이 "실행 중"으로 남던 문제를 고쳤습니다. 실패한 조회만 건너뛰고 오류는 그대로 표시합니다.
  - OpenCode v2 세션 목록이 하위 세션 때문에 한 페이지보다 적게 보이던 문제를 고쳤습니다(`parentID=null`로 루트 세션만 요청).
  - OpenCode v2 셸 실행(`session.shell.started`/`ended`)이 실제 이벤트 형태(`data.shell`)와 맞지 않아 다음 재동기화 전까지 보이지 않던 문제를 고쳤습니다.
  - 동시 작업 중 한 대화의 상태 조회가 실패하면 이미 끝난 다른 대화의 브라우저 요청까지 닫히지 않던 문제를 고쳤습니다.
  - 빈 줄이나 코드 블록이 사이에 낀 번호 목록이 항목마다 1번으로 표시되던 문제와, `ArtifactEmbed`의 인라인 이미지(`data:image/png|jpeg|webp|gif`)가 표시 전에 제거되던 문제를 고쳤습니다.
  - WSL 프로필 + OpenCode v2에서 interop 보호 래퍼가 v2가 읽지 않는 `mcp.browser`에 적용되던 문제를 고쳤습니다. 이제 `mcp.servers.browser`에 적용합니다.
  - OpenCode v2 세션 목록에서 **더 보기**로 불러온 세션이 다음 새로고침 때 사라지던 문제를 고쳤습니다(불러온 페이지 수만큼 다시 읽음).
  - `browser_wait`의 `text`/`textGone` 조건이 DOM 변경마다 페이지 전체 텍스트를 다시 읽던 것을, 읽기 비용이 큰 페이지에서는 읽기 간격을 두도록 바꿨습니다(읽기 비용이 4ms 미만인 일반 페이지는 종전처럼 즉시 판정).
  - 브라우저 연결이 끊겼다가 다시 붙은 뒤 또 끊기면, 첫 끊김의 타이머가 45초 유예 없이 진행 중 작업을 회수하던 문제를 고쳤습니다.
  - 실행 여부를 알 수 없는 동작의 결과가 출력 한도로 생략될 때 "The action ran"으로 안내하던 문구를 "may have run"으로 고쳤습니다.
  - CI의 Clippy가 경고를 실패로 처리합니다(`-D warnings`). 테스트 전용 의존성 `ws`를 8.23.0으로 올렸습니다.

## [0.7.0] - 2026-12-06

OpenCode v2(`v2.4.5` 실측 기준)를 자동 감지 듀얼 어댑터로 전면 지원하며, v2의 리치 이벤트 스트림을 활용한 사이드 패널 UX 고도화와 `Form` ↔ A2UI 통합을 추가했습니다. 기존 OpenCode v1(1.18~1.19) 호환성은 그대로 유지됩니다.

- **OpenCode v1/v2 자동 감지 코어 (Bridge · Installer · Extension):**
  - **Bridge:** `/api/info` + `/openapi.json` (v2)과 `/global/health` + `/doc` (v1)을 자동 판별하고 `RuntimeInfo`에 `apiVersion`·`capabilities`를 노출합니다. v2에서는 `--pure`를 생략하고 `opencode --server <url> <dir>` attach 명령과 `mcp.servers.browser`(`disabled: false`) 오버레이를 생성하며, `/api/mcp` 배열·`/api/session/active` 맵을 파싱합니다.
  - **Windows 설치 마법사 및 PowerShell:** 감지한 OpenCode 버전(v1/v2)에 따라 `mcp.browser` 또는 `mcp.servers.browser`를 자동으로 병합·제거합니다(기존 설치 경로 호환성 정책 유지).
  - **Chrome Extension (`AgentClient`):** `OpenCodeV1Adapter`와 `OpenCodeV2Adapter`를 통합해 `/api/*`, `location[directory]`, 커서 페이지네이션, `/api/event` SSE, `/openapi.json` 기능 감지, 전용 `/model`·`/agent` 전환, `instructions/entries`(+ `synthetic` 폴백)을 자동 선택합니다.
- **v2 리치 이벤트 UX & Durable Session Log:**
  - **Durable Session Log (`/api/experimental/session/:id/log?after=seq&follow=true`):** 시퀀스 기반 무손실 재연결을 지원하고 정상 동기화 중 2초 폴링을 억제하며, 미지원 환경에서는 기존 `/api/event` + `resync`로 안전 폴백합니다.
  - **`LiveActivityDock` v2 정밀 시각화:** 첫 토큰 응답 시간(TTFT), `tool.input.delta` 인자 준비 미리보기, `tool.progress` 진행 바, `compaction` 라이브 요약 미리보기, 실행 중 도구의 `[백그라운드로 보내기]`(`POST /background`)를 제공합니다.
  - **실행 중 `Steer` / `Queue` 인박스 UI:** v2 응답 중에도 입력란에서 `즉시(Steer)` / `대기(Queue)` 모드로 후속 지시를 보내고 대기 칩의 전달 모드 전환·취소가 가능합니다.
  - **백그라운드 `Job` 트레이, 3단계 `Revert` 미리보기, 작업 공간 배지·권한·사용 한도:** 백그라운드 작업 칩(하위 세션 바로가기·취소), 파일 변경 목록이 포함된 3단계 `Revert` 스테이징 배너(`stage`/`commit`/`clear`), 작업 공간 상단 Git 브랜치/변경 수 배지(`Vcs.Branch`), **작업 도구**의 저장된 권한 규칙(`permission/saved`) 관리 및 워크스페이스 사용 한도(`usage/limits`)·아티팩트(`artifacts`) 보기를 추가했습니다.
- **A2UI v2 심화 통합 및 `Form` 통합 렌더러:**
  - OpenCode v2 `Form` API 6종 필드(`string[email/uri/date/date-time/options/custom]`, `number`, `integer`, `boolean`, `multiselect[minItems/maxItems/custom]`, `external` HTTP(S) 보안 가드)와 `when` 조건부 표시 엔진을 A2UI 라이트 DOM 디자인 시스템으로 통합(`FormCard.tsx`)했습니다.
  - A2UI 토글 전환 시 v2 `instructions/entries/agent-browser-a2ui`를 즉시 동기화하고, v2 스킬은 파일 첨부 우회 대신 네이티브 스킬 활성화(`POST /api/experimental/session/:id/skill`)를 사용합니다.
  - v2 A2UI 카드 버튼 클릭 시 `metadata: { source: "a2ui", ... }`와 함께 회신(실행 중 기본 `steer`)하며 채팅에 접이식 **A2UI 액션 칩**으로 표시합니다.
  - 선별 커스텀 A2UI 위젯 3종(`DiffPreview`, `ArtifactEmbed`, `StepList`)을 추가하고 `SKILL.md`에 문서화했습니다(무료 모델 안정성을 위해 기본 시스템 프롬프트는 경량 유지).

## [0.6.2] - 2026-11-27

실제 LLM 라이브 검증(`opencode/deepseek-v4.1-flash-free`)에서 발견된 A2UI 폼 입력 바인딩 누락 문제를 보완한 패치입니다.

- **A2UI 폼 입력 자동 바인딩 및 입력 안정화:**
  - LLM이 `TextField`/`ChoicePicker`/`CheckBox`/`Slider`/`DateTimeInput`의 `value`에 `{"@path": ...}` 대신 정적 리터럴(`""`, `["query"]` 등)을 출력하더라도, `parser.ts`가 버튼/표 액션 `context`의 미연결 `@path`(또는 `/_form/<id>`)와 `dataModel` 초기값을 자동 연결해 사용자 입력이 항상 동작하고 제출 페이로드에 반영되도록 개선했습니다.
  - 버튼 `action.event.context`가 비어 있는 폼에서는 자동 연결된 입력 필드를 제출 컨텍스트에 자동으로 포함합니다.
  - `SafeTextFieldComponent`에 로컬 상태 폴백을 추가해 바인딩이 없는 `TextField`에서도 키 입력이 무시되지 않도록 보강했습니다.

## [0.6.1] - 2026-11-27

실사용 중 보고된 A2UI `Validation` 렌더링 실패 문제와 `v0.6.0` 상세 코드 리뷰 항목을 모두 해결한 핫픽스입니다.

- **A2UI LLM 호환성 대폭 개선 (`Validation` 오류 해소):**
  - LLM이 자주 출력하는 `Card`의 `children`/`title` 사용(단일 `child` + `Column` 래퍼로 자동 변환), 중첩 인라인 컴포넌트 트리(평탄화), `children: { explicitList }` v0.8 구문, 하이픈 포함 컴포넌트 ID(`stat-1` 등 → UAX #31 식별자로 일관 치환), `Button.label` 단축 구문, `Text.variant: "h1"~"h3"`(Markdown 제목 변환), `Row`/`Column`의 CSS 여분 속성(`gap`/`padding`/`alignment` 등), `DataTable` 객체 배열 행, `TextField`/`CheckBox`/`Slider` 필수 기본값 누락, `version: "v1.0"` 등을 `parser.ts`에서 자동 정규화합니다.
  - 시스템 프롬프트(`A2UI_SYSTEM_PROMPT`)와 `SKILL.md`에 v1.0 필수 규칙과 최소 완성 예시를 명시해 첫 응답부터 정확한 구조를 생성하도록 개선했습니다.
  - 일부 컴포넌트가 스키마 검증에 실패해도 전체 카드가 원문 폴백으로 무너지지 않도록 유효 컴포넌트 격리 복구와 에러 바운더리 키 리셋을 적용했습니다.
- **A2UI 보안 강화 (원격 이미지 유출 차단·피싱 방지·DoS 완화):**
  - `Image` 컴포넌트를 커스텀 안전 컴포넌트(`SafeImageComponent`)로 교체해 원격 `http(s)` 이미지 URL을 `<img>`로 자동 로드하지 않고 클릭 가능한 안전 링크로만 표시하며, 인라인 래스터 이미지(`data:image/(png|jpeg|webp|gif);base64`)만 확대 미리보기(`ImagePreview`)로 렌더링합니다. `data:image/svg+xml`은 차단합니다.
  - `TextField` 컴포넌트를 라이트 DOM 안전 컴포넌트(`SafeTextFieldComponent`)로 교체하고 v0.9 카탈로그(`safeV09Catalog`)에서도 `Video`/`AudioPlayer`를 제거·`Image`/`TextField`를 교체해, 동적 바인딩이나 v0.9 별칭(`usageHint`/`textFieldType`/`type`)을 통한 비밀번호 입력 우회를 원천 차단했습니다.
  - `parser.ts`에서 Zod 검증 이전에 표 열(30개)·행(200행), KeyValue 항목(50개), 하위 컴포넌트(100개) 수 상한을 강제해 과대 컬렉션 검증 메모리 소모 위험을 완화했습니다.
- **A2UI 렌더링·액션 정확도 및 React 19 안정성:**
  - `MessageProcessor` 생성·정리를 `useEffect` 내부로 이동해 React 19 동시성·StrictMode 환경에서 프로세서 누수를 방지했습니다.
  - `onA2uiAction`이 `"sent" | "drafted" | "blocked"` 결과를 반환하도록 연결해, 차단되거나 입력란에 임시 채워진 액션이 `전송됨`으로 오표시되지 않도록 수정했습니다.
  - `DataTable`의 `onSelectAction.event.context` 내 `{"@path": "..."}` 동적 바인딩을 데이터 모델에서 해석하도록 수정했습니다.
  - LLM이 최상위 컴포넌트 ID를 `"root"`가 아닌 단일 ID로 출력한 경우 `"root"`로 자동 정규화하고, 렌더링 가능한 `"root"`가 없는 서피스는 빈 상자 대신 원문 폴백으로 표시합니다.
  - 들여쓰기된 ```` ```a2ui ```` 펜스 블록도 정상 파싱되도록 `SafeMarkdown`을 보완했습니다.
- **리치 뷰어 및 실시간 상태 독 UX:**
  - `InteractiveTable`에서 검색 필터가 적용된 상태의 선택 건수·CSV/Markdown 내보내기·액션 전달을 현재 표시된 행으로 한정하고, 헤더 전체 선택 체크박스 및 행 축소 시 만료 인덱스 정리를 추가했습니다.
  - `ImagePreview` 라이트박스가 `Escape` 키 전파를 캡처 단계에서 차단하고 닫힐 때 원래 썸네일 버튼으로 포커스를 복원합니다.
  - `LiveActivityDock`에서 세션 전환 시 할 일 펼침 상태를 초기화하고, 첫 응답 대기(`waiting`) 단계부터 경과 시간을 표시하며, 문서가 숨겨진 동안(`document.hidden`) 불필요한 1초 타이머 갱신을 생략합니다.

## [0.6.0] - 2026-11-26

사이드 패널 UI/UX를 전면 고도화하고 공식 `@a2ui/react` SDK 기반의 생성형 UI 카드를 도입했습니다.

- **AI-ful 사이드 패널 리디자인 및 실시간 작업 상태 시각화:**
  - Catppuccin 4개 테마(Latte·Frappé·Macchiato·Mocha)에 AI 악센트·서피스 토큰(`--ai`, `--ai-surface`, `--accent-soft`, `--warning`)을 추가하고 전 조합 WCAG 4.5:1 대비를 유지하면서 세그먼트 탭, 인라인 SVG 아이콘, 플로팅 카드형 컴포저, 스파클 브랜드 마크, 컨텍스트 사용량 미니 게이지를 적용했습니다.
  - 입력란 바로 위에 **실시간 작업 상태 독(`LiveActivityDock`)**을 추가해 현재 실행 단계(추론·도구 실행·재시도·직접 조작 대기), 경과 시간, 작업 탭 바로가기, 접이식 실시간 할 일(`todo.updated`) 진행 바를 표시합니다.
  - 연속 도구 호출을 세로 스텝 레일로 묶고 상태 아이콘·배지를 추가했으며, 추론 과정(`reasoning`) 카드에 소요 시간과 접힌 상태 한 줄 미리보기를 표시합니다.
- **리치 결과 뷰어:**
  - `browser_extract` 표 결과를 정렬(숫자·한국어 통화/단위 인식)·검색·CSV/Markdown 내보내기가 가능한 인터랙티브 표(`InteractiveTable`)로 표시합니다.
  - `browser_batch` 도구 카드에 1~6단계 실행 목록 미리보기를 추가하고, 첨부 이미지·스크린샷에 클릭 확대 라이트박스(`ImagePreview`)를 제공합니다.
- **공식 `@a2ui/react` 생성형 UI 및 브라우저 전용 커스텀 카탈로그:**
  - 공식 `@a2ui/react@0.16.1` + `@a2ui/web_core@0.16.1` + `zod@3.25.76`을 번들링해 어시스턴트 응답의 ```` ```a2ui ````(JSON / JSONL) 블록을 스트리밍 시머 스켈레톤과 함께 인터랙티브 카드로 렌더링합니다.
  - 표준 A2UI v1.0/v0.9 카탈로그에 더해 브라우저 에이전트 전용 커스텀 위젯(`StatCard`, `Badge`, `KeyValue`, `DataTable`, `TabLink`, `ProgressBar`)을 제공합니다.
  - 카드의 버튼 클릭·폼 제출·표 선택 액션을 현재 OpenCode v1 세션 메시지로 자동 회신하고, **작업 도구 → A2UI 생성형 카드**에서 활성/비활성 전환과 재사용 가능한 `SKILL.md` 복사·내보내기를 지원합니다.
  - 웹페이지 프롬프트 인젝션으로 인한 피싱을 막기 위해 `TextField`의 비밀번호(`obscured`) 입력 차단, 비 HTTP(S) URL 제거, 컴포넌트 수 상한, “AI 생성 UI” 배지 및 원문 폴백을 적용했습니다.

## [0.5.5] - 2026-11-24

`v0.5.4` 최종 코드 리뷰에서 발견된 항목들을 수정한 핫픽스입니다.

- **Side Panel · UI 안정성 및 성능:**
  - `SafeMarkdown` 인라인 링크 정규식의 중첩 수량자(ReDoS)를 제거해 긴 URL을 스트리밍하는 도중 UI가 멈추는 문제를 수정하고, 이스케이프된 기울임체(`\*`) 처리를 바로잡았습니다.
  - 어시스턴트 `MessageCard`의 `onRetry` 콜백을 안정화해 키 입력·스트리밍 중 과거 카드 전체가 불필요하게 리렌더링되던 회귀를 복구했습니다.
  - 320px 좁은 패널의 `.composer-selectors` 미디어 쿼리 우선순위와 Options 모바일 하단 여백을 바로잡고, 프로필 삭제·전환·언마운트 시 SSE 델타 rAF 버퍼가 남지 않도록 정리했습니다.
- **Rust Bridge:**
  - 이전 턴이 패널 `request.end`로 종료된 뒤 이어지는 id-less `browser_pointer` 호출이 최신 오퍼레이션 레인을 유지하도록 수정했습니다.
  - `runtime.json` 읽기 캐시가 동일 파일 핸들에서 메타데이터와 본문을 함께 읽어 동시 교체 시 TOCTOU 레이스를 방지하도록 개선했습니다.
  - 사전 인증 WebSocket 프레임 버퍼를 64 KiB로 제한하고, `operation.pause`/`resume`의 빈 `clientId` 검증 및 페어링 코드 상수 시간 비교를 보강했습니다.
- **Extension Core:**
  - open Shadow DOM 행·카드에서 `browser_snapshot { query }` 단축 경로가 Shadow 내부 텍스트를 놓치던 문제와, ARIA `[role="table"]`/`[role="grid"]` 스냅샷 `ref` 발급 누락 및 호스트 Shadow DOM 내부 행 추출을 보완했습니다.
  - `overflow-x: hidden` 문서에서의 가로 스크롤 폴백, `urlWait`의 Bridge 응답 마감 반영, `<select multiple>` 선택 목록 상한, `dedupe` 쓰기 실패 시 캐시 무효화를 적용했습니다.
- **설치 관리자 · 스크립트:**
  - `setup.ps1`·`uninstall.ps1` `finally` 정리를 개별 `try/catch`로 보호해 일시적 파일 잠금이 락 해제나 제거 후처리를 막지 않도록 수정하고, `Start-OwnedBridge`의 트랜잭션 전달과 root→leaf reparse point 검사를 통일했습니다.
  - `AgentBrowser-Setup.exe` 창을 좁게 리사이즈할 때 페이지 패널 최소 폭을 유지해 가로 스크롤로 모든 컨트롤이 유지되도록 하고, `DetectExtension`의 창 닫힘 가드와 `NativeIO`/`Discovery` 예외 처리를 보강했습니다.

## [0.5.4] - 2026-11-24

전체 코드베이스 리뷰 결과를 반영해 안정성·성능·브라우저 제어·UI/접근성·설치 마법사 UX를 전반적으로 개선했습니다.

- **안정성·신뢰성:**
  - 설치·업데이트·제거 시 임시 파일이 기존 설치를 덮어쓰거나 삭제 실패로 남지 않도록 처리하고, `uninstall.ps1`에서 시작 오류를 복구할 때 외부 서버를 건드리지 않도록 보강했습니다.
  - Bridge 인증 전 메시지 크기 제한(16 KiB)을 적용하고, HTTP 응답·SSE 스트림·런타임 확인의 경계 조건과 오류 보고를 보강했습니다.
  - Extension의 WebSocket 재연결·SSE 스트림·요청 정리·세션 전환 경합 조건을 정리했습니다.
- **성능 최적화:**
  - DOM 스냅샷 수집·텍스트 추출·가시성 판정 핫패스의 중복 `getComputedStyle`/레이아웃 조회를 줄이고, 큰 페이지의 문자 예산 처리 효율을 개선했습니다.
  - Side Panel 메시지 스트리밍과 목록 렌더링의 불필요한 재계산을 줄였습니다.
- **브라우저 제어 개선:**
  - `browser_scroll`에 가로 방향(`left`/`right`)과 open Shadow DOM 스크롤 컨테이너 탐색을 추가했습니다.
  - `browser_extract`가 ARIA `[role="table"]`/`[role="grid"]` 및 `<thead><td>` 표를 추출하고, open Shadow DOM 내부 표·포커스·행 문맥을 지원합니다.
  - `browser_select`가 `<select multiple>`의 `checked:false` 개별 해제와 선택된 전체 값 보고를 지원합니다.
  - `runtime` 진단에서 `/doc` 비-2xx 응답 상태를 명확히 알립니다.
- **Side Panel · 설정 UI & 설치 마법사 UX:**
  - Side Panel과 확장 설정 화면의 시각 계층·여백·다크/라이트 대비·키보드 탐색·스크린리더 레이블·긴 텍스트 줄바꿈을 다듬었습니다.
  - Windows 설치 마법사(`AgentBrowser-Setup.exe`)의 창 크기 조절, 고DPI(10pt–20pt) 대응, 고급 설정 대화상자 하단 고정 버튼, 완료 화면 액션 배치를 개선해 좁은 화면과 높은 배율에서도 글자 잘림·겹침 없이 표시됩니다.
- **코드 정리·모듈화:**
  - Rust workspace Clippy 경고를 모두 해소하고, 대형 파일(`router.rs`, `runtime/mod.rs`, `SetupForm.cs`, `handlers.ts`)을 책임별 모듈로 분리했습니다.

## [0.5.1] - 2026-11-19

- 새 도구 `browser_batch`: 같은 페이지의 입력·선택·클릭·키 입력을 최대 6단계까지 한 번의 호출로 실행합니다. 각 단계는 따로 부를 때와 같은 검사를 거치고, 실패·페이지 변경·새 탭·대화상자에서 멈춘 뒤 어디까지 했는지 알려 줍니다. 모델이 생각하는 횟수가 줄어 실측에서 작업 시간이 약 20% 줄었습니다.

## [0.5.0] - 2026-11-19

- 한 대화가 브라우저 작업을 하는 동안 다른 대화에서도 지시를 보낼 수 있습니다. 동시에 4개까지, 작업마다 서로 다른 탭을 씁니다. 설정 **동시 작업**(기본 켬)으로 끌 수 있습니다.
- 각 대화에는 그 대화의 작업만 표시되고 **응답 중단**은 그 대화의 작업만 멈춥니다. 맨 위 **중단**은 모든 작업을 멈춥니다.
- 작업 표시·아이콘·탭 그룹·신뢰 입력·대화상자·화면 캡처가 작업별로 관리됩니다. 다운로드 후보는 작업이 하나일 때만 기록합니다(Chrome이 어떤 탭의 다운로드인지 알려 주지 않기 때문).
- 상태에 `operations`(진행 중인 모든 작업)가 추가됐습니다. `operation`은 가장 오래된 작업으로 유지됩니다.
- CLI에서 시작한 작업, 동시 작업을 끈 요청, 이전 버전 확장은 지금처럼 한 번에 하나입니다.

## [0.4.5] - 2026-11-19

- 패널 보내기 버튼 옆의 **대상**에서 요청이 다룰 탭을 고를 수 있습니다. 주소창·도구 모음이 없는 팝업 창의 탭도 목록에 나옵니다. 기본값 **자동**은 지금처럼 보내는 순간 보고 있는 탭입니다. 고른 탭을 쓸 수 없게 되면 다른 탭으로 넘어가지 않고 보내지 않습니다.
- **현재 탭**·**선택 영역** 첨부는 진행 중인 작업이 없을 때 고른 대상 탭을 읽습니다.
- `browser_tabs windows`가 팝업형 창도 돌려줍니다(`type`으로 구분).

## [0.4.4] - 2026-11-19

- 설치: 파일은 쓸 수 있지만 권한 변경은 금지된 폴더(조직의 보안 폴더 등)에 설치·업데이트·제거가 되지 않던 문제를 수정했습니다. 마법사는 `권한이 없는 작업을 수행하려고 했습니다`, 스크립트는 `경로에 대한 액세스가 거부되었습니다`로 멈췄습니다. 이제 권한을 좁힐 수 없는 폴더에서는 그 위치의 권한을 그대로 두고 진행합니다.

## [0.4.3] - 2026-11-16

- 설치 마법사의 시작 화면과 OpenCode 설정 단계에서 입력란 왼쪽 두세 글자가 라벨에 가려지던 문제를 수정했습니다(`설치`가 `치`로, 경로의 앞부분이 잘려 보이던 문제).
- Bridge가 종료됐다가 MCP 프록시나 `start` 명령으로 다시 떠 있으면 업데이트·제거·연결 설정이 `Bridge PID does not belong to this startup` 등으로 막히던 문제를 수정했습니다. 설치 관리자(GUI와 스크립트)가 이 설치의 Bridge임을 확인하고 이어서 처리합니다.
- 마법사가 Bridge 시작 실패를 한국어로 안내하고, 확장 추가 화면에서 실패한 시작을 계속 반복하지 않습니다. 이전 버전이 남긴 설치 exe 유지보수 복사본을 정리합니다.
- 브라우저 조작:
  - 재사용된 행의 옛 ref가 다른 레코드에서 실행되던 경우를 막았습니다(버튼이 `p`·`span`으로 감싸였거나 카드가 큰 경우).
  - `browser_select`는 `<select>`에 `option`이 없으면 오류를 냅니다(빈 항목을 고르고 성공으로 보고하던 문제).
  - `browser_scroll`은 실제로 스크롤되는 영역을 움직이고 `moved`·`target`을 알립니다.
  - 클릭은 포인터 아래의 요소에 전달되고, 고정 머리글·바닥글에 가려진 대상은 가운데로 다시 스크롤합니다. 아무 변화가 없던 클릭·hover에는 `noEffect`가 붙습니다.
  - 페이지가 대화상자 때문에 멈추면 그 가능성을 알리는 오류를 약 10초 만에 돌려줍니다. `browser_wait`과 동작 뒤 자동 snapshot도 Bridge가 기다림을 끝내기 전에 이 안내를 받고, 대화상자가 이미 열린 페이지에는 클릭을 보내지 않습니다.
  - contenteditable에서 Enter 키가 전달되고, 대기 텍스트는 대소문자·공백을 구분하지 않습니다.
  - 신뢰 입력을 켠 상태에서 클릭 뒤 페이지가 스크립트로 연 창이 작업에 들어옵니다. 이전에는 에이전트 자신의 클릭을 사용자 입력으로 보고 그 창을 경고로만 알렸습니다.
- OpenCode 시작 실패 메시지에 마지막으로 실패한 확인 항목이 붙습니다. 삭제된 WSL 배포판의 실행 환경을 중지·삭제할 수 있습니다. 업데이트·제거가 실행 환경을 다시 시작할 때의 제한 시간을 늘렸고, 다른 작업이 프로필을 쓰는 중이면 잠시 기다립니다. `serve.log`가 실행 중에도 5 MiB를 넘지 않습니다.
- 설치: `\\?\`로 시작하는 경로로 보고되는 프로세스(콘솔 호스트 등)가 하나라도 떠 있으면 업데이트가 쓰이지 않는 이전 `app\<버전>` 실행 파일을 지우지 못하던 문제를 수정했습니다. GUI와 스크립트 모두 그런 프로세스를 일반 경로로 읽습니다.
- 테스트 도구 의존성(vitest, undici)을 올렸습니다. 배포되는 확장에는 영향이 없습니다.

## [0.4.2] - 2026-11-15

설치 마법사를 짧고 알아보기 쉽게 고쳤습니다.

- 설치·업데이트 뒤와 **기존 설치의 연결 설정**은 남은 단계부터 엽니다. 이미 페어링했고 기본 실행 환경을 저장한 설치는 Chrome·OpenCode 단계를 다시 지나지 않고 **설정 완료** 점검 화면이 바로 열립니다.
- 확장을 추가하면 **Chrome 연결** 단계로 자동으로 넘어가고, 그 단계가 열리면 6자리 코드가 바로 표시됩니다. 새 코드는 **코드 다시 받기**로 받습니다. **뒤로**로 돌아온 화면은 자동으로 넘어가지 않습니다.
- 창 위쪽에 `설치 › 확장 추가 › Chrome 연결 › OpenCode › 완료` 단계 표시가 생겼습니다. 오류는 ⚠와 붉은 바탕으로 표시됩니다.
- **설정 완료** 화면의 실패한 점검에 **Chrome 연결 단계로**·**OpenCode 설정으로**·**다시 확인** 버튼이 생겼습니다. 페어링은 됐지만 Chrome이 아직 연결되지 않은 경우는 실패로 표시하지 않고 1분 동안 다시 확인합니다.
- 기본 크기 창에서도 모든 페이지에 스크롤 막대가 보이던 문제, 늦게 도착한 진행 문구가 설치 결과·오류 문구를 덮어쓸 수 있던 문제를 수정했습니다.

## [0.4.1] - 2026-11-11

전체 코드 리뷰에서 나온 문제를 고쳤습니다.

- 이모지가 글자 수 제한 경계에 걸리면 도구 응답이 통째로 버려져 타임아웃되던 문제를 수정했습니다. 잘린 글자는 쌍을 유지하고, Bridge도 깨진 응답을 받아들이거나 바로 실패로 알립니다.
- 재부팅 뒤 이전 Bridge의 PID를 다른 프로그램이 쓰고 있으면 Bridge 시작·업데이트·제거가 막히던 문제를 수정했습니다. 그 프로그램은 건드리지 않고 낡은 기록만 정리합니다.
- 패널: 연결 중에 입력한 글이 사라지지 않습니다. 전송 버튼이 "전송 중…"에 멈추지 않습니다. `/new`가 이전 대화의 초안으로 남지 않습니다. OpenCode 서버가 다시 시작되면 패널이 한 번 자동으로 다시 연결하고, 설정에서 서버를 중지하면 대화가 있어도 **다시 시도**를 누를 수 있습니다. 실행 중 대기할 때 전체 대화를 반복해서 내려받지 않습니다.
- 설정: 실행 파일·배포판·사용자 이름의 앞뒤 공백을 지우고, 잘못된 주소·환경변수 JSON을 한국어로 안내합니다.
- 브라우저 조작: 스크롤이 필요한 드래그의 시작점, 표 셀의 줄바꿈·숨은 텍스트, 값이 같은 선택 항목, 클릭 뒤 포커스, iframe 안 포커스에서의 키 입력, 값이 계속 바뀌는 행의 요소 참조, 화면 밖 요소 클릭을 바로잡았습니다. 접속할 수 없는 주소로의 이동은 실패로 알립니다. 새 탭이 30초 안에 로드되지 않아도 작업에 연결됩니다. 고급 모드에서 대화상자가 열린 채 디버거가 분리돼도 페이지를 다시 읽으면 복구됩니다.
- 탭이 매우 많아도 `browser_tabs list`가 들어가는 만큼 목록을 돌려주고 창 번호로 좁히는 방법을 안내합니다. 없는 탭으로 전환을 시도한 뒤 같은 번호의 새 탭을 쓸 수 없던 문제, 탭 전환만으로 "새 스냅샷 필요"가 풀리던 문제를 수정했습니다.
- OpenCode 런타임: `.cmd`로 실행한 서버를 중지하면 자손 프로세스까지 끝냅니다. 바로 종료한 실행 파일은 60초를 기다리지 않고 실패를 알립니다. 재부팅 뒤 남은 기록 때문에 프로필을 고칠 수 없던 문제를 수정했습니다. WSL 확인 대기 시간을 늘렸습니다(5→15초).
- 설치: 업데이트할 때 새 패키지에 없는 이전 확장 파일과, 현재·직전 버전이 아니고 쓰이지 않는 이전 `app\<버전>` 실행 파일을 지웁니다. 사용자가 고친 파일과 사용 중인 파일은 남깁니다. 직접 복사한 MCP 설정이 두 버전 이전의 실행 파일을 가리키면 새 경로로 바꿔야 합니다. 설치 마법사는 같은 실행 환경 프로필을 다시 만들지 않고, WSL 후보를 고르면 작업 폴더도 함께 바꿉니다.

## [0.4.0] - 2026-11-01

- 메시지 입력창을 줄였습니다. 모델·추론 옵션·에이전트를 입력란 아래 한 줄에서 고르고, 모델 검색·즐겨찾기는 ☆로 엽니다. 실행 환경 이름(▾)을 누르면 실행 설정이 열립니다. 짧은 패널에서도 메시지 영역과 보내기 버튼이 보입니다(400×640에서 메시지 영역 12→263px).
- 빈 대화 화면이 페어링 필요·Bridge 끊김·실행 환경 없음·준비 중·준비 실패를 구분해 설명하고 다음 행동 버튼(설정에서 페어링, 다시 연결, 실행 환경 추가, 다시 시도)을 보입니다. 준비된 빈 대화에는 입력란만 채우는 예시 요청이 있습니다.
- 알려진 Bridge·OpenCode·네트워크 오류를 한국어 설명과 다음 행동으로 표시하고 원문은 접어 둡니다. Bridge가 다시 연결되면 끊긴 동안 생긴 연결 오류를 지웁니다.
- 도구 이름과 작업 기록 결과를 한국어로 보입니다. 도구 카드 본문은 펼칠 때만 그리고, 최소 글자 크기를 11px로 올렸습니다. 상단 중단 버튼은 브라우저 작업 중에만 보입니다.
- 복사 버튼이 완료·실패를 표시하고, 되돌리기는 메시지 안에서 확인합니다. @현재탭·선택영역이 16,000자에서 잘리면 알립니다.
- 입력 중인 초안(20,000자 이하 텍스트)은 패널을 닫았다 열어도 남고 보내면 지워집니다. 첨부는 열린 패널 안에서만 유지합니다.
- 설정 화면은 연결되어 있거나 연결 중이면 페어링 입력을 접습니다. Bridge가 꺼져 있으면 `start-bridge.cmd` 시작 안내와 **다시 연결**을 보입니다. 빈 프로필 ID는 자동으로 만들고, 연결 진단은 항목별 목록으로 보입니다.

## [0.3.1] - 2026-10-28

- 신뢰 입력 도중 웹페이지 대화상자가 열리면 Ctrl·Enter 등의 키 해제를 빠뜨리던 문제를 수정했습니다. 남은 키 누르기·다음 클릭·드래그를 자동으로 이어 보내지 않고 불완전한 실행을 알립니다.
- 마우스·Space 해제가 추가 클릭이나 드롭을 일으킬 수 있거나 해제를 확인할 수 없으면 해당 페이지의 자동 조작을 중지합니다. 브라우저 탭의 안내에 따라 페이지를 직접 확인·저장한 뒤 새로고침하면 계속할 수 있습니다. 페이지를 자동 새로고침하거나 같은 입력을 재시도하지 않습니다.
- 설정 변경·새 작업·확장 워커 재시작으로 불확실한 입력 상태가 사라진 것처럼 처리하지 않습니다. 대화상자 응답과 읽기·중단은 계속 사용할 수 있습니다.

## [0.3.0] - 2026-10-28

- 모델·에이전트·추론 옵션을 메시지 입력창에서 선택합니다. 모델 검색·즐겨찾기와 이미지 입력 지원 표시를 함께 제공합니다.
- Chrome 125 이상에서 선택적으로 고급 브라우저 기능을 사용할 수 있습니다. 신뢰 입력을 켜면 텍스트·교차 출처 프레임 입력, 전체·영역 캡처와 화면 좌표 조작을 지원합니다.
- 좌표 조작은 현재 요청의 실제 모델이 이미지와 도구 호출을 지원할 때만 허용합니다. 캡처를 한 번 사용하거나 화면·작업 대상이 바뀌면 다시 캡처해야 합니다.
- 웹페이지 confirm·prompt를 명시적으로 응답하고, 대화상자로 입력이 멈춘 상태를 패널에서 확인합니다. 응답 유실 뒤 입력을 자동 반복하지 않습니다.
- 다운로드 선택 권한을 허용하면 현재 작업의 후보를 확인하고 패널에서 해당 파일을 연결해 완료 상태를 조회할 수 있습니다. 파일 내용은 읽지 않습니다.
- 기존 기능은 Chrome 116 이상에서 유지합니다. 고급 기능은 기본 꺼짐이며 별도 모델로 자동 위임하지 않습니다.

## [0.2.2] - 2026-10-23

- 중단한 요청이 신뢰 입력 응답을 기다리다가 일반 클릭·키·드래그로 다시 실행되던 문제를 수정했습니다. 신뢰 입력의 응답이 유실되거나 CDP 결과를 확인할 수 없으면 같은 입력을 반복하지 않습니다.
- 같은 DOM이 다른 주문·레코드로 재사용되면 이전 참조를 거부합니다. open Shadow DOM·슬롯, 포커스 이후의 대상 변경, 키 이벤트 중 바뀐 링크·폼·기본 제출 버튼도 확인합니다.
- 일반 DOM 클릭 중 레코드 키가 없는 주변 텍스트가 바뀌면, 피드백인지 대상 교체인지 판단할 수 없어 후속 클릭을 중단합니다. 명시적인 레코드 키가 유지되거나 상태 영역만 바뀌면 정상 입력을 유지합니다. 중단 후에는 새 스냅샷으로 실제 결과를 확인해야 합니다.
- 입력 이벤트 뒤 앱이 값을 원복하면 성공으로 확인하지 않습니다. 접근 이름·Shadow DOM 레이블·ARIA-disabled와 검색 결과의 행 문맥을 보강하고 큰 페이지 검색의 중복 계산을 줄였습니다.
- 클릭·키 입력의 `waitFor`로 원하는 텍스트·URL 상태까지 한 번에 기다릴 수 있습니다. `browser_wait`는 여러 조건의 동시 충족을 지원하고, 명시적인 드래그 완료 조건에는 불필요한 고정 대기를 적용하지 않습니다.
- PowerShell 제거 시 사용자 주석이 남은 설정 파일을 보존합니다. 소유한 browser MCP 등록만 제거하며 다른 설정과 관리 경로의 기존 권한 정책을 유지합니다.

## [0.2.1] - 2026-10-22

- Bridge가 꺼진 상태에서 시작 요청 두 개가 겹치면 설치·시작 확인이 실패하고, Bridge를 직접 끄기 전까지 계속 실패하던 문제를 수정했습니다. 포트를 차지한 Bridge만 PID 기록을 남기고, 종료할 때도 자기 기록만 지웁니다.

## [0.2.0] - 2026-10-18

- 업로드 뒤 페이지가 바뀌면 결과에 새 화면을 붙이고, 업로드가 페이지를 이동시켜도 "실행 여부를 알 수 없음" 대신 이동으로 알립니다.
- 같은 이름의 파일 두 개를 첨부해도 둘 다 올릴 수 있습니다(두 번째는 "a (2).png").
- 카드 안의 링크를 끌어도 카드 자체가 끌리고, 끌어다 놓기 결과에 놓기 성공 여부가 나옵니다. 신뢰 입력에서 Shift+Esc 같은 브라우저 단축키를 보내지 않습니다.
- 무료 모델이 빈 값(null)으로 보낸 선택 항목을 생략으로 처리합니다. 작업 기록에 클릭 방식·키 조합·업로드 파일 이름이 나옵니다.
- 스냅샷 검색이 행의 스크립트 글자에 걸리지 않고, 칸이 나뉜 글자(예: "A" "1002")도 찾습니다. 다음 쪽을 읽어도 "일치 없음"으로 바뀌지 않습니다.
- 확장이 다시 시작돼도 직접 묶은 탭 그룹을 풀 수 있고, 탭 묶음 허용·취소가 바로 적용됩니다. 같은 주소로 다시 읽힌 비활성 탭의 캡처는 버립니다.
- 외부 서버 프로필을 다른 실행 방식으로 바꾸면 이전 비밀번호를 지웠다고 알립니다. 설치 마법사의 [배포판 켜고 찾기]가 칸이 비어 있을 때 이미 실행 중인 배포판을 다시 켜지 않습니다.
- OpenCode 1.19.3에서도 동작을 확인했습니다(WSL 실행 환경).
- 에이전트가 더블 클릭, 오른쪽 클릭, 마우스 올리기(펼침 메뉴), 끌어다 놓기(목록 순서 바꾸기, 드롭 영역)를 할 수 있습니다.
- Control+A·Delete·Home·End·좌우 화살표 같은 편집 키와 키 조합을 보낼 수 있습니다. 신뢰 입력에서도 붙여넣기·탭 닫기 같은 브라우저 단축키는 실제 입력으로 보내지 않습니다.
- 메시지에 첨부한 파일을 에이전트가 웹사이트의 파일 선택 칸에 올릴 수 있습니다. 그 요청에 첨부한 파일만 쓰고, 요청이 끝나면 쓸 수 없습니다.
- 설정에 **신뢰 입력 사용(디버거)**을 추가했습니다(기본 꺼짐). 켜면 일반 클릭을 무시하는 사이트에서도 클릭·키 입력이 동작하고, 작업 중 뜬 알림창은 확인·확인창은 취소한 뒤 알려 주며, 비활성 탭도 캡처합니다. 이를 위해 확장에 Chrome 디버거 권한이 추가되었습니다. Chrome이 이 권한을 선택 권한으로 허용하지 않기 때문이며, 설정에서 켜기 전에는 사용하지 않습니다.
- 설정에서 허용하면 작업 중인 탭을 "AgentBrowser" 탭 그룹으로 묶습니다.
- 설치 마법사의 [배포판 켜고 찾기]가 칸이 비어 있으면 찾은 배포판을 켜고, 꺼진 배포판 안내를 항상 보여 줍니다. 긴 오류·점검 문구는 스크롤해 끝까지 읽을 수 있습니다.
- 잠시 넘겨받은 동안 페이지를 이동해도 작업 탭 표시가 바로 다시 나타납니다.
- 외부 서버의 인증 사용자만 바꿔도 이전 비밀번호가 지워진다는 안내를 보여 줍니다.
- 새 탭을 여는 클릭이 1초 더 기다리지 않습니다.
- 확장 아이콘에 작업 상태를 표시합니다: ● 작업 중, ! 에이전트가 응답을 기다림(패널이 닫혀 있어도), ‖ 사용자가 조작 중.
- 에이전트가 작업 중인 탭에 테두리를 두르고, 클릭하는 대상을 잠깐 강조합니다. 페이지 읽기·클릭에는 영향이 없습니다.
- 로그인·캡차처럼 직접 해야 하는 단계를 위해 패널에 [잠시 넘겨받기]/[이어서 진행]을 추가했습니다. 넘겨받은 동안 에이전트는 기다렸다가 페이지를 다시 읽고 이어 갑니다.
- 스냅샷 검색을 추가했습니다. 페이지 전체 대신 원하는 말이 들어간 문장·행·요소만 읽어, 긴 페이지에서도 필요한 버튼을 바로 찾습니다(예: "A-1002"로 그 주문 행의 취소 버튼).
- 클릭·이동 결과에 붙는 화면 정보를 요소 40개로 줄였습니다. 버튼을 품은 카드는 그 버튼으로만 표시합니다.
- 클릭이나 Enter 제출 후 조금 늦게(1초 안) 스크립트로 이동하는 페이지도 이동 성공과 도착 페이지를 돌려줍니다.
- 패널에서 보낸 요청은 에이전트가 요청 ID·작업 ID를 옮겨 적지 않아도 브라우저 도구가 그 요청에 연결됩니다. ID를 빠뜨려 실패하고 다시 시도하던 왕복이 줄어듭니다. 같은 실행 환경·작업 폴더에서 다른 세션(CLI 포함)이 작업 중이거나 외부 서버를 쓰면 기존처럼 ID가 필요합니다.
- 한글이 많은 페이지에서 스냅샷이 OpenCode 출력 한도를 넘어 모델에게 전달되지 않던 문제를 수정했습니다. 결과 크기를 UTF-8 바이트로 제한하고, 넘치면 이어 읽기 방법을 안내합니다.
- 링크를 눌러 페이지가 이동하면 "실행 여부를 알 수 없음"으로 실패하던 문제를 수정했습니다. 이동은 성공으로 보고하고 도착한 페이지를 결과에 담습니다.
- 클릭·Enter·이동·탭 연결 결과에 새 페이지 상태를 함께 담아, 에이전트가 따로 스냅샷을 찍지 않고 다음 동작을 이어 갑니다. 탭 연결과 잘못된 탭 전환 결과에는 열린 탭 목록도 담습니다.
- 페이지 이동 전에 스냅샷을 요구하지 않습니다.
- 아이콘 버튼·이미지 링크의 이름, 포인터로 누르는 카드·행, 펼침·선택 같은 상태, 같은 이름 버튼의 행 맥락을 읽습니다. 요소 참조를 짧게 바꿔 결과 크기를 줄였습니다.
- 가운데가 배지 등에 가려진 버튼, 스타일 label 아래 숨긴 체크박스, 부드러운 스크롤 페이지에서 클릭이 실패하던 문제를 수정했습니다.
- 리치 에디터 입력을 개선하고, 버튼·체크박스에 글자를 채우던 문제를 막았습니다.
- 상태 확인이 한 번 실패했다고 진행 중인 요청이 중단되던 문제를 수정했습니다. 끝난 요청 ID를 다시 쓰면 기다리라고 잘못 안내하던 문구를 고쳤습니다.
- 도구 설명을 줄여 무료 모델의 부담을 낮췄습니다.
- 설치 마법사의 Chrome 연결을 6자리 일회용 코드로 바꿨습니다. [Chrome 확장 페이지 열기]로 확장 페이지를 열고 폴더 경로를 복사하며, 확장이 추가되면 자동으로 알려 줍니다. 토큰 직접 입력은 대체 방법으로 남겼습니다.
- 마법사의 실행 환경 단계를 별도 대화상자 없이 본 화면에서 처리합니다. [저장하고 연결 확인] 한 번으로 기본 실행 환경 저장, OpenCode 시작, 브라우저 도구 연결 확인까지 진행하고, Bridge에 실제로 저장된 목록을 함께 보여 줍니다. 마법사에서 저장했는데 Chrome 설정에 프로필이 없던 문제를 이 흐름으로 해결했습니다.
- 마지막 화면이 Bridge·Chrome 연결·실행 환경·브라우저 도구를 실제로 점검하고, 문제가 있으면 다음 할 일을 알려 줍니다.
- WSL에서 nvm·bun·npm 전역 설치나 로그인 셸 PATH에만 있는 OpenCode도 찾습니다.
- 설치 오류를 한국어 설명과 다음 행동으로 보여 줍니다. 원문 오류도 함께 표시합니다.
- 사이드 패널에서 세션 없이 첫 메시지를 보내면 세션을 자동으로 만들고, 실행 환경이 없으면 [실행 환경 추가] 버튼을 보여 줍니다.
- Bridge가 업데이트되면 확장이 버전 차이를 감지해 자동으로 한 번 새로고침합니다.
- 실행 환경의 주소·종류·사용자를 바꾸면 이전 비밀번호를 새 대상에 보내지 않고 지웁니다. 설정 화면이 이를 알려 줍니다.

## [0.1.11] - 2026-10-14

- GUI와 PowerShell에서 사용자 지정 설치 경로를 막던 소유자 SID·상위 폴더 ACL 검사를 제거했습니다. 조직이 관리하는 로컬 폴더도 Windows가 허용하는 권한으로 설치·업데이트·시작·진단·제거할 수 있습니다. 기존 폴더 권한은 보존하고 새 설치 폴더는 해당 위치의 정책을 상속합니다.
- 설치·업데이트·페어링·제거 안내를 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 형식으로 수정했습니다.
- 설치 GUI를 글꼴 크기에 맞게 확대하고, 작은 화면에서는 본문을 스크롤하면서 하단 버튼을 사용할 수 있도록 수정했습니다. Windows DPI 인식을 켜 확대 화면의 비트맵 흐림을 줄였습니다.
- 개발 지침과 요구사항에 관리 경로 지원 및 소유자·ACL 차단 재도입 금지를 명시했습니다.

## [0.1.10] - 2026-10-14

- 다른 작업이 같은 프로필을 관리하는 동안 상태 조회와 `doctor`가 오류로 실패하던 문제를 수정했습니다. 이 경우 `starting` 상태와 `PROFILE_OPERATION_IN_PROGRESS` 이유로 보고되어 진단이 계속됩니다.
- PowerShell 설치 스크립트가 `mcp.browser` 등록을 제거할 때 그 범위 안의 사용자 주석을 함께 지우던 문제를 수정했습니다. 주석은 부모 개체에 보존됩니다.
- 확장의 요청 취소 표식이 세션 저장소에 계속 쌓이던 문제를 수정해 다른 항목과 같은 10분 뒤 정리합니다. 읽기 전용 조회가 매번 세션을 다시 쓰지 않습니다.
- 다른 Chrome 연결이 같은 요청 ID로 보낸 응답이 대기 중인 명령을 완료할 수 있던 문제를 수정해 요청을 보낸 연결의 응답만 받습니다.

Linux Rust 166 통과 / 1 플랫폼 제외, 확장 401/401, Windows PowerShell 5.1의 diagnostics·jsonc·install 테스트와 Windows Rust 잠금 경합 테스트를 통과했습니다. C# 설치 테스트 공통 fixture 연결, 실제 모델 판단, 이 변경의 실제 Chrome E2E는 미검증입니다.

## [0.1.9] - 2026-10-13

- 한 요청에서 기존 탭과 새 탭을 명시적으로 선택해 오가고 닫을 수 있습니다. 링크·팝업의 현재 탭을 사용자가 닫으면 최근 방문한 살아 있는 탭으로 돌아가 다시 읽은 뒤 작업을 이어갑니다.
- 기존 탭과 빈 탭에서 이동한 페이지의 닫기를 지원합니다. 편집 폼·프레임 검사, Chrome 닫기 경고, 실제 닫힘 확인과 중복 실행 방지는 유지합니다.
- 새 탭의 첫 요청 ID와 이후 operationId 사용법을 모델 문맥·도구 설명에 명시했습니다. 요청 ID 누락·불일치를 임의 보정하지 않습니다.
- WSL의 정적 실행 등록 검사로 생길 수 있는 오탐을 제거하고 선택한 배포판·사용자에서 실제 Windows Bridge 버전 실행을 확인합니다.
- PowerShell의 설치 경로·상위 폴더·설치 상태 검사를 GUI 기준과 맞췄습니다. 관리 런타임이 남은 경로/포트 변경은 중지 후 재시도하도록 거부하며, `-NoStart` 업데이트도 구버전 Bridge를 남기지 않습니다.
- 공유 진단 보고서의 필드·버전·종료 코드 검사를 강화하고 대소문자가 다른 프로필 ID를 별도 익명 번호로 구분합니다. 설치·업데이트·복구·탭 연속 작업 문서를 보강하고 실제 배포 환경 식별 사례를 일반화했습니다.

연속 작업 52개와 실제 Windows·WSL OpenCode 1.18.29를 통과하는 합성 응답 통합을 검증했습니다. Zen 무료 모델의 실제 요청은 HTTP 403 `FreeTierError`로 거부되어 모델 판단 성공은 미검증입니다. 접근하지 않은 환경의 장애 원인을 해결했다고 주장하지 않습니다. 현재 문서 수정은 과거 태그·자산을 교체하지 않습니다.

## [0.1.8] - 2026-10-13

- 설치 폴더 또는 새 ZIP에서 두 번 클릭해 실행하는 `diagnose.cmd`를 추가했습니다. 업데이트가 막힌 기존 설치도 선택해 진단할 수 있습니다. 보고서에는 비밀번호·토큰·프로필 이름·작업 경로·설정 원문을 포함하지 않습니다.
- WSL 호출 시간 초과, 실행 기록 누락·읽기 실패·불일치, interop keeper 확인 실패를 구분하는 코드를 제공합니다. 확인할 수 없는 소유 기록은 계속 보존합니다.
- WSL 실행 전에 작업 폴더·실행 파일·설치 데이터 접근과 기본 도구를 확인합니다. 접근 불가능한 경로에서 새 관리 프로세스를 먼저 시작하지 않습니다.
- 배포 대상 지정 폴더의 PowerShell 설치부터 시작·페어링·업데이트·제거까지 문서를 보완했습니다. 실행 정책의 프로세스 단위 옵션과 기존 Startup 바로가기 충돌 시 `-NoStartup` 사용법을 명시했습니다.

배포 대상 PC에서 보고된 시작·중지·삭제 실패의 원인은 아직 확정하지 않았습니다. 이 버전을 해당 장애의 해결 완료로 표시하지 않습니다. 당시의 설치 안내 이력이며, 현재 설치·업데이트는 최신 설치 안내와 해당 버전의 검사 기준을 따릅니다.

사용자에게 영향을 주는 변경과 검증 범위를 기록합니다. 버전별 설치 패키지는
[GitHub Releases](https://github.com/jihoon22-lee/agent-browser/releases)에서 제공합니다.
시험 배포는 prerelease로 표시하며, 이미 게시한 버전의 zip·태그를 새 내용으로 교체하지 않습니다.


## [0.1.7] - 2026-10-13

- 설치 화면을 시작·설치 위치·설치 준비·진행·완료 단계의 Windows 마법사로 변경했습니다. Bridge는 기본적으로 설치 후 자동 시작하며, Chrome 확장 추가·페어링·OpenCode 설정을 한 단계씩 별도 화면에서 안내합니다.
- 포트·일반 CLI 등록 등은 고급 설정으로 옮겼습니다. 설치 전에는 Bridge 시작이나 페어링을 요구하지 않습니다.
- 경로 권한 오류에 문제가 된 폴더와 한국어 복구 안내를 표시합니다. 로컬 드라이브 루트의 삭제 권한을 하위 설치 폴더 교체 권한으로 오인하던 검사를 수정했습니다. 다른 사용자 소유·공유 쓰기 경로는 계속 검사합니다.

## [0.1.6] - 2026-10-12

- Windows 백그라운드 실행 옵션의 충돌을 제거해 WSL 연결 시 자식 콘솔 창이 나타나는 문제를 수정했습니다.
- 패널의 attach/new 지침에 현재 requestId를 포함한 호출 예시를 추가했습니다. requestId 누락은 아무 동작 없이 인자 수정 후 재시도하도록 안내하며, 잘못된 ID·지난 요청은 계속 거부합니다.

- GUI 업데이트에서 유휴 상태의 관리 OpenCode를 새 Bridge/MCP 실행 파일로 다시 시작합니다. busy/retry 또는 상태 확인 실패 시 변경 전에 보류하고 외부 서버는 중지하지 않습니다. 설치 후 시작을 끄면 다음 명시적 시작까지 관리 런타임을 중지한 상태로 둡니다.
- 업데이트 취소 시 실제 중지한 프로필을 기존 실행 파일로 복구합니다. 파일 적용 후 프로필 재시작 실패는 업데이트 완료와 별도의 경고로 안내합니다.
- 생성한 탭을 닫기 직전에 모든 iframe을 한 번 더 검사해 앞 프레임의 최초 검사 뒤 생긴 입력 변경을 보호합니다. 최종 검사 이후의 동시 편집을 원자적으로 잠그지는 않습니다.
- 응답 중단 시 이전 브라우저 요청을 취소하고, Bridge 오류가 나도 OpenCode 중단을 시도합니다. 연속 클릭으로 중단 요청이 중복되지 않으며 느린 완료 확인이 브라우저 중단을 지연시키지 않습니다.
- 패널을 닫아도 완료된 요청을 정리합니다. 삭제·중지된 실행 환경의 예약은 해제하고 일시적인 연결 실패에서는 진행 중인 요청을 보존합니다.
- 완료 확인과 다음 요청이 겹칠 때 실행 환경 상태 조회를 공유해, 조회 간 잠금 경합을 서버 시작 중으로 오인하는 문제를 수정했습니다. Stop은 이 공유 조회를 기다리지 않습니다.
- 로딩 중 읽을 수 있는 페이지는 전체 로드를 기다리지 않고 읽습니다. 새 문서가 열리는 중에는 이전 페이지를 읽지 않으며, 명시적으로 연 새 탭은 생성 직후 작업에 포함합니다.
- URL과 요소 조건의 OR 대기, 같은 URL의 방문 기록 이동, 기록의 양 끝과 문서 교체 경합을 처리합니다. URL 조건은 최상위 탭 주소를 확인합니다.
- 기본값 그대로인 checkbox/radio/range/color가 탭 닫기를 막는 문제와 반복 입력 후 편집 요소 참조가 무효화되는 문제를 수정했습니다. textarea가 다른 내용으로 재사용되면 오래된 참조는 거부합니다.
- 클릭 이벤트로 변경이 발생한 뒤 차단된 경우 실행 여부를 불확실한 결과로 보고합니다. 빈 탭 닫기 제한과 WSL 경로·MCP 진단 안내를 명확히 했습니다.

Windows x64 preview입니다. Bridge와 Extension을 함께 업데이트하고 Chrome 확장을 새로고침하세요.
기존 페어링·프로필·데이터 보존 방식과 OpenCode v1 지원 범위는 유지합니다.
실제 Windows·WSL OpenCode 1.18.29와 Chrome 사이드 패널에서 합성 provider를 통한 탭 전환·MCP 호출·완료 상태를 검증했습니다. Zen 무료 모델 호출은 HTTP 403으로 거부되어 실제 모델의 수행 성공은 미검증입니다. 자동 업데이트와 배포 대상 환경 검증은 포함하지 않습니다.

## [0.1.5] - 2026-10-12

- WSL interop을 전용 keeper 세션으로 유지하고 HTTP와 MCP 준비 상태를 함께 확인. 부모 종료 뒤 남은 소유 서버 자식의 정리와 이전 부팅 기록 복구를 보강.

- 새 사용자 요청마다 포커스된 Chrome 창의 활성 탭을 캡처하고 요청 ID로 고정. 명시적 탭 선택이 우선하며 실행 중 포커스 이동이나 닫힌 탭을 다른 탭으로 대체하지 않음.
- 요청 준비 중 취소·제출 거절·중단 API 실패·오래된 완료 단계의 경계를 보강.
- iframe 클릭의 로컬 좌표와 버튼 상태를 전달하고 명시적 클릭/키보드 후보를 수집. snapshot 문서에 결합된 frameRef 대기 추가.
- 같은 출처·다른 출처·중첩 OOPIF 전체 경로 회귀 추가. 합성 입력의 isTrusted 제한은 유지.
- 새 탭 생성의 attach/snapshot 선행조건을 제거했다. standalone new는 작업을 시작하고, URL 생략 시 빈 탭을 만든다. 실패·취소로 남은 작업 예약을 해제한다.
- 일반 창 목록, 창별 탭 필터/새 탭 대상 지정, 일반 링크의 ref 기반 새 탭 열기를 추가했다. 파일 업로드는 일반 텍스트 입력으로 처리하지 않고 미지원임을 명시한다.
- 선택 권한 기반 즐겨찾기 목록·검색·폴더 읽기를 추가했다. 권한은 사용자가 설정 화면에서 직접 허용/해제하며 도구는 변경 기능을 제공하지 않는다. 기본 접근 권한은 확대하지 않는다.


- 게시판 왕복 탐색에서 Chrome UI 방식의 뒤로가기 대신 정확히 한 항목씩 방문 기록을 이동하며, 이전 문서의 complete 상태를 탐색 완료로 오인하지 않는다.
- 문서 교체 중 스냅샷 읽기를 최대 3회로 제한하여 다시 읽고, 연결된 DOM의 이름·링크 대상 변경과 BFCache 복원 후 옛 참조 사용을 거부한다. 클릭·제출은 자동 재실행하지 않는다.
- `browser_tabs action=close`: 현재 작업에서 생성한 탭만 닫는다. 편집된 일반/Shadow DOM 폼과 iframe의 편집 내용을 보호하고, Chrome 닫기 경고를 유지한다. 닫힌 후 원래 탭으로 명시적으로 switch하고 다시 snapshot한다.
- 격리 Windows Chrome의 합성 게시판 반복 탐색·지연 목록·정렬·pagination·iframe 교체·새 탭·닫기 경고·실제 BFCache 회귀 시험을 추가했다.



- 네이티브 Windows 설치 GUI: 설치·업데이트·제거, 탐색·선택·미리보기·이전·취소·재시도, Bridge 시작과 가려진 페어링 토큰 복사.
- Windows·WSL CLI MCP 동시 등록과 별도 관리 프로필 생성. 기존 JSONC 주석·다른 MCP·모델 설정과 페어링·프로필 데이터 보존.
- WSL UNC 기존 설정 파일의 원자적 교체 실패 수정. 소유권·원본 해시를 확인하고 실패·취소 변경을 복구.
- 설치된 GUI 자체 제거 시 실행 파일 잠금, 입력 변경 후 오래된 탐색·프로필 확인 결과 적용, 실패한 첫 시작 뒤 재시도 문제 수정.
- MCP 진단을 등록 없음·실행 파일·권한·인증·타임아웃·연결 실패로 구분. 실제 모델을 호출하지 않으며 사용자 설정이나 오류 원문을 진단에 노출하지 않음.

## [0.1.4] - 2026-10-12

- Windows PowerShell 5.1에서 `powershell.exe -File`로 설치·제거할 때 기본 스크립트 경로가 비어 `GetFullPath` 오류가 발생하는 결함 수정.
- 실제 배포 ZIP을 한글·공백 경로에 풀고 `-File`로 경로 인수 생략/명시, 설치·재설치·인증 health·제거를 검증하는 회귀 테스트 추가.
- 압축 해제 위치와 설치 위치를 구분하고 `<설치 폴더>` 사용자 지정 설치 예시 추가. 파일 업로드 허용과 Chrome 확장 정책은 별도임을 명시.

기존 OpenCode 설정과 Windows/WSL 지원 범위를 유지합니다. 실행 중인 사용자 설치를 자동 업데이트하지 않습니다.

## [0.1.3] - 2026-10-11

- 삭제된 루트 세션이 포함된 오래된 응답에서도 다음 페이지 탐색을 유지.
- 상태 조회의 프로필 잠금을 유지해 Stop·프로필 수정과 소유권 기록 저장의 경합을 방지.
- 전송 큐에 들어가기 전 취소를 미전송으로 반환하고, 실제 전송된 쓰기의 불확실성은 보존.

- WSL 초기 소유권 저장 실패 시 pending 정리를 재시도하고 저장 성공 전에는 서버를 실행하지 않음.
- 삭제 이벤트 중 진행 중 목록 결과를 보존하고, 연결 완료 시 현재 선택을 저장하며, 재연결·프로필 전환 중에도 하위 세션 조회의 동시성 제한을 유지.

- MCP 요청 취소가 대기 중 쓰기와 실행 중 브라우저 명령에 전달되며, 취소된 attach가 뒤늦게 작업을 차지하지 않음.
- 저장된 세션의 실제 디렉터리로 API·SSE를 복원. 삭제 전 목록 응답에서 삭제 항목을 제외하고, 재연결 시 하위 세션 목록을 다시 확인.
- 성공한 OpenCode 상태 조회에서 busy 세션이 사라진 경우에도 완료 상세를 갱신.
- Windows `.cmd` 자식 신원을 health 검사 전에 저장해 시작 실패 시 함께 정리. WSL 초기 실패와 제어 불가 상태를 구분해 확인된 종료만 정리.
- doctor가 프로필 환경변수와 작업 디렉터리를 Windows·WSL 실행 경로에 동일하게 적용.
- iframe 본문 페이지네이션, ref 캐시 만료와 DOM 분리 구분, Enter의 기본 submit 버튼 click, 비활성 선택지 거부 수정.

### 호환성

Windows x64 Bridge와 Extension을 함께 업데이트하는 시험 배포입니다. Windows 네이티브·WSL과
OpenCode v1.18.29 범위를 유지합니다. 기존 설치본은 자동으로 업데이트하지 않습니다.
실제 모델 호출과 배포 대상 환경 통합은 별도 확인 대상입니다.

## [0.1.2] - 2026-10-11

### 변경

- 대화: 한 응답의 여러 단계를 하나로 묶고, 사용자 말풍선과 응답 사이를 구분선·배경색으로 나눔.
- 대화: 내용이 없는 추론 과정·빈 텍스트를 숨김.
- 메시지 작업: 분기·되돌리기는 내 메시지에, 복사는 텍스트가 있는 응답에만 표시. 마우스를 올리거나 초점이 있을 때만 보임.
- 도구 카드: 접힌 상태에서도 대상 URL·요소 등 주요 입력을 한 줄로 표시하고, 카드 간격을 줄임.
- 세션: 하위 세션이 있는 행에만 화살표를 표시하고, 갱신 시각·실행 중·하위 개수를 표시.
- 세션: 이름 변경·분기·내보내기·삭제를 행과 대화 제목의 **⋯** 메뉴로 옮김. 이름은 그 자리에서 편집하고, 삭제는 메뉴 안에서 한 번 더 확인.
- 세션 삭제 시 목록 전체가 사라졌다 다시 나타나던 문제 수정. 실행 환경을 다시 연결하지 않음.

### 성능

- 세션·할 일 이벤트를 받을 때마다 대화 전체와 세션 목록을 다시 받던 동작을 이벤트 내용의 직접 반영으로 바꿈.
- 응답 중 주기 재조회는 스트림이 조용할 때만 실행. 내용이 같은 메시지는 다시 그리지 않음. 입력할 때 전체 메시지를 다시 렌더링하지 않음.
- 응답이 끝나면 최종 메시지·할 일·파일 변경을 한 번 다시 확인하고, `session.diff` 이벤트를 바로 반영.

### 수정

- 여러 세션을 동시에 쓸 때 한 세션의 **응답 중단**이 다른 세션의 브라우저 작업까지 중단하던 문제. 이제는 선택한 세션이 소유한 작업(또는 다른 실행 중 세션이 없을 때 소유를 알 수 없는 작업)만 차단합니다. 상단 **중단** 버튼의 동작은 같습니다.

### 호환성

- Extension만 변경. Bridge·프로토콜·설치 구성은 0.1.1과 같음. 업데이트 후 `chrome://extensions`에서 AgentBrowser를 새로고침.

## [0.1.1] - 2026-10-11

### 추가

- 첫 Chrome 연결부터 세션·모델 선택, 브라우저 작업, 첨부·질문·권한·중단·내보내기까지 설명하는 [사용 안내](docs/user-guide.md).
- 증상별 다음 행동과 민감정보를 제외한 진단 방법을 담은 [문제 해결](docs/troubleshooting.md).
- 이 변경 기록, 제품 MIT LICENSE, [보안·데이터 처리 안내](SECURITY.md)를 배포 zip에 포함.
- PR에서 실행하는 Linux·Windows CI와 배포 문서 누락·링크 검증.
- 대화·세션·브라우저 화면 분리, 고정 입력창과 중단 버튼, 환경·모델·고급 기능 패널.
- 시스템 설정과 Catppuccin Latte/Frappe/Macchiato/Mocha 테마, 팔레트 출처와 MIT 고지.
- 부모 아래 펼쳐 보는 하위 에이전트 세션과 루트 세션 더 보기.

### 수정

- 다운로드한 zip을 푸는 임시 위치와 Chrome이 읽는 고정 설치 위치를 구분해 안내.
- README를 설치·사용·문제 해결·개발·배포 문서의 시작점으로 정리.
- 완료한 개발 계획과 현재 작업, Startup 등록 검증과 실제 로그인 재실행 미검증을 구분.
- Cargo 패키지의 MIT 상속 메타데이터를 기존 workspace 선언과 일치시킴.
- 클릭·키 입력에서 열린 새 탭을 해당 작업에 연결해 이어서 읽고 조작.
- 느린 부가 정보 조회가 메시지 표시와 스트리밍을 막는 문제 수정.
- 완료 이벤트 유실 시 세션 상태를 재확인하고, 메타데이터 이벤트의 빈 응답 카드 생성 방지.
- 도구 오류의 JSON 문자열 대신 읽기 쉬운 안내와 펼칠 수 있는 상세 정보 표시.
- Windows 초기화 잠금의 디렉터리 삭제 경합 처리.
- Windows 문자 설정에서 표현할 수 없는 한글·이모지 경로의 Startup 바로가기 저장 실패 수정.

### 호환성

기존 OpenCode v1 API와 저장 데이터 형식을 유지합니다. 새 zip의 설치 스크립트로 업데이트할 수 있으며,
페어링·프로필·OpenCode 대화는 유지됩니다. 업데이트 후 Chrome 확장을 새로고침합니다.
자동 업데이트는 제공하지 않습니다. 실제 모델 동작과 배포 대상 환경 검증은 여전히 사용자 확인 대상입니다.

## [0.1.0] - 2026-10-11

첫 Windows x64 시험 배포입니다. Windows 네이티브 또는 WSL의 기존 OpenCode v1을 사용합니다.

### 추가

- Chrome 탭 조회·작업 탭 고정, 페이지 읽기, 입력·클릭·선택·스크롤·대기·이동, 표 추출과 활성 작업 탭 캡처.
- 작업 중단·타임라인, 연결 복구, 문서/작업별 요소 참조, 응답 유실 시 쓰기 자동 재시도 방지.
- Windows/WSL 실행 프로필, OpenCode 자동 시작·재사용·소유 프로세스 종료, 외부 서버 연결과 진단.
- 한국어 패널의 세션·모델·에이전트·variant, 스트리밍, 질문·권한, 토큰 사용량·컨텍스트 추정.
- 파일·이미지·현재 탭·선택 영역 첨부, 서버 명령·스킬, diff·분기·revert·압축·내보내기.
- 사용자 영역 설치, Startup 바로가기, 업데이트·제거, 선택적인 MCP 설정 병합과 백업.
- zip 체크섬·파일 manifest와 162개 제3자 패키지 고지.

### 검증과 제한

- 실제 Windows Chrome 154.0.8037.99의 결정적 시나리오 32개 통과.
- Windows 네이티브·cmd·WSL 실행 수명과 OpenCode 1.18.29의 모델 호출 없는 API 계약 확인.
- 설치·업데이트·제거 검증 완료. Startup 등록·명시적 시작을 검사했으며 로그아웃·재로그인은 검사하지 않음.
- 실제 Zen 모델 파일럿은 이전 단계에서 공급자 HTTP 403으로 거절됨. 모델의 다단계 작업 성공을 주장하지 않으며 실제 사용 테스트는 사용자에게 이관.
- 기존 구성 모델·정책·WSL Ubuntu 24 미검증. OS 대화상자, 닫힌 Shadow DOM, canvas 내부, 백그라운드 전체 페이지 캡처는 지원 대상이 아님.
- 0.1.0 zip에는 설치 안내만 포함되었습니다. 종합 사용법·문제 해결·제품 LICENSE·이 변경 기록의 zip 포함은 0.1.1부터입니다.

[0.1.2]: https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.1.2
[0.1.1]: https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.1.1
[0.1.0]: https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.1.0
