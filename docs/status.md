# 상태

v0.2.0 이전의 작업·검증 기록은 Git 이력(`git log -p -- docs/status.md`)과 각 Release·PR 본문에 있다. 이 문서는 현재 배포, 최근 변경, 미해결 조사만 유지한다.

## v0.9.4 — 단일 릴리스 검증 (2026-12-15)

[개선 계획](./plans/094.md)과 [코드 리뷰](./review-0.9.4.md)에 따라 브라우저 입력 안전성, 데이터 정확도, 응답 속도, 결과 확인·복구 기능과 패널 변경을 한 버전으로 묶었다. 기준은 v0.9.3 제품 코드가 있는 `eeb69d7`이다. 이 문서에는 원시 과제나 화면 내용을 넣지 않았다.

### 브라우저 동작과 처리 성능

- 실제 Windows Chrome 158.0.8127.108에서 [조작 회귀 검사](../tests/e2e/action-guards.spec.ts)를 사례별로 100회 실행했다. 잘못된 클릭·제출·선택 이벤트를 세는 8개 사례에서 기존 800/800회, 수정본 0/800회였다. 선택 결과·표시 이름·동명 후보·슬라이더 변경을 대조하는 4개 사례에서도 오류가 400/400회에서 0/400회가 됐다. 겹친 버튼 대신 누를 수 있는 복구 후보를 찾는 G12의 오류도 100/100회에서 0/100회로 줄었다. 긴 이모지 표는 종료되지 않을 수 있어 기준 빌드 반복에서 제외했다. 수정본은 이 항목까지 14종을 다시 실행해 1,400/1,400회 통과했다. 오류가 나도록 만든 합성 화면에서의 재현 횟수다.
- 브라우저 부하 비교는 [고정 수집기](./browser-quality-metrics.md)로 빌드당 50회씩 3세트를 번갈아 측정했다. 각 세트에서 최근접 순위 p95를 구하고 그 세 값의 중앙값으로 목표를 판정한다. 단위는 ms이며 작을수록 좋다. 입력 방식은 DOM이다.

공개 과제를 모두 마친 뒤 동시 부하가 없는 환경에서 지연을 측정한다.

- 별도 장애 시험(`eeb69d7` → `9952a68`)에서 Windows Chrome의 탭 목록 9,000회와 스냅샷 1,000회를 순차 실행한 시간은 65.917초 → 35.121초였다. 양쪽 모두 실패 0회, 예상치 않은 단절 0회였다. 서비스 워커를 30회 강제 종료한 뒤 첫 탭 조회가 성공하기까지의 p95는 305.8 → 320.1ms로 늘었으며 1초 이내였다.
- 같은 두 빌드에서 명시적 문구 확인이 포함된 클릭의 p95는 150.4 → 146.5ms였다. 렌더링이 끝난 1만 행 화면에서 읽기는 338.7 → 183.1ms, 일치 항목 없는 검색은 403.1 → 346.5ms였다. 각각 예열 후 50회 측정했다. 초기 시도에서 기존 빌드가 1만 행 생성 직후 첫 읽기 시간 제한에 걸려 양쪽 모두 초기 레이아웃을 별도로 끝내고 측정했다.
- 부하에 따라 편차가 있다. 공개 평가 브라우저 4개가 함께 실행 중인 상태에서 진행한 별도 비교(`eeb69d7` → `9952a68`)는 10개 목표 중 5개를 달성했다. 변화가 있는 클릭 684.3 → 298.4ms, 변화 없는 클릭 1,714.7 → 1,147.2ms, 5천 행 읽기 189.2 → 104.9ms, 5천 행 검색 불일치 213.9 → 136.8ms였다. 탭 목록은 4.6 → 6.0ms로 늘었다. 양쪽 모두 실제 상태 대조 39/39건 통과, 오조작·거짓 성공·중복 쓰기·취소 후 쓰기·단절은 각각 0건이었다.

### 에이전트의 공개 웹 과제 평가

[측정 규칙](./plans/094.md)에 따라 650회 평가를 진행 중이다. 최종 소스의 별도 비교 200회와 합산하지 않는다.

### 로컬 통합 검증

가림 후보까지 보완한 최종 제품 소스 `f505f74`에서 확장 전체 검사와 두 브라우저의 전체 검사를 다시 실행했다. [PR의 Windows 및 Linux 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/49452176345)도 이 제품 소스를 포함한다.

- Linux에서 `cargo test --offline --locked -p agent-browser-bridge` 467건 통과, 보조 프로세스용 1건 제외. rustfmt와 Clippy 전체 타깃 경고 금지 검사를 통과했다. Windows MSVC용 실행 파일은 WSL에서 `cargo xwin build --offline --locked -p agent-browser-bridge --release --target x86_64-pc-windows-msvc`로 만들고 Windows에 복사해 실행했다. Windows 단위 검사 중 런타임 59건과 실제 WSL이 필요한 별도 7건이 통과했다.
- 확장 Vitest 112개 파일 1,462건 및 별도 스트레스 3건 통과. 빠른 검사 기준 V8 커버리지는 줄 88.50%, 구문 83.24%, 함수 77.96%, 분기 74.05%다. Biome, TypeScript 미사용 검사, Vite 빌드, E2E 타입 검사, Node 보조 검사 142건, 문서 도구 7건, Python 패키징 4건과 링크 검사도 통과했다.
- Windows Chrome 158.0.8127.108과 Linux Chromium 156.0.8078.4의 격리 프로필에서 브라우저 전체 검사를 실행했다. 두 환경 모두 앞뒤 이동 캐시를 켜고 기본 묶음 356건 통과, 별도 권한이 필요한 5건 제외였다. 다운로드 3건과 북마크 2건을 별도로 통과해 각 환경의 서로 다른 361건을 모두 확인했다. 탭 폐기 2건은 Windows에서 창을 연 상태로도 통과했고, 창 없이 각각 5회씩 반복했다. Windows 요청 대상 14건과 프레임 3개 시나리오도 통과했다. 후속 조회의 실패로 클릭의 실행 불확실 경고가 사라지는 오류를 단위 검사 2건과 브라우저 검사 1건에서 재현한 뒤 수정했다. 최종 묶음에서는 재개 카드와 새 지시가 모두 원래 클릭을 가리키는지 확인했다.
- 실제 OpenCode 2.5.1에서 v2 API 계약과 SSE 스트리밍을 확인했다. 스트리밍 응답은 로컬 합성 서버가 제공했다. 별도로 실제 Windows Bridge에서 WSL의 OpenCode 2.5.1을 격리된 홈·XDG 경로로 시작해 v2 MCP 등록, 소켓 일치, `GET /api/mcp`의 연결 상태, 기존 프로세스 재사용과 종료를 확인했다. 일반 경로와 한글·공백 경로에서 WSL → Windows MCP 종료와 독립 실행도 확인했다.
- [Windows 런타임 검사](../bridge/tests/windows-runtime.mjs)에서는 로컬 합성 서버로 WSL 및 Windows 명령 스크립트 15개 시나리오를 통과했다. 잘못된 디렉터리, 진단 환경, 소유 기록 누락, 등록되지 않은 배포판, 동시 시작, 이전 부팅 기록, 지연·실패한 MCP와 HTTP 상태, 재시작·정리를 포함한다. v1과 v2에 각각 WSL 전송 시간 초과를 주입했을 때 해당 프록시에 한 번만 연결했고 실제로 초기화한 뒤 준비 상태가 됐다.
- 화면을 띄운 Windows Chrome의 격리 프로필에서 v0.9.3을 로드한 상태로 개발용 0.9.4 패키지로 업데이트했다. 개발자 모드를 유지하자 확장이 자동으로 다시 연결되고 전부터 열려 있던 탭의 값이 보존됐다. 실제 사이드 패널, WSL OpenCode 2.5.1, 로컬 합성 응답, 실제 MCP를 거친 한글 입력·값 확인·클릭과 새 문구·버튼 소멸을 DOM과 대조했다. 패널 집계는 호출 5회, 검증 3건, 실패 0회, 불확실 0회였다. 커맨드와 스킬을 각각 실제 임시 프로젝트에 저장해 미리 보기와 파일의 SHA-256이 같은지 확인했다.
- WSL 상호 운용 중 `UtilAcceptVsock` 시간 초과를 관찰했다. 초기 버전 조회와 새 프록시의 특정 연결 오류에 한해 제한적인 복구를 추가했다. 이후 한 차례 OpenCode가 연결을 보고했으나 패널에서 준비 제한 시간을 넘긴 원인은 확정하지 못했다. 이 실행에서 페이지 조작은 없었고 별도 재시험은 성공했다. 같은 Windows 실행 파일에서 실제 WSL OpenCode의 시작·조회·재사용·중지를 10회 연속 확인했다. 10/10회 성공했고 시작 시간 중앙값 5.272초, 범위 4.945~5.636초였다.
- Windows 설치 프로그램에서 엔진 84건, 마법사 34건과 네이티브 기본 검사, 관리 폴더 설치·시작·재설치·제거 및 사용자 파일과 권한 유지 검사를 통과했다. 설치 화면과 고급 설정의 한국어 표기를 10·12.5·15·20pt에서 직접 확인했다. 큰 배율에서는 스크롤로 나머지 항목에 접근했다. OS 전체 DPI 설정을 바꾸지는 않았다. 실제 GUI 자동 조작으로 실패 복구, 페어링 값 마스킹, WSL 프로필 저장, 업데이트와 설치 폴더에서의 제거도 확인했다.
- Windows PowerShell 5.1에서 WSL 설정 보존·롤백, 시작 바로 가기 충돌, 진단, 업데이트·제거, 패키지 체크섬·허용 목록·문서·재현성을 확인했다. 운영 업데이트와 같은 검사 절차를 임시 설치에 적용했다. 전체 파일의 해시와 설치 ID·포트·페어링·설정·시작 바로 가기 보존을 확인했다.
- 배포 안내의 체크섬 예제와 실제 버전을 대조했다. Windows PowerShell 5.1에서 상대 입력 경로와 상대 출력 경로의 오류를 재현한 뒤 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\install\package.tests.ps1 -BridgeExe <Windows 실행 파일>` 검사를 통과했다. 호출 위치를 옮기고 한글·공백을 포함한 경로를 지정해도 절대 경로로 만든 ZIP과 바이트까지 같았다.

## v0.9.3 — 게시 완료 (2026-12-15)

[v0.9.3](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.9.3)를 정식 Release(Latest, prerelease 아님)로 **2026-12-14 22:04:19 UTC / 2026-12-15 07:04:19 KST**에 게시했다. 주석 태그는 [PR #95](https://github.com/jihoon22-lee/agent-browser/pull/95)의 main 병합 커밋 **`e3df651d81b3a1aaa0475da660f886467b62c00f`** 를 가리킨다. 코드 리뷰 개선 로드맵 Phase 0([PR #92](https://github.com/jihoon22-lee/agent-browser/pull/92)), Phase 1([PR #93](https://github.com/jihoon22-lee/agent-browser/pull/93)), Phase 2–3([PR #94](https://github.com/jihoon22-lee/agent-browser/pull/94))을 담았다.

- **배포 ZIP:** **4,280,395 bytes / 42 files**(v0.9.2 4,988,691 bytes 대비 -14.2%), SHA256 **`0ccce9a2d2a54d786397180d4c4d895f86bebf93c0164d5f77488f2236793ea8`**. `browser-bridge.exe`는 **9,630,208 bytes**(v0.9.2 11.96 MB 대비 -23.2%), `AgentBrowser-Setup.exe`는 192,000 bytes다. ZIP은 [병합 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/49398004381)의 Windows 작업이 만든 아티팩트다.
- **CI 통과 기록:**
  - main 병합 커밋 CI(`49398004381`): Linux 17m08s · Windows 29m29s
  - PR #95(`chore/release-0.9.3`): Linux 15m16s · Windows 26m20s
  - PR #94(Phase 2–3): Linux 16m39s · Windows 30m01s
  - PR #93(Phase 1): Linux 14m56s · Windows 30m46s
  - PR #92(Phase 0): Linux 15m15s · Windows 27m41s
- **게시본 검증:** CI 아티팩트에서 `SHA256SUMS`, `package-manifest.json`(41개 파일 SHA-256 일치, `Version: "0.9.3"`), `extension/manifest.json`(`0.9.3`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.9.3`)을 확인했다. ZIP 내부의 비밀 패턴 검사(`ghp_`, `sk-`, `AIza`, `PRIVATE KEY`) 결과는 0건이었다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트가 같고 `sha256sum -c`가 통과함을 확인했다.
- **측정 수치 변화 (v0.9.2 `b998e11` → v0.9.3 `e3df651`):**
  - `browser-bridge.exe` 크기: 11.96 MB → 9.18 MB (-23.2%) / Release ZIP: 4.99 MB → 4.28 MB (-14.2%)
  - `options.js` 초기 동기 로드: 883.4 KB → 301.3 KB (-65.9%, `a2ui` 0 B)
  - `sidepanel.js` 초기 동기 로드: 1,088.5 KB → 507.5 KB (-53.4%, `A2uiCard + a2ui` 595.6 KB 지연 로드)
  - `themes` 청크: 284.0 KB → 32.3 KB (-88.6%)
  - Extension 빠른 단위 테스트(Vitest): 47.89s → 28.33s (111 files / 1,411 tests; 스트레스 테스트 3건 `test:stress` 19.33s 분리, CI 양쪽 모두 실행)
  - Extension V8 커버리지(최초 실측): Lines 88.36%, Statements 83.05%, Functions 77.74%, Branches 73.47%
  - Extension `src/` 명시적 `any`: 64 → 2 (-96.9%), `tsc --noUnusedLocals --noUnusedParameters` 오류 8 → 0, Biome 린트 0건(CI 강제)
  - Bridge 프로덕션 `Mutex::lock().unwrap()`: 104 → 0, `clippy::unwrap_used --lib`: 117 → 17 (-85.5%), `cargo fmt --check` diff 1,468 hunks → 0(CI 강제)
  - 대형 파일 분해: `a2ui/parser.ts` 2,021 → 565 LOC, `router/mod.rs` 4,108 → 1,520 LOC, `runtime/mod.rs` 3,898 → 2,035 LOC, `operation/mod.rs` 2,301 → 1,313 LOC, `InstallerEngine.cs` 744 → 494 LOC
- **실행하지 않은 것:** 게시본 `AgentBrowser-Setup.exe`의 실제 Windows 화면 육안·수동 클릭 조작(자동화된 `SetupDisplayTests`/`NativeEngineTests`/`NativeCoreTests`/`ManagedPathTests`는 Windows CI에서 통과), 실제 Windows Chrome의 headed 확인, 실사이트 벤치마크 재측정.

### 이 PC 설치 업데이트 (운영배포, 2026-12-15)

이 PC의 운영 설치(`%LOCALAPPDATA%\AgentBrowser`, 0.9.2)를 게시본으로 올렸다.

- **사전 확인:** 운영 Bridge(0.9.2, 포트 4317)에 확장이 연결돼 있지 않았고 관리 런타임 기록(`runtimes: {}`, 프로필 1개)이 없어 `runtime stop-all`은 필요 없었다. 설치 기록의 OpenCode MCP 등록은 없다(`Mcp: null`). 게시본 ZIP은 GitHub Release에서 내려받아 `SHA256SUMS`로 확인했다.
- **리허설:** 운영 설치를 임시 폴더에 복사해 설치 ID·포트(4391)를 바꾸고 Startup 기록을 지운 뒤, 게시본 `setup.ps1 -Port 4391 -NoStartup`을 실행했다. `Version 0.9.3`, `Kept`·`Skipped` 없음, 토큰(해시 비교)·페어링된 확장 ID 보존, `runtime.json` 바이트 동일, `status`의 `serverVersion: 0.9.3`, `doctor` `ok: true`를 확인하고 복사본의 `uninstall.ps1 -RemoveData`로 제거했다. 리허설 전후로 운영 설치의 상태 파일·설정·`runtime.json`·데이터 소유 표시는 해시가 같았고 운영 Bridge는 그대로였다.
- **운영 설치:** `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir <운영 폴더>` 결과: `Version 0.9.3`, 포트 4317, Startup 바로 가기 유지(해시 일치), `Kept`·`Skipped` 없음. 토큰(해시 비교)·페어링된 확장 ID(`icgmjjcpnaenpfjfoggnaodeaidbnihl`)가 그대로이고 `runtime.json`은 바이트가 같다. 새 Bridge(`app\0.9.3-53e549aaf83b`, PID 32152)가 4317에서 듣는다. `status`는 `serverVersion: 0.9.3`, `doctor`는 `ok: true`다. 설치된 확장 폴더의 manifest는 0.9.3이며 `app\`에는 `0.9.2-afb80313732a`와 `0.9.3-53e549aaf83b`만 남았다(구 0.9.1 정리됨). OpenCode 런타임은 시작하지 않았다.
- **확장 반영:** 확인 시점에 확장이 Bridge에 연결돼 있지 않아 자동 재로딩 전환은 직접 보지 못했다. `chrome://extensions`에 0.9.2로 남아 있으면 새로고침을 한 번 누르면 된다.

## v0.9.2 — 게시 완료 (2026-12-14)

[v0.9.2](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.9.2)를 정식 Release(Latest, prerelease 아님)로 **2026-12-13 23:19:20 UTC / 2026-12-14 08:19:20 KST**에 게시했다. 주석 태그는 [PR #89](https://github.com/jihoon22-lee/agent-browser/pull/89)의 main 병합 커밋 **`ef2c939fe04c3ea090ee209ee35199c7fd96aaa3`** 를 가리킨다. 내용은 아래 "글자 단위 입력"([PR #88](https://github.com/jihoon22-lee/agent-browser/pull/88)) 하나다.

- **배포 ZIP:** **4,988,691 bytes / 40 files**, SHA256 **`c1e903f00f41bf628c25b46a0315dccb8dff552b3cff16c0270dab68e90d8b30`**. ZIP은 [병합 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/49175136124)의 Windows 작업이 만든 아티팩트다. main CI는 Linux 16m49s·Windows 25m18s, PR #89 CI는 Linux 16m41s·Windows 26m6s, PR #88 CI는 Linux 16m39s·Windows 28m33s로 통과했다.
- **게시본 검증:** CI 아티팩트에서 `SHA256SUMS`, `package-manifest.json`(39개 파일 SHA-256 일치, `Version: "0.9.2"`), `extension/manifest.json`(`0.9.2`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.9.2`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트가 같고 `sha256sum -c`가 통과함을 확인했다. ZIP 내용에서 허용 모델 공급자 설정의 값을 찾았을 때 공급자 ID·주소·키·모델 이름은 0건이었다. 일치한 1건은 그 설정에 적힌 일반 API 필드 이름(`max_tokens`)이 exe의 라이브러리 문자열과 겹친 것이었다(건수만 확인).
- **실행하지 않은 것:** 게시본 `AgentBrowser-Setup.exe`의 화면 조작과 설치 GUI 회귀(설치 프로그램은 이번 버전에서 바꾸지 않음), 실제 Windows Chrome의 headed 확인.

### 이 PC 설치 업데이트 (운영배포, 2026-12-14)

이 PC의 운영 설치(`%LOCALAPPDATA%\AgentBrowser`, 0.9.1)를 게시본으로 올렸다.

- **사전 확인:** 운영 Bridge(0.9.1, 포트 4317)에 확장이 연결돼 있지 않았고 관리 런타임 기록(`runtimes: {}`)이 없어 `runtime stop-all`은 필요 없었다. 설치 기록의 OpenCode MCP 등록은 없다(`Mcp: null`). 게시본 ZIP은 Release에서 내려받아 `SHA256SUMS`로 확인했다.
- **리허설:** 운영 설치를 임시 폴더에 복사해 설치 ID·포트(4391)를 바꾸고 Startup 기록을 지운 뒤, 게시본 `setup.ps1 -Port 4391 -NoStartup`을 실행했다. `Version 0.9.2`, `Kept`·`Skipped` 없음, 토큰(해시 비교)·페어링된 확장 ID 보존, `runtime.json` 바이트 동일, `status`의 `serverVersion: 0.9.2`, `doctor` `ok: true`를 확인하고 복사본의 `uninstall.ps1 -RemoveData`로 제거했다. 설치 기록이 소유하지 않는 옛 최상위 `config.json` 하나가 복사본 폴더에 남아 그 폴더째 지웠다. 리허설 전후로 운영 설치의 상태 파일·설정·`runtime.json`·데이터 소유 표시는 해시가 같았고, 4317의 Bridge는 그대로 0.9.1이었다. CLI는 `WSLENV`의 `/p`로 불러 `C:\mnt` 아래에 새로 생긴 것은 없었다.
- **운영 설치:** `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir <운영 폴더>` 결과: `Version 0.9.2`, 포트 4317, Startup 바로 가기 유지, `Kept`·`Skipped` 없음. 토큰(해시 비교)·페어링된 확장 ID가 그대로이고 `runtime.json`은 바이트가 같다. 새 Bridge(`app\0.9.2-afb80313732a`)가 4317에서 듣는다. `status`는 `serverVersion: 0.9.2`, `doctor`는 `ok: true`(Bridge 인증, WSL 사전 조건 통과, OpenCode 2.5.1, 확장 미연결·런타임 중지는 경고)다. 설치된 확장 폴더의 manifest는 0.9.2다. 이전 버전 폴더는 `app\0.9.1-…`만 남았다. OpenCode 런타임은 시작하지 않았다.
- **확장 반영:** 확장은 자기보다 높은 버전의 Bridge에 처음 연결할 때 스스로 한 번 다시 읽는다(`reloadIfOutdated`). 확인 시점에 확장이 Bridge에 연결돼 있지 않아 이 전환은 직접 보지 못했다. `chrome://extensions`에 0.9.1로 남아 있으면 새로고침을 한 번 누르면 된다.

## 글자 단위 입력 — v0.9.2에 포함, 관찰 개선 2가지는 측정 후 뺌 (2026-12-14)

초안 [PR #86](https://github.com/jihoon22-lee/agent-browser/pull/86)은 세 변경을 담았다: (1) 결과에 붙는 스냅샷이 DOM 변화가 0.4초 멈출 때까지(최대 2.5초) 기다린 뒤 읽기, (2) 단독 fill·select 결과에 그 입력 뒤 나타난 요소를 `data.appeared`로 싣기, (3) `browser_fill`의 `typing:true`. 검토에서 찾은 결함을 고친 뒤 실사이트에서 쟀고, 효과가 없고 브라우저 호출만 느려진 (1)·(2)는 빼고 (3)만 `main`에 반영한다(사용자 결정, 2026-12-14). PR #86은 닫았고 그 구현·검토·측정 기록은 PR 본문과 그 커밋(`4c64312`, 측정 기록 `b4225fc`)에 남아 있다.

### 실사이트 측정 (2026-12-13~14)

- **방법:** 대조군 `main` `8357d24`, 새 빌드 `4c64312`(세 변경과 검토 수정 전부). release Bridge와 그 커밋의 Extension을 따로 빌드했다. 과제는 지난 측정과 같은 `probe-2026-12-11T05-14-57-240Z-1123961/set.json`(100개, 쉬움 27·보통 48·어려움 25), 허용 모델, OpenCode 2.5.1, Code Mode 끔, 격리 Chromium. 3회, 회차마다 두 빌드를 동시에(각 브라우저 2개) 돌렸다(2026-12-13 12:36 ~ 12-14 01:36 KST). 1회차 판정 오류 12건은 마지막에 판정만 다시 돌렸다. 결과는 ignored `tests/agent/results/live-m11-{control,treatment}-r{1,2,3}-*`.
- **실행 전에 정한 규칙:** 공급자 장애로 끝난 실행은 다시 돌리지 않고 짝 비교에서 양쪽을 함께 뺐다. 600초 제한에 걸린 실행은 남은 기록으로 판정해 셌다. 사이트가 막은 과제도 셌다. 같은 빌드의 회차 간 차이를 변동 기준으로 삼았다.
- **모델 속도:** 1회차는 모델 응답이 평소의 두 배쯤 느렸다(과제 100개의 브라우저 호출 시간 합은 1.6~1.8시간으로 평소와 같고, 모델 대기가 3.2시간에서 7시간으로 늘었다). 두 빌드가 같은 시각에 돌았으므로 양쪽에 같이 걸렸다.

| | 대조군 `main` | 새 빌드 |
|---|---|---|
| 성공 (판정, 300회 중) | 146 (회차별 48·50·48) | 150 (47·50·53) |
| 짝 비교 (양쪽 유효 293쌍) | 성공 144, 대조군만 성공 36 | 성공 148, 새 빌드만 성공 40 (부호 검정 p=0.73) |
| 모델 step · 브라우저 호출 · 토큰 (과제당 중앙값) | 17 · 16 · 46,681 | 16 · 15.5 · 47,140 |
| 실패 호출 비율 (`failed-calls.mjs` 기준) | 18.4% (회차별 16.2~20.4%) | 19.8% (18.3~21.4%) |

- 성공·호출 수·실패 비율 모두 같은 빌드의 회차 간 차이 안이다.
- 겨냥한 지표도 그대로였다. 붙는 스냅샷 뒤 바로 `browser_snapshot`을 부른 비율 10.3% → 10.4%, 단독 성공 fill 뒤 12.9% → 12.9%. 새 빌드의 성공 fill 210건 중 109건에 `data.appeared`가 붙었고 실린 요소 수의 중앙값은 1개였다.
- 호출별 시간 중앙값(ms, 3회 합산): navigate 2,787 → 4,045, fill 907 → 1,770, select 1,017 → 1,778, press 1,827 → 2,267, batch 2,209 → 2,534, click 1,658 → 1,878. 실사이트는 광고·캐러셀로 DOM이 계속 바뀌어 0.4초 고요 창을 못 채우고 상한까지 기다리는 경우가 많다. 브라우저 호출 시간 합은 4.26시간 → 4.66시간(+9.4%).
- `typing:true`는 11번 쓰였고 7번 성공했다. 주지 않으면 동작과 비용이 전과 같다.

### 반영한 것 (`feat/fill-typing`)

- `browser_fill`의 `typing:true`: 칸을 비운 뒤 한 글자씩 keydown·keypress·beforeinput·값·input·keyup을 보내고 change는 포커스가 떠날 때(또는 그 칸에서 Enter, 다른 요소에 키를 누르기 전에) 보낸다. textarea와 text·search·tel·url·password·email input의 200자 이하 텍스트에 적용하고, 그 밖은 한 번에 넣고 `verified.typed:false`와 이유를 알린다.
- PR #86 검토에서 고친 `typing` 결함 세 가지를 함께 넣었다: 글자마다 같은 행의 글자 수 표시가 바뀌는 칸에서 첫 글자 뒤 멈추던 것, 키 이벤트의 `keyCode`·`which`·`charCode`가 0이고 기호의 `code`가 비어 번호로 키를 거르는 칸에 들어가지 않던 것, 포커스 없는 페이지에서 다른 요소에 누른 키가 밀린 change보다 먼저 가던 것.
- 원래 커밋은 저장소 규칙의 작성자로 다시 만들었다.
- 도구 정의가 58자, Code Mode 안내가 9자 늘어 안내 크기 상한 테스트를 3,500자에서 3,510자로 올렸다.

### 검증 (WSL2 Linux, 실제 실행, 2026-12-14)

- Extension 단위 테스트 1,395개 통과, `tsc --noEmit`, Extension build, E2E 타입 검사.
- `cargo test --offline --locked -p agent-browser-bridge` 454개 통과(1개는 원래 ignored), `cargo clippy … -D warnings`.
- 새 E2E `fill-typing.spec.ts`(글자 수 표시 행, 숫자만 받는 칸, 다른 요소에 키를 누르기 전의 change) 통과.
- Playwright Chromium E2E 전체: 342개 중 333개 통과, 9개 건너뜀(이 변경과 무관한 다운로드·back/forward cache·북마크·PDF 저장 스펙), 실패 0. 11.2분이 걸렸다(PR #86 전체를 넣은 빌드는 14.5분).

### 실행하지 않은 것

- 실제 프레임워크 입력 칸(React·Vue·Angular)에서의 `typing`. 합성 fixture로만 확인했다.

## v0.9.1 — 게시 완료 (2026-12-12)

[v0.9.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.9.1)을 정식 Release(Latest, prerelease 아님)로 **2026-12-12 06:02:51 UTC / 15:02:51 KST**에 게시했다(사용자 결정, 2026-12-12). 주석 태그는 [PR #85](https://github.com/jihoon22-lee/agent-browser/pull/85)의 main 병합 커밋 **`f96b743f0783262e9fa80ebef16de0a0d5873131`** 를 가리킨다. 내용은 아래 "실패 호출 줄이기"와 "v0.9.0 게시 뒤 main에 반영한 것" 두 묶음, 그리고 게시 전 확인에서 찾아 고친 두 가지다.

- **배포 ZIP:** **4,988,088 bytes / 40 files**, SHA256 **`182f2b38b55c9fa484e7c4daccd6c7a983ec913bf0dba27161885439934b26ec`**. ZIP은 [병합 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/48936510338)의 Windows 작업이 만든 아티팩트다. main CI는 Linux 14m59s·Windows 29m23s, PR의 마지막 커밋 `0fbc35c` CI는 Linux 14m28s·Windows 25m57s로 통과했다. 그 CI가 끝날 때까지 main에는 아무것도 push하지 않았다.
- **게시본 검증:** CI 아티팩트에서 `SHA256SUMS`, `package-manifest.json`(39개 파일 SHA-256 일치, `Version: "0.9.1"`), `extension/manifest.json`(`0.9.1`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.9.1`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트가 같고 `sha256sum -c`가 통과함을 확인했다. ZIP 내용과 새 확인 폴더·로그에서 허용 모델 공급자의 키·주소·호스트·표시 이름·모델 ID·모델 이름은 0건이었다(건수만 확인).
- **실행하지 않은 것:** 측정 뒤 수정분을 넣은 100개 과제 재측정(아래 사유), 게시본 `AgentBrowser-Setup.exe`의 화면 조작과 설치 GUI 회귀(설치 프로그램은 이번 버전에서 바꾸지 않음), 실제 Windows Chrome의 headed 확인.

### 게시 전 실사이트 확인 (측정 아님)

측정 뒤에 넣은 수정은 실사이트에서 돌린 적이 없어, 게시 전에 그 수정이 닿는 사이트의 과제만 골라 한 번씩 돌렸다(허용 모델, OpenCode 2.5.1, 격리 Chromium). 100개 전체 재측정은 하지 않았다. 같은 빌드끼리도 실패율이 약 1%p, 성공 판정이 8개 달라지는 실행 간 변동 아래에서는 이 크기의 변경을 전체 지표로 가려낼 수 없기 때문이다.

- **1차(15개 과제, `79eb1bb`와 같은 코드):** 가려짐 답 18건 모두에 컨트롤이 실렸고(빈 것 0건), 11건은 세 호출 안에 모델이 실린 ref를 눌렀다. 소식지 팝업은 두 과제 모두 닫기 아이콘이 `clickable`·`hint`로 실려 그 ref로 닫혔다(재측정 때는 한 과제가 시간 한도까지 갔다). 설문·필터 대화상자의 이름 있는 선택지는 전처럼 실렸고, 이름 없는 아이콘이 그 자리를 밀어내지 않았다. 3개 과제는 모델이 브라우저를 거의 쓰지 않고 답해(호출 0~1회) 확인할 것이 없었다.
- **여기서 찾은 문제 — 웹 컴포넌트 버튼의 이름:** 한 사이트의 동의창은 버튼 둘이 이름 없이 `hint: root`로 실렸다. 실제 `<button>`은 shadow root에 있고 글자는 호스트의 slot으로 보이는 구조라 `innerText`가 비어 있었다. 스냅샷에서도 이름 없는 버튼이었고 `find`로 지정할 수 없었다. 실패 테스트로 재현해 slot에 보이는 글자를 이름으로 쓰게 고쳤고(`0fbc35c`), 그 테스트에서 드러난 두 번째 문제도 같이 고쳤다. slot에 들어간 글자 위의 클릭 지점은 호스트로 hit-test되는데 호스트는 버튼의 자손이 아니어서 "다른 요소에 가려 있다"고 거절됐다.
- **2차(7개 과제, 최종 빌드 `0fbc35c`):** 가려짐 답 11건 모두에 컨트롤이 실렸고 7건은 세 호출 안에 눌렸다. 위 동의창은 동의·필수만 버튼 둘이 이름으로 실려 모델이 바로 눌렀고, 그 사이트 스냅샷의 shadow 안 버튼 가운데 이름 없는 것은 0개였다. 한 필터 대화상자 과제는 실패 호출이 7 → 14건으로 많았는데, 내용은 같은 이름의 체크박스와 버튼이 함께 있어 `find`가 고르지 않은 경우 5건과 사이트의 대기 조건 미충족이었고 이번 수정이 닿는 경로가 아니었다.
- **`V2-10` 간헐 실패의 원인:** 게시 PR의 첫 CI가 사이드 패널 테스트 `V2-10`에서 실패했다(전날 로컬에서 한 번 본 것과 같은 실패). 테스트가 세션을 만든 직후 답글의 첫 이벤트를 보내면서 그 메시지를 fixture의 메시지 목록에는 넣지 않았다. 패널이 새 세션의 로그를 처음 동기화하며 메시지 목록을 다시 읽는 일이 그 이벤트보다 늦으면, 답글이 없는 목록이 화면의 답글을 지웠고 다시 그려 줄 이벤트가 없어 시간 초과가 났다. 로그 응답을 500 ms 늦춰 그 순서를 강제하면 매번 재현됐다(보였다가 사라짐). 실제 서버의 목록은 진행 중인 답글을 담고 있으므로 fixture에도 넣게 고쳤고, 강제한 순서에서 6회, 원래 조건에서 그 파일 전체 5회(65개)를 통과했다. 제품 코드는 바꾸지 않았다.
- **검증:** 최종 커밋에서 Extension 단위 테스트 107 files / 1,383 tests, `tsc --noEmit`, E2E 타입 검사, `tests/e2e/issue8-content.spec.ts` 16개, 전체 E2E **332개 통과 / 9개 선택 실행 제외**(11.1분), `node scripts/ci-checks.mjs` 통과.

### 이 PC 설치 업데이트 (운영배포, 2026-12-12)

이 PC의 운영 설치(`%LOCALAPPDATA%\AgentBrowser`, 0.9.0)를 게시본으로 올렸다.

- **사전 확인:** 운영 Bridge(0.9.0, 포트 4317)에 확장이 연결돼 있지 않았고 진행 중인 작업과 관리 런타임 기록(`runtimes: {}`)이 없어 `runtime stop-all`은 필요 없었다.
- **리허설:** 운영 설치를 임시 폴더에 복사해 설치 ID·포트(4391)를 바꾸고 Startup 없이 게시본 `setup.ps1`을 실행했다. `Version 0.9.1`, `Kept`·`Skipped` 없음, 토큰(해시 비교)·페어링된 확장 ID·`wsl-main` 프로필(`runtime.json` 바이트 동일) 보존, `status`의 `serverVersion: 0.9.1`, `doctor` `ok: true`를 확인하고 복사본의 `uninstall.ps1 -RemoveData`로 제거했다. 리허설 전후로 운영 설치의 상태 파일·설정·`runtime.json`·Startup 바로 가기·Bridge 프로세스는 그대로였다.
- **리허설 중 내 실수와 정리:** 복사본의 `status`·`doctor`를 처음 부를 때 `WSLENV`에 경로 변환 표시(`/p`) 대신 `/w`를 써서 데이터 폴더 경로가 변환되지 않았다. 그 결과 CLI가 `C:\mnt\c\…\rehearsal\data`에 새 설정 파일 하나를 만들고 인증 실패를 보고했다. 내가 만든 그 폴더(`C:\mnt\c\Users\USER\AppData`, 파일 1개)만 지웠고, 같은 위치에 2026-08-02부터 있던 다른 도구의 폴더는 건드리지 않았다. `/p`로 다시 불러 위 결과를 얻었다. 운영 설치에는 영향이 없었다.
- **운영 설치:** `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir <운영 폴더>` 결과: `Version 0.9.1`, 포트 4317, Startup 바로 가기 유지(해시가 설치 기록과 같음), `Kept`·`Skipped` 없음. 토큰(해시 비교)·페어링된 확장 ID·`wsl-main` 프로필(`runtime.json` 바이트 동일)이 그대로이고, 새 Bridge(`app\0.9.1-e9d5be532b70`)가 4317에서 듣는다. `status`는 `serverVersion: 0.9.1`, `doctor`는 `ok: true`(Bridge 0.9.1 인증, WSL 사전 조건 통과, 프로필의 OpenCode는 v2 2.5.1, 런타임은 중지 상태)다. 설치된 확장 폴더의 manifest는 0.9.1이다. 이전 버전 폴더는 `app\0.9.0-…`만 남았다. OpenCode 런타임은 시작하지 않았다.
- **확장 반영:** 설치된 확장 폴더의 파일은 0.9.1로 바뀌었다. 확장은 자기보다 높은 버전의 Bridge에 처음 연결하면 스스로 한 번 다시 읽으므로(`reloadIfOutdated`), Chrome의 확장이 Bridge 0.9.1에 연결되는 때에 0.9.1로 바뀐다. 확인 시점(업데이트 직후와 그 몇 분 뒤)에 확장이 Bridge에 연결돼 있지 않아 이 PC에서 그 전환을 직접 보지는 못했다. `chrome://extensions`에 버전이 0.9.0으로 남아 있으면 거기서 새로고침을 한 번 누르면 된다. 확장이 0.9.0인 동안에는 확장 쪽 변경(가려진 대상의 컨트롤, 웹 컴포넌트 버튼 이름, 키 이름·일시 정지)이 적용되지 않는다.

## 실패 호출 줄이기 — 구현·실사이트 재측정 (v0.9.1에 포함, 2026-12-12)

v0.9.0 실사이트 측정에서 브라우저 도구 호출의 약 20%가 실패로 끝난 것을 줄이려는 묶음이다. [PR #84](https://github.com/jihoon22-lee/agent-browser/pull/84)를 병합 커밋 **`0d52a0aae08af4051c2adec2eac44f3ae8fa93cc`** 로 main에 반영했다. PR의 마지막 커밋 `28eb32d` CI는 Linux 14m47s·Windows 28m14s로 통과했다(첫 push의 Linux 작업은 새 E2E 테스트의 타입 오류로 실패해 고쳤고, 그 뒤 `pnpm --filter agent-browser-e2e check`와 CI의 Node 회귀 묶음 133개를 로컬에서도 돌렸다). 같은 100개 과제로 다시 재서 **겨냥한 실패 종류는 줄었지만 전체 실패율·모델 왕복·토큰·성공 판정은 실행 간 변동 범위 안**이라는 결과를 얻었다. v0.9.1로 게시했다(위).

### 만든 것

- **attach 없이 온 첫 호출(OpenCode v2 세션):** 작업이 한 번도 없던 대화의 첫 페이지 호출이 `operationId` 없이(또는 지어낸 ID로) 오면 Bridge가 활성 탭을 붙이고, 읽기·이동이면 그대로 실행해 결과의 `data.attached`에 붙인 탭과 `operationId`를 싣는다. 쓰기는 실행하지 않고 붙인 탭의 스냅샷과 함께 돌려준다(`STALE_ELEMENT`, 다시 보내면 실행). 사용자가 Stop한 뒤, v1 호출자, 끝난 작업 ID에는 적용하지 않는다.
- **가려진 대상:** `ELEMENT_NOT_INTERACTABLE`의 `details.coveredBy`에 가리는 층의 글과 컨트롤(8개까지, 바로 쓸 수 있는 ref 포함)을 싣는다. 제품이 대신 누르지는 않는다.
- **뜻이 분명한 호출 받기:** 조건 없는 `browser_wait`(시간만)은 일시 정지, 목록으로 쓴 `waitFor`, 요소 ref가 아닌 `ref`가 붙은 스크롤, `Down`·`Return`·`Shift+Tab` 같은 키 이름, 이름이 맞지 않는 `find`에 가까운 이름 후보.
- **분류 도구:** `tests/agent/live/failed-calls.mjs`가 측정 폴더의 실패 호출을 14종으로 나눠 건수만 출력한다(과제 ID·메시지·페이지 글 없음).
- **만들지 않은 것(구현 전 기록 검토로 뺌):** 조건을 못 채운 `waitFor`를 성공으로 돌려주기(31건 모두 모델이 같은 동작을 반복하지 않아 줄일 왕복이 없었다), 낡은 ref 자동 복구(72건 중 24건은 이미 고쳐졌고 48건은 스냅샷이 붙어 있었으며, 다른 요소를 조작할 위험이 있다), 가려진 대상에 대한 키 입력 허용, 반복 실패 단계 올리기(같은 호출의 반복은 5건), 꺼진 기능의 도구 숨기기(Bridge는 `tools/list` 시점에 설정을 모른다).

### 측정 방법 (실행 전에 정한 규칙)

- 대조군은 main `3a256ad`, 새 빌드는 `d82d4c8`. 같은 100개 과제(`probe-…/set.json`, 쉬움 27·보통 48·어려움 25), 허용 모델, OpenCode 2.5.1, 격리 Chromium. 두 실행을 2026-12-12 00:51~03:20 KST에 동시에(각 브라우저 2개) 돌렸다. 두 빌드 모두 `0.9.0`으로 표시되므로 기록된 빌드 경로로 구분했고, 본 실행·재실행 로그의 `Builds:` 줄이 각자의 빌드를 가리킴을 확인했다.
- 모델 공급자의 일시 장애(HTTP 503·520·400)로 끝난 실행이 대조군 12개·새 빌드 18개 나와, 규칙대로 그 과제만 양쪽에서 한 번씩 다시 돌려 원래 기록을 대체했다(원본은 `_provider-ended/`). 재실행에서도 대조군 1개는 HTTP 400으로 끝났고 그대로 뒀다. 재실행은 본 실행 뒤 다른 부하에서 돌았으므로, 어느 쪽에서도 재실행하지 않은 79개만의 수치를 함께 적는다.
- 실패는 한 분류 도구로 양쪽을 같이 셌고, `ok`인데 기대 조건을 못 채운 호출도 실패에 넣었다. 사이트가 막은 과제는 그대로 셌다(대조군 12·새 빌드 14, 시간 초과 1·2).
- **변동 기준:** 전날의 최종 빌드 실행(`15c2b1f`, 2026-12-11)과 오늘의 대조군은 거의 같은 빌드인데(차이는 보여 준 적 없는 ref의 답 수정), 실패율 22.09% → 21.03%(−1.05 pp), 호출 수 2,404 → 2,011, 가려짐 145 → 93, 낡은 ref 72 → 35, 사이트 46 → 14, 성공 판정 42 → 50(100개 중 32개의 판정이 바뀜)으로 달랐다. 이보다 작은 차이는 효과로 보지 않는다. 두 실행은 커밋과 동시 부하가 같지 않으므로 이 기준에는 그 차이도 들어 있다.
- 고친 항목은 이 100개 과제의 실패 기록에서 골랐으므로, 아래는 같은 표본에서 다시 잰 결과다.

### 결과

| 지표 | 대조군 `3a256ad` | 새 빌드 `d82d4c8` | 차이 |
|---|---:|---:|---:|
| 브라우저 호출 | 2,011 | 2,130 | +119 |
| 실패 호출(기대 미충족 포함) | 423 | 414 | −9 |
| **실패율** | **21.03%** | **19.44%** | **−1.6 pp** |
| 실패율, 재실행 없던 79개 과제(실패 호출만) | 22.28% (356/1,598) | 19.36% (321/1,658) | −2.9 pp |
| 과제당 실패(중앙값 / 최대) | 2.5 / 48 | 2.5 / 26 | 0 / −22 |
| 실패가 없던 과제 | 15 | 21 | +6 |
| **첫 호출 성공** | **64** | **88** | **+24** |
| 첫 성공까지 호출 수(중앙값) | 3 | 2 | −1 |
| 모델 단계(중앙값) | 18 | 19 | +1 |
| Bridge 호출(중앙값) | 16 | 18 | +2 |
| 토큰(중앙값) | 66,215 | 71,113 | +4,898 |
| 소요 시간(중앙값) | 127.9 s | 126.8 s | −1.1 s |
| **성공 판정(WebJudge, 허용 모델)** | **50** | **45** | **−5** |

| 실패 종류 | 대조군 | 새 빌드 | 차이 |
|---|---:|---:|---:|
| 첫 호출 보류(새 종류) | 0 | 13 | +13 |
| operationId 없음·틀림 | 37 | 1 | −36 |
| 인자 형식 | 41 | 9 | −32 |
| 기타(도구 스키마 거절 등) | 31 | 10 | −21 |
| 가려짐 | 93 | 116 | +23 |
| 보여 준 적 없는 ref | 5 | 11 | +6 |
| 낡은 ref | 35 | 34 | −1 |
| 동작 뒤 조건 미충족 | 37 | 50 | +13 |
| 조건 미충족(wait) | 31 | 35 | +4 |
| 사이트(시간 초과·미지원 페이지) | 14 | 36 | +22 |
| 대상 없음 | 42 | 46 | +4 |
| 조작 불가 | 16 | 16 | 0 |
| 꺼진 기능 | 18 | 15 | −3 |
| 결과 불명 | 22 | 19 | −3 |

- **변동 기준을 넘은 것:** 첫 호출 성공 64 → 88(기준 +4), operationId 실패 37 → 1(기준 −18; 새로 생긴 첫 호출 보류 13건을 빼면 순감 23건), 인자 형식 41 → 9(기준 +4). 첫 호출 실패는 34건(operationId 22·인자 형식 10·기타 2)에서 11건으로 줄었고 남은 11건은 모두 보류다. 첫 호출 33건이 `data.attached`로 탭을 붙여 그대로 실행됐다.
- **첫 호출 보류 13건의 내용:** 쓰기가 든 것(click 2, 스냅샷 뒤 click·fill을 넣은 batch 3)은 5건뿐이고, `tabs list` 단계만 든 batch 3건(batch에서 원래 받지 않는 단계), `tabs attach` 단계만 든 batch 2건, batch 안에 batch를 넣은 것 3건이었다. 보류 뒤 바로 다음 호출이 성공한 것은 7건이다. attach만 든 batch는 보류할 동작이 없으므로 측정 뒤에 그대로 실행하게 고쳤다(아래).
- **기타 31 → 10은 기준 안이다.** 같은 종류가 전날 최종 빌드와 오늘 대조군 사이에서 17 → 31로 움직였다. 내용은 대부분 OpenCode가 도구 스키마에서 거절한 호출(`maxChars`·`steps`·`waitFor` 형식)과 없는 도구 이름이다.
- **기준 안이라 효과로 보지 않는 것:** 전체 실패율(−1.6 pp, 기준 1.05 pp와 같은 크기), 과제별 실패 수(줄어든 과제 43·늘어난 과제 40·같은 과제 17), 가려짐 +23·사이트 +22·동작 뒤 조건 미충족 +13(사이트·조건 미충족 세 종류의 증가 39건 중 30건이 한 쇼핑 사이트의 과제 10개에서 나왔다: 21 → 51).
- **줄지 않은 것:** 모델 단계·Bridge 호출·토큰은 줄지 않았다(단계가 줄어든 과제 42·늘어난 과제 49·같은 과제 9). 양쪽 모두 성공한 34개 과제에서도 단계 중앙값은 15 → 15다.
- **성공 판정:** 50 → 45(쉬움 21 → 16, 보통 22 → 22, 어려움 7 → 7). 브라우저 호출 없이 한 단계로 끝난 실행(대조군 2·새 빌드 1, 모두 실패 판정)도 그대로 셌다. 짝지어 보면 둘 다 성공 34, 대조군만 16, 새 빌드만 11이고 부호 검정 p = 0.44(쉬움만 6 대 1, p = 0.125)다. 같은 빌드끼리도 32개의 판정이 바뀌었으므로 악화로도 개선으로도 읽지 않는다. 대조군만 성공한 16개를 하나씩 확인했을 때 새 동작과 관련됐을 수 있는 것은 가려짐 안내가 모자랐던 3개(아래)였고, 나머지는 사이트 차단·검색 결과 차이·모델의 다른 선택이었다.
- **가려짐 안내가 덜 쓰인 이유:** 가려짐 116건 중 89건에 컨트롤이 실렸지만 모델이 바로 다음 호출에서 그 ref를 쓴 것은 17건(세 호출 안 19건)이었다. 잘 쓰인 곳은 설문·필터 대화상자였고, 기록에서 세 가지 빈틈을 확인했다. (1) 27건은 컨트롤이 비어 있었다. 동의 관리 도구는 빈 배경막이 클릭을 받고 버튼은 그 옆 배너에 있는데 층을 배경막에서 멈춰 찾았다. (2) 한 사이트의 소식지 팝업(두 과제 20건)은 닫기 표시가 이름·역할 없는 아이콘이라 목록에 없었고, 모델은 닫기 표시를 이름으로 찾다 시간 한도까지 갔다. (3) 웹 컴포넌트 대화상자의 slot에 들어간 버튼을 찾지 못했다.

### 측정 뒤에 고친 것 (재측정하지 않음)

위 세 빈틈과 attach만 든 첫 batch를 실패 테스트부터 고쳤다(`275e69f`, `738a045`, `73915a0`과 그 뒤 커밋). 100개 재측정에는 들어 있지 않다.

- dialog·고정 층인데 컨트롤이 없으면 배경막으로 보고, 같은 부모 아래에서 그 위에 쌓인 dialog·배너의 컨트롤을 싣는다. 실제 공개 사이트 5곳에서 배경막이 클릭을 받는 것을, 그중 3곳에서 구조(배경막과 배너가 형제, 같은 z-index, 배너가 뒤)를 격리 Chromium으로 확인하고 같은 구조의 fixture로 재현했다. 배경막 아래에 쌓인 도구 모음과, 오버레이가 아닌 요소(배지) 옆의 버튼은 싣지 않는다.
- 컨트롤과 글을 화면에 보이는 구성(shadow root, slot 배정)으로 찾는다.
- 스냅샷이 싣는 것과 같은 범위(포인터 커서만 가진 `clickable` 포함)를 싣고, 이름 없는 것은 id·class를 `hint`로 단다. 이름 있는 버튼이 먼저 오고, 가리는 요소 자신(포인터 커서를 가진 배경막·배지)은 이름이 없으면 컨트롤로 세지 않는다.
- `tabs attach` 단계 하나뿐인 첫 batch는 탭을 붙이고 그대로 실행한다(보류하지 않음).
- **실사이트 확인(측정 아님, 1회):** 컨트롤이 비었던 사이트의 과제 8개를 `275e69f` 빌드로 한 번 돌렸다. 가려짐 답 13건 모두에 컨트롤이 실렸고(빈 것 0건), 동의·거부 버튼이 목록에 나왔으며 4건은 세 호출 안에 그 ref를 눌렀다. 같은 8개 과제의 가려짐은 재측정 때 대조군 17건·새 빌드 27건이었다. 한 사이트의 동의창은 링크 하나만 실렸다(원인은 게시 전 확인에서 찾아 고쳤다. 위 "웹 컴포넌트 버튼의 이름"). `73915a0`(닫기 아이콘 `hint`)과 그 뒤 커밋은 fixture와 Bridge 테스트로만 확인했고 실사이트에서는 돌리지 않았다.
- **남은 것:** 겹친 이중 슬라이더에서 한쪽 입력이 다른 쪽에 가려지는 경우(9건), 캔버스 시뮬레이션의 접근성 요소(14건)는 그대로다.

### 검증 (Linux, 실제 실행)

- Bridge `cargo test` 전체(lib 305개), `cargo clippy --all-targets -- -D warnings`, Extension `tsc --noEmit`·단위 테스트 107 files / 1,383 tests, `node scripts/ci-checks.mjs`, `tests/agent/live/failed-calls.test.mjs` 3개 통과.
- `tests/e2e/issue8-content.spec.ts` 15개 통과(측정 뒤 더한 3개는 수정 전 실패 확인: 컨트롤 없음 2건, `hint` 없음 1건. 포인터 커서 배경막과 이름 있는 버튼 우선도 고치기 전 실패 확인). attach만 든 첫 batch는 Bridge 테스트 `r6_a_first_write_attaches_and_returns_the_page_without_acting`에 더해 고치기 전 실패를 확인했다.
- 전체 E2E: 최종 코드 커밋 `79eb1bb`에서 **331개 통과 / 9개 선택 실행 제외**(10.3분, Chromium 156.0.8078.4 headless, debug Bridge). 그 앞의 `73915a0`도 같은 결과였다. `738a045`의 전체 실행은 판정 작업 두 개가 같이 돌던 중에 329개 통과·1개 실패였다. 실패한 것은 이번 변경과 무관한 사이드 패널 테스트 `V2-10`(이벤트 스트림 재연결 중의 답글)으로, 그 테스트만 30회·그 파일 전체 3회를 다시 돌려 모두 통과했다. 원인은 게시 전에 재현해 테스트를 고쳤다(위 "`V2-10` 간헐 실패의 원인").
- 측정·확인 폴더(`tests/agent/results`, ignored, 15,573 files)와 추적 파일 580개에서 허용 모델 공급자의 키·주소·호스트·표시 이름·모델 ID·모델 이름을 바이트 단위로 찾아 모두 0건이었다(건수만 확인).
- **실행하지 않은 것:** 이 PC의 Windows exe와 실제 Windows Chrome에서의 이번 변경 확인(CI의 Windows 작업이 Windows Bridge 테스트와 Windows E2E를 실행), 측정 뒤 수정분의 100개 재측정.

## v0.9.0 게시 뒤 main에 반영한 것 (v0.9.1에 포함, 2026-12-11)

[PR #83](https://github.com/jihoon22-lee/agent-browser/pull/83)을 병합 커밋 **`ff1adcd1a8927a235e466e8cfe1aac9b4ae40764`** 로 main에 반영했다. PR의 마지막 커밋 `2df7177` CI는 Linux 15m09s·Windows 28m32s, 병합 커밋의 main CI는 Linux 16m22s·Windows 24m51s로 모두 통과했다. v0.9.1로 게시했다(위).

- **보여 준 적 없는 ref의 답이 없는 부분을 가리키던 문제:** v0.9.0의 `resolveRef`는 스냅샷 표의 범위를 벗어난 번호면 언제나 `elementOffset`을 안내했고 Bridge가 그 위치의 스냅샷을 붙였다. 게시 뒤 검토에서 두 경우를 실패 테스트로 재현했다. 요소 45개를 전부 보여 준 스냅샷의 `e50`은 `elementOffset=45`를 안내받아 빈 목록이 붙었고, `query`(또는 `since`)로 걸러 낸 스냅샷의 번호는 거르지 않고 찍는 후속 스냅샷의 위치와 맞지 않았다. 거르지 않은 스냅샷의 목록이 더 이어질 때(또는 `elementOffset`으로 건너뛴 앞부분의 번호일 때)만 안내하고, 그 밖에는 `details.elementOffset` 없이 평소의 첫 부분 스냅샷이 붙도록 고쳤다. 크기 제한(`snapshot-size-limited`)으로 잘린 뒤쪽 번호는 표에 남아 있어 보여 준 적 없는데도 해석되던 것을 같은 답으로 맞췄다.
- **검증(Linux, 실제 실행):** `extension/test/snapshot-bounds.test.ts` 7개(새 테스트는 수정 전 `expected 45 to be undefined`로 실패 확인), Extension 단위 테스트 전체 107 files / 1,366 tests, `tsc --noEmit`, Bridge `a_ref_past_the_listed_elements_gets_the_next_part_of_the_list`(안내가 있는 경우와 없는 경우, 단일 fill과 batch), 실제 Linux Bridge·확장·Playwright Chromium의 `tests/e2e/issue8-content.spec.ts` 10개 통과. Windows exe와 실제 Windows Chrome에서는 직접 실행하지 않았다(CI의 Windows 작업은 이를 대신하지 않는다). v0.9.0 게시본과 이 PC의 설치에는 들어 있지 않다.
- **iframe 안의 목록(병합 뒤 추가한 테스트):** 실사이트에서 실패가 반복된 곳이 iframe 양식이었는데 위 테스트는 모두 한 프레임짜리여서, 버튼 3개가 있는 부모 페이지의 같은 출처 iframe에 입력 칸 45개를 두고 `e41`을 쓰는 경우를 `tests/e2e/issue8-content.spec.ts`에 더했다. 요소 한도는 프레임마다 세어 부모의 버튼이 iframe의 40개를 줄이지 않았고, 답은 `elementOffset: 40`을 싣고 붙은 스냅샷이 그 프레임의 `field41`을 `…e41`로 보여 줬으며 그 ref로 입력이 들어갔다. 제품 코드 변경 없이 통과했다(같은 파일 11개 통과). `elementOffset`은 모든 프레임에 같이 적용되므로 이때 붙는 스냅샷에 부모 프레임의 요소는 나오지 않는다.
- **main CI의 fixture 테스트 실패:** 게시 기록만 담은 커밋 `1cf3112`의 [main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/48774459628) Linux 작업이 `tests/fixtures/opencode-v2.test.mjs`의 MCP 재연결 테스트에서 실패했다(`pending`을 기대했으나 `connected`). fixture가 재연결을 5 ms 뒤에 끝내는데 테스트는 그 사이에 다음 요청으로 `pending`을 읽어야 해서, 느린 실행기에서 요청이 타이머보다 늦었다. 제품 코드와 무관한 테스트의 타이밍 경합이며, v0.9.0 ZIP을 만든 병합 커밋 `94f8134`의 CI는 통과했다. 테스트가 재연결의 끝을 직접 잡고 있다가 풀도록 고치고(`state.mcpHeld`), 타이머로 끝나는 경로는 정해진 대기 대신 상태가 바뀔 때까지 확인한다. 같은 파일을 로컬에서 세 번 실행해 9개 모두 통과했다.
- **병합 뒤 main CI:** iframe 테스트와 병합 기록을 담은 `eaba347`의 main CI는 Linux 14m30s·Windows 26m32s로 통과했다.
- **B10 간헐 실패 조사 종료:** `docs/plans/browser-quality-followup.md`에 남아 있던 마지막 항목(게시판 B10의 `first-frame-visible` 간헐 timeout)을 닫고 계획 문서를 지웠다. 2026-11-19에 작업 탭을 앞으로 가져온 뒤 표시를 확인하도록 시험을 고친 뒤로, 그날 이후 실패한 CI 실행 19건의 실패 로그를 모두 확인했고 B10이 실패한 것은 그 수정 전의 실행 1건(`44507323493`)뿐이었다. 지금 `docs/plans/`에 미완료 계획은 없다.
- **이전 검증 흔적 정리:** Windows `%LOCALAPPDATA%`의 `AgentBrowser-verify-016*` 폴더 5개(2026-10-12~13의 v0.1.6 설치 검증 사본, 약 56 MB)와 `Temp\AgentBrowser-dev-e2e-*` 1개(2026-12-11 Windows exe 검증의 격리 home)를 지웠다. 지우기 전에 그 경로에서 실행 중인 프로세스가 없고 시작프로그램에는 실제 설치의 바로 가기 하나만 있음을 확인했다. 실제 설치(`AgentBrowser`), 설치 프로그램 캐시(`AgentBrowser-Setup`), 검증용 상시 폴더(`AgentBrowser-dev`)는 그대로 뒀다.
- **보관한 측정 결과의 비밀정보 확인:** `tests/agent/results`(ignored, 8,252 files)와 `release/`(42 files), 추적 파일 579개에서 허용 모델 공급자의 키·주소·호스트·표시 이름·모델 ID·모델 이름을 바이트 단위로 찾아 모두 0건임을 확인했다(값은 출력하지 않고 건수만 확인).

## v0.9.0 — 게시 완료 (2026-12-11)

[v0.9.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.9.0)을 정식 Release(Latest, prerelease 아님)로 **2026-12-11 11:31:51 UTC / 20:31:51 KST**에 게시했다. 주석 태그는 [PR #82](https://github.com/jihoon22-lee/agent-browser/pull/82)의 main 병합 커밋 **`94f8134641d58184b5f48d8ad613082f450438f5`** 를 가리킨다. 모델 왕복을 줄이는 변경 묶음이다.

- **배포 ZIP:** **4,951,714 bytes / 40 files**, SHA256 **`da585a7c56cdaff98a7421318f83172ba10fc480f78d8002d7eb5ca9a6b4ea55`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/48769317145)의 Windows 작업이 만든 아티팩트다. main CI는 Linux 14m27s·Windows 27m49s, PR의 마지막 커밋 `dfe2c9b` CI는 Linux 16m20s·Windows 28m07s로 모두 통과했다.
- **게시본 검증:** CI 아티팩트에서 `package-manifest.json`(39개 파일 SHA-256 일치, `Version: "0.9.0"`), `extension/manifest.json`(`0.9.0`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.9.0`, 격리 home)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트가 같고 `sha256sum -c`가 통과함을 확인했다.
- **실행하지 않은 것:** 게시본 `AgentBrowser-Setup.exe`의 화면 조작과 설치 GUI·PowerShell 회귀(설치 프로그램은 이번 버전에서 바꾸지 않음), 실제 Windows Chrome의 headed 사이드 패널 스크립트, 측정 빌드 뒤에 넣은 두 변경(batch 단계의 `arguments`, 잘린 목록 뒤의 ref)을 반영한 실사이트 재측정.

### 이 PC 설치 업데이트 (운영배포, 2026-12-11)

사용자 결정(2026-12-11)에 따라 이 PC의 운영 설치(`%LOCALAPPDATA%\AgentBrowser`, 0.8.0)를 게시본으로 올렸다.

- **리허설:** 운영 설치를 임시 폴더에 복사해 설치 ID·포트(4391)를 바꾸고 Startup 없이 게시본 `setup.ps1`을 실행했다. `Version 0.9.0`, `Kept`·`Skipped` 없음, 토큰(해시 비교)·페어링된 확장 ID·`wsl-main` 프로필 보존, `status`의 `serverVersion: 0.9.0`, `doctor` `ok: true`를 확인하고 복사본의 `uninstall.ps1 -RemoveData`로 제거했다. 0.8.0이 쓴 `runtime.json`에는 `codeMode` 항목이 없고 0.9.0이 그대로 읽었다(없으면 꺼짐). 리허설 전후로 운영 설치의 상태 파일·`runtime.json`·Startup 바로 가기·Bridge 프로세스는 그대로였다.
- **운영 설치:** 관리 런타임 기록이 없어(`runtimes: {}`) `runtime stop-all`은 필요 없었다. `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir <운영 폴더>` 결과: `Version 0.9.0`, 포트 4317, Startup 바로 가기 유지(해시가 설치 기록과 같음), `Kept`·`Skipped` 없음. 설치 ID·토큰(해시 비교)·페어링된 확장 ID·`wsl-main` 프로필(`runtime.json` 바이트 동일)이 그대로이고, 새 Bridge(`app\0.9.0-8f2b4f3b6501`)가 4317에서 듣는다. `status`는 `serverVersion: 0.9.0`, `doctor`는 `ok: true`(Bridge 0.9.0 인증, WSL 사전 조건 통과, 프로필의 OpenCode는 v2 2.5.1, 런타임은 중지 상태)다. 설치된 확장 폴더의 manifest는 0.9.0이다. 이전 버전 폴더는 `app\0.8.0-…`만 남았다. OpenCode 런타임은 시작하지 않았다.
- **남은 사용자 동작:** `chrome://extensions`에서 AgentBrowser 확장 새로고침 한 번. 확인 시점에 확장은 Bridge에 연결돼 있지 않았다.

### 측정과 검증 기록

범위와 변경 내용은 [CHANGELOG](../CHANGELOG.md)의 0.9.0 항목, 동작 계약은 [browser-capabilities.md](./browser-capabilities.md)·[protocol.md](./protocol.md), Code Mode는 [v2 호환성 문서](./opencode-v2-compatibility.md#code-mode-설정-bridge가-시작한-v2-런타임-2026-12-11)에 있다. 아래는 실제로 실행한 것과 실행하지 않은 것이다.

### 합성 업무 측정 (허용 모델, OpenCode 2.5.1, Linux Bridge·Playwright Chromium)

결과만으로 채점하는 업무 6종을 5회씩 실행했다(`tests/agent/run-suite.mjs`, [testing.md](./testing.md#결과-채점-업무--task)). 모델에는 합성 fixture만 보냈다. 값은 중앙값 [최소–최대]이며, 회당 편차가 커서 업무별 차이는 대부분 편차 범위 안이다(`compare-suites.mjs` 판정). 소요 시간은 공급자 부하가 실행마다 달라 arm 사이에 비교하지 않는다. 도구를 한 번도 부르지 않고 끝난 실행은 다시 돌리지 않고 실패로 센다.

| arm | 빌드 | 성공 | 모델 단계 | Bridge 호출 | 토큰 | cacheRead |
|---|---|---|---|---|---|---|
| 기준 | v0.8.0 | 29/30 | 10 [1–29] | 9 | 20,900 | 44,928 |
| native (기본) | `15c2b1f` | 30/30 | 8 [5–13] | 7 | 16,818 | 34,080 |
| Code Mode (설정 켬) | `15c2b1f` | 25/30 | 7 [1–12] | 7.5 | 9,628 | 16,960 |

업무별 모델 단계(기준 → native → Code Mode)와 성공:

| 업무 | 기준 | native | Code Mode |
|---|---|---|---|
| search-detail | 9 (5/5) | 6 (5/5) | 6 (5/5) |
| order-form | 19 (5/5) | 9 (5/5) | 8 (5/5) |
| board-collect | 7 (5/5) | 5 (5/5) | 6 (5/5) |
| compare-cart | 13 (4/5) | 10 (5/5) | 8 (4/5) |
| settings-tabs | 20 (5/5) | 10 (5/5) | 7 (1/5) |
| inbox-track | 9 (5/5) | 8 (5/5) | 7 (5/5) |

- **native:** 기준의 실패 1건은 도구를 부르지 않은 실행이다. 양식 업무(order-form·settings-tabs)의 단계가 절반으로 줄었다.
- **Code Mode 기본값 결정:** 측정 전에 정한 규칙은 "native보다 성공이 낮지 않고 전체 모델 단계 중앙값이 20% 이상 낮으며 한 업무도 1단계 넘게 나빠지지 않을 때만 v2 기본값으로 한다"였다. 성공이 낮고(25/30 대 30/30) 단계 차이는 12.5%여서 **기본 꺼짐(설정으로 켬)** 으로 둔다. native와 Code Mode는 같은 빌드로 같은 시각에 나란히(각 병렬 1) 실행했다.
- **Code Mode 실패 5건의 내용:** 3건은 모델이 도구를 부르지 않고 도구 결과처럼 보이는 글만 쓴 실행이다(native는 30회 중 0건). settings-tabs의 2건은 스크립트가 마지막 선택·저장 클릭의 결과를 확인하지 않고 끝내, 반영되지 않은 설정을 완료로 보고했다. 토큰은 native보다 43% 적었다.
- **중간 arm:** 안내문·힌트를 넣은 중간 빌드(`a275370` Bridge, `ddd7d08` 확장)는 28/30, 모델 단계 8이었다(거절 1건, 표를 잘못 읽은 1건).

### 공개 벤치마크 측정 (Online-Mind2Web, 실사이트)

같은 과제 100개(easy 27, medium 48, hard 25)를 기준 빌드(v0.8.0)와 변경 후 빌드(`15c2b1f`, native)로 한 번씩 실행했다. 허용 모델, OpenCode 2.5.1, Linux Bridge, 격리된 Playwright Chromium, 과제마다 새 프로필이다. 과제 집합은 사전 방문에서 차단·접속 불가였던 원본 38개(차단 33, 접속 불가 5)를 같은 난이도의 다른 과제로 바꾼 고정 목록이다. 로그인·계정 생성·결제·제출은 하지 않았고, 과제 원문과 실행 기록은 ignored 결과 폴더에만 있다.

판정은 WebJudge를 옮긴 판정기(`tests/agent/live/judge.mjs`)를 허용 모델로 돌린 것이다. 원본과 판정 모델이 다르고 과제 일부를 바꿨으므로 **공개 리더보드 수치와 비교할 수 없다.** 두 arm 사이의 비교로만 읽는다.

| 난이도 | 과제 | 성공 (기준 → 변경 후) | 모델 단계 | Bridge 호출 | 토큰 | 소요(초) |
|---|---|---|---|---|---|---|
| easy | 27 | 19 → 20 | 15 → 9 | 14 → 8 | 54,966 → 45,048 | 71.5 → 74.6 |
| medium | 48 | 18 → 20 | 28 → 19 | 27 → 18 | 100,989 → 76,544 | 128.0 → 134.4 |
| hard | 25 | 6 → 2 | 35 → 34 | 34 → 32 | 163,429 → 147,971 | 294.7 → 218.6 |
| 전체 | 100 | **43 → 42** | **28.5 → 23** | 27.5 → 22 | 100,989 → 87,192 | 134.1 → 143.1 |

단계·호출·토큰·소요는 과제별 값의 중앙값이다.

- **성공률은 달라지지 않았다.** 과제별로 보면 둘 다 성공 30, 기준만 성공 13, 변경 후만 성공 12, 둘 다 실패 45다. 과제당 1회 실행에서 100개 중 25개의 판정이 arm 사이에 뒤집혔으므로 1개 차이는 실행 편차 안이다. hard의 6 → 2(5개를 잃고 1개를 얻음)도 같은 편차로 설명할 수 있는 크기지만, 개선의 근거는 아니다. 잃은 5개 중 4개의 판정 사유는 도구 실패가 아니라 모델의 과제 수행 오류(둘째 조건 미선택, 다른 상품 선택, 날짜 불일치, 반영되지 않은 지역 조건)였고, 1개는 아래에 적은 지나치게 엄격한 판정이다.
- **모델 왕복은 줄었다.** 모델 단계 중앙값이 19% 줄었고(easy −40%, medium −32%, hard −3%), 과제별로는 60개에서 줄고 31개에서 늘고 9개는 같았다. 실패한 도구 호출은 713/2,983(23.9%) → 528/2,697(19.6%)이다. 기준에서 가장 많던 작업 ID 혼동(`OPERATION_REQUIRED` 136, `OPERATION_INVALID` 92)과 `BROWSER_BUSY`(36)는 변경 후 상위 실패에서 빠지거나 줄었다(`OPERATION_INVALID` 40). 변경 후의 상위 실패는 `ELEMENT_NOT_INTERACTABLE` 162, `TIMEOUT` 86, `STALE_ELEMENT` 72, `ELEMENT_NOT_FOUND` 47이다.
- **소요 시간은 줄지 않았다.** 다만 두 실행은 시간대가 겹쳤고(기준 14:19–16:54, 변경 후 15:36–18:25 KST, 각 병렬 2) 변경 후 실행의 뒷부분은 판정 호출과 함께 돌았으므로, 시간은 arm 사이에 비교하기 어렵다. 둘 다 성공한 30개만 보면 단계 14.5 → 11.5, 토큰 48,897 → 49,387, 소요 62.5 → 73.4초다.
- **공급자가 끝낸 실행:** 기준 1건(화면 캡처 9장째에서 HTTP 400), 변경 후 3건(HTTP 429 1, 응답 중단 1, 공급자의 "tool loop" 오류문이 답으로 돌아온 1)은 위 표에서 실패로 셌다. 이 네 과제를 한 번씩 다시 실행했고(별도 결과 폴더), 기준 1건은 다시 실패, 변경 후 3건 중 2건은 성공했다. 이를 반영하면 43 대 44다. 이 재실행 규칙은 변경 후 실행의 판정을 보기 전에 정했지만, 어느 실행이 공급자 오류로 끝났는지(기준 1, 변경 후 3)를 본 뒤였고 "공급자 오류문이 답으로 돌아온 실행"이라는 기준도 그 한 건을 보고 넣은 것이다. 그래서 기준 수치는 재실행 전의 43 대 42로 둔다.
- **실행 중 차단:** 기준 4건(403 3, 429 1), 변경 후 5건(403 3, 429 2)이 실행 도중 사이트의 접근 차단을 만났다. 차단을 만나지 않은 92개만 세면 41 대 39다. 지역 제한으로 내용이 달라진 사이트(국내 페이지로 전환, "KR 미지원" 안내)는 따로 세지 않고 실패에 들어 있다.
- **시간 초과(과제당 10분):** 기준 2건, 변경 후 4건.
- **판정기:** 허용 모델이 요청 하나에 이미지 8장까지만 받아, 3점 이상 화면이 9장 이상인 과제의 판정이 처음에는 오류로 끝났다(기준 첫 판정에서 5건). 마지막 호출에 점수가 높은 8장만 붙이도록 고쳐 다시 판정했고([testing.md](./testing.md)), 이 제한에 걸린 과제는 기준 15건, 변경 후 9건이다. 판정 오류로 남은 과제는 없다. 판정 13건(기준 8, 변경 후 5)과 arm 사이에 뒤집힌 13건의 판정 사유를 과제·답과 대조해 읽었고, 대체로 납득할 수 있었다. 1건(올바른 결과 화면에 도달했으나 "과정이 지저분하다"는 이유로 실패)은 판정이 지나치게 엄격했다.
- **표본 내 개선:** 아래 슬라이더·select 수정은 이 과제 집합의 기준 실행을 보고 만든 것이다(슬라이더 과제는 80단계 실패 → 8단계 성공).
- **이 실행에서 찾아 고친 것(측정 빌드 뒤, 어느 arm에도 반영되지 않음):** 변경 후 실행의 한 과제(대학 수업 검색, iframe 양식)에서 `STALE_ELEMENT`가 24번 반복됐다. 실패 결과에 붙는 스냅샷은 요소 40개까지인데 필요한 입력 칸이 51개 중 41번째였고, 모델이 번호를 이어 세어 `…e41`을 썼다. 제품은 내준 적 없는 그 ref에 "페이지에 더 없다, 새 스냅샷을 찍으라"고 답하며 같은 40개를 다시 붙여, 같은 실패가 되풀이됐다. `elementOffset`으로 읽은 부분의 ref가 다시 `e1`부터 시작한 것도 혼동을 키웠다. 처음에는 페이지가 계속 다시 그려지는 것으로 보고 같은 빌드로 세 번 재현을 시도했으나, 직접 찍은 스냅샷은 요소를 전부 보여 줘 재현되지 않았고, 실행 기록에서 응답에 `e41`이 한 번도 없었던 것을 확인해 원인을 찾았다. ref 번호를 목록 순서로 바꾸고, 내준 적 없는 번호에는 그 부분을 읽는 방법을 답하며, 실패 결과에 그 부분의 스냅샷을 붙인다(단위·Bridge·Playwright 테스트).
- **모델의 사용 오류로 남은 것(바꾸지 않음):** attach 전에 지어낸 작업 ID 사용, batch 단계에 `tabs attach` 넣기, 동의 창·오버레이에 가린 요소 클릭, 도구를 부르지 않거나 호출을 글로 쓰고 끝낸 실행(변경 후 3건, 기준 1건).

### Code Mode의 실제 시작 경로 (Windows exe, 2026-12-11)

MSVC release exe를 Windows 임시 폴더에 복사해 격리 home·포트로 실제 Windows 프로세스로 실행했다(설치본과 4317 포트는 건드리지 않음).

- **실행한 것:** `codeMode: true` 저장 → `runtime start`(WSL 프로필, OpenCode 2.5.1) 결과 `state: ready`·`apiVersion: v2`, 런타임 기록의 `mcpServer: agentbrowser`. `opencode serve` 프로세스의 overlay에서 `agentbrowser`가 `codemode: true`·`AGENT_BROWSER_CODEMODE=1`(`WSLENV`로 전달)이고 `browser`가 `disabled: true`임을 확인했다. `GET /api/mcp`는 `agentbrowser` connected·`browser` disabled, `doctor --json`의 bridge·wslPrerequisites·executable·opencode·mcp 항목 ok. 허용 모델로 요청 1회: 모델이 `execute`에서 `tools.agentbrowser.browser_tabs({action:"list"})`를 불렀고, Chrome을 붙이지 않은 상태의 결과가 예외가 아닌 값(`ok:false`, `BROWSER_DISCONNECTED`)으로 돌아와 그 값으로 답했다. 끝난 뒤 `runtime stop-all`, 그 폴더의 exe 프로세스만 종료, 폴더 삭제.
- **실행하지 않은 것:** Code Mode에서 실제 Windows Chrome 사이드 패널로 클릭까지 가는 요청, Windows(비 WSL) 프로필의 Code Mode 시작, OpenCode 2.4.5, `execute` 안 확인 폼의 실제 표시와 폼이 열린 동안의 시간 한도. 사이드 패널의 중첩 호출 카드와 "코드 실행 중" 표시는 DOM 테스트만 했다.
- 확장 설정 "코드 모드"는 Linux Chromium의 실제 설정 화면에서 켜고 끄며 Bridge 저장을 확인했고(`scenarios.spec.ts`), 한글 표시를 화면 캡처로 확인했다. 설정을 켠 뒤 OpenCode의 MCP 서버 목록에는 꺼진 `browser` 줄이 남는다.

### 실사이트 기준 실행에서 찾아 고친 것

기준(v0.8.0) 실사이트 실행의 실패 호출을 종류별로 세어 원인을 확인했다. 작업 ID 혼동(`OPERATION_REQUIRED`·`OPERATION_INVALID`)과 이미 작업이 있는 대화의 attach 거절(`BROWSER_BUSY`)이 가장 많았고, 이는 이번 버전의 작업 식별 관용으로 다룬다. 그 밖에 새로 고친 것:

- 요금 계산기의 `<input type="range">`가 `textbox`로 나오고 `browser_fill`이 버튼용 안내로 거절해 한 과제에서 10번 실패했다 → `slider`로 표시하고 fill이 값을 맞춘다.
- `browser_select`가 "Most Helpful"로 "Sort by: Most Helpful"을 고르지 못했고, option 298개 목록에서 실패하면 처음 20개만 알려 줬다 → 온전한 단어로 포함하는 단 하나의 label을 고르고, 실패하면 단어가 겹치는 option부터 알려 준다.

이 두 수정은 아래 실사이트 측정과 같은 과제 집합의 기준 실행을 보고 만든 것이므로, 실사이트 변경 후 수치에는 그만큼 표본 내 개선이 섞여 있다.

측정 빌드(`15c2b1f`) 뒤에 넣어 어느 arm에도 반영되지 않은 변경: 변경 후 실사이트 실행에서 모델이 batch 단계를 `{tool, arguments:{…}}`로 써서 거절된 것을 보고, 그 형태를 단계의 인수로 읽게 했다. 작업을 만든 세션을 상태에 싣는 변경과 패널 연결도 측정 빌드 뒤의 것이지만 모델이 보는 내용은 바꾸지 않는다.

### 검증

- **WSL(Linux 바이너리), 버전 0.9.0:** Bridge 전체 `cargo test --no-fail-fast` 442 통과(1 ignored, 측정 빌드 뒤의 변경 전 기준. 그 뒤 변경은 아래 "측정 뒤 변경의 검증"), clippy `--all-targets -D warnings` 통과. 확장 vitest 107 파일 / 1,364 통과, `tsc --noEmit` 통과. `node --test`(tests/agent·tests/agent/live·tests/fixtures·metrics-report) 118 통과. 판정기 수정 뒤 `tests/agent/live` 37 통과. `scripts/ci-checks.mjs`와 그 테스트, `package_release_test.py` 통과.
- **Playwright 기본 전체(Linux Chromium):** 324 통과, 9 건너뜀, 1 실패. 실패는 `S12 bridge restart and extension reconnect`로, 서비스 워커를 강제로 멈춘 직후의 snapshot이 `FRAME_UNAVAILABLE`(retry safe)로 끝났다. 측정 실행 세 개가 함께 돌던 중이었고(load 10 이상), 그 뒤 단독 5회와 병렬 24회에서는 재현되지 않았다. 원인은 확정하지 못했다.
- **실제 Windows(Windows Node 24.18.1, 설치된 Chrome 158.0.8127.108, MSVC release exe, `scripts/test-windows.sh`):** 전체 실행 298 통과, 10 건너뜀, 6 실패, 20 미실행. 실패 6건은 제품이 아니라 검증 준비의 문제였다. 5건은 Windows 작업 폴더에 `docs/reference/opencode-2.4.5-openapi.json`·`protocol/fixtures/tools-list.json`이 복사되지 않아서였고, 1건(`save-pdf` P01)은 정리 단계에서 MCP 프록시가 Bridge보다 늦게 끝나 분리된 Bridge를 다시 띄우며 home 폴더를 잡은 것이었다(남은 프로세스는 그 폴더의 것만 종료). 준비 스크립트가 두 폴더를 복사하고 하네스가 MCP 프록시를 먼저 끝내도록 고친 뒤, 해당 6개 spec 파일을 다시 실행해 53 통과, 1 건너뜀(선택 권한이 필요한 P01), 남은 프로세스 0. 슬라이더와 "코드 모드" 설정 시험도 Windows에서 통과했다.
- **측정 뒤 변경의 검증(batch 단계의 `arguments` 읽기, 잘린 목록 뒤의 ref):** WSL에서 Bridge 전체 `cargo test --no-fail-fast` 444 통과(1 ignored)·clippy 통과, 확장 vitest 1,365 통과·`tsc --noEmit` 통과, Playwright `issue8-content`·`scenarios`·`batch-flow` 42 통과. 그 뒤 Playwright 기본 전체를 로컬(Linux Chromium)에서 다시 실행해 326 통과, 9 건너뜀, 실패 0이었다(앞의 `S12` 실패는 다시 나오지 않음). 실제 Windows는 이 변경 뒤 로컬에서 다시 돌리지 않았고 PR CI와 main CI의 Windows 작업으로 확인했다.
- **실행하지 않은 것:** 설치 프로그램은 이번 버전에서 바꾸지 않았고 설치 GUI·PowerShell 회귀를 다시 실행하지 않았다. 실제 Windows Chrome의 headed 사이드 패널 스크립트(`opencode-panel.windows.mjs`)는 실행하지 않았다.


## v0.8.0 — 게시 완료 (2026-12-11)

[v0.8.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.8.0)을 정식 Release(Latest, prerelease 아님)로 **2026-12-11 01:26:32 UTC / 10:26:32 KST**에 게시했다. 주석 태그는 [PR #81](https://github.com/jihoon22-lee/agent-browser/pull/81)의 main 병합 커밋 **`b01c9bd92e23ec59e176988f5213f1dab1474108`**을 가리킨다. 범위는 [handoff의 2026-12-10 합의](./handoff.md#2026-12-10-추가-합의-v080-범위)이며, 아래 절은 묶음별로 실행한 검증만 적은 기록이다.

- **배포 ZIP:** **4,808,213 bytes / 40 files**, SHA256 **`63b8d3130dd3671e5425a5644ae6edf683092aeadf46f0f775e7eb8ee81ecc70`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/48686004608)의 Windows 작업이 만든 아티팩트다.
- **CI:** PR #81의 첫 Windows 실행(`37108ab`)은 패키지 단계에서 실패했다(아래 "패키지 문서 링크"). 고친 head `3d7d163`의 [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/48681780865)(Linux 15m11s·Windows 28m22s)와 main CI(Linux 16m14s·Windows 28m07s)는 1차 실행에서 통과했다. main CI 수치: Linux `cargo test` **367 통과 / 1 제외**, 확장 Vitest **106 파일 / 1,342 테스트**, Linux E2E **315 통과 / 9 제외**, Windows Chrome **158.0.8127.108** E2E **317 통과 / 7 제외**, Windows `cargo test` **304 통과 / 8 제외**, `NativeEngineTests` **84 PASS**, `SetupDisplayTests` 4개 글꼴 크기, 관리 경로 검사 통과.
- **게시본 검증:** CI 아티팩트에서 `package-manifest.json`(39개 파일 SHA-256 일치, `Version: "0.8.0"`), `extension/manifest.json`(`0.8.0`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.8.0`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치(`cmp`) 및 `sha256sum -c`를 확인했다. 최종 파일은 `release/v0.8.0-main/`.
- **후보 패키지와 게시본의 관계:** 아래 "게시 후보의 실제 Windows 검증"은 PR CI가 만든 ZIP으로 실행했다. PR CI의 병합 커밋과 배포 커밋은 트리가 같다(`294eb3e`). 두 ZIP은 다시 빌드된 `browser-bridge.exe`·`AgentBrowser-Setup.exe`(크기 동일)와 그 해시를 담은 manifest만 다르고 나머지 37개 파일은 바이트가 같다. 리허설과 실제 설치 업데이트는 게시본으로 했다.
- **실행하지 않은 것:** OpenCode Zen 무료 모델 실행(하루 무료 한도 429, 아래), 2.4.5에서의 실제 모델 라이브 실행, 게시본 `AgentBrowser-Setup.exe` 자체의 화면 조작(후보 ZIP의 것으로 실행), 닫기 수정 뒤의 모델 재실행, 모니터 DPI 배율을 바꾼 화면 확인(글꼴 크기 4종으로 확인).

### 실측 (제품 코드 변경 전, 2026-12-10)

격리한 임시 환경에서 실제 OpenCode **1.19.6 / 2.4.5 / 2.5.1**과 Playwright Chromium, Windows Chrome으로 쟀다. 모델 요청은 가짜 공급자가 받았고, 실제 모델은 사용자 허용 모델의 도구 호출 스모크 1회만 썼다. 사용자 전역 OpenCode 설정·실제 설치·Chrome 프로필은 바꾸지 않았다. 원시 기록은 임시 폴더에만 두었고 커밋하지 않는다.

- **OpenCode:** 결과는 [v2 호환성 문서](./opencode-v2-compatibility.md#251-비교와-추가-실측-2026-12-10)와 [v1 호환성 문서](./opencode-v1-compatibility.md#1196-비교와-추가-실측-2026-12-10)에 있다. 설계를 정한 사실은 다음과 같다.
  - v2는 모든 도구 호출에 세션 ID를 보내고 v1은 보내지 않는다 → 세션 귀속은 v2에서만, v1은 기존 방식.
  - v2는 우리 서버와 2026-07-28 세대로 말하고, 서버별 Code Mode가 기본으로 켜져 있다.
  - 도구의 `title`·annotations는 모델에 가지 않는다. `structuredContent`는 Code Mode에서만 쓰인다. v1 1.19.6은 `outputSchema`가 있으면 결과를 대조해 거절한다.
  - 세 버전 모두 `tools/list_changed`로 도구 목록을 다시 읽는다.
  - 사용자 확인 폼은 v2에서만 뜨고, 세션이 아니라 `global` 폼으로 온다.
- **Chromium:**
  - WebMCP(`document.modelContext`)는 `--enable-features=WebMCP`일 때만 있고, 격리 월드의 콘텐츠 스크립트에서 `getTools()`·`executeTool()`을 부를 수 있다. 호출 형식이 빌드마다 다르다(151/153은 JSON 문자열 인자, 156은 객체, 158/159는 Tool 인스턴스와 객체). 인자를 검증하지 않고, 중대 표시(`consequentialHint`) 도구도 묻지 않고 실행한다. 교차 출처 iframe의 도구는 최상위 프레임에서 보이지 않는다.
  - 사이드 패널: `chrome.sidePanel.onOpened`/`onClosed`가 151 이상에서 `{path, windowId, tabId?}`로 온다. 테스트에서는 `page.evaluate()`가 사용자 동작으로 쳐져 `sidePanel.open()`이 된다.
  - PDF: `chrome.debugger`의 `Page.printToPDF` 결과를 `chrome.downloads.download`의 `data:` URL로 저장할 수 있다(76MB까지 확인, 사용자 동작 불필요). MV3 워커에는 `URL.createObjectURL`이 없다.
  - CDP 읽기: Runtime·Log·Network·Page·DOM·Accessibility 도메인을 쓸 수 있다. OOPIF에는 `Target.setAutoAttach({flatten:true})`가 필요하다. 21KB 페이지의 전체 접근성 트리가 3,298노드·약 1.28MB라 범위를 줄여야 한다. 디버거 연결과 켜 둔 도메인은 서비스 워커가 다시 시작해도 남는다.
- **도구 예산:** 테스트의 계산식(설명 + 스키마 문자 수)으로 17개 도구 합계 **8,142자**, 한도 8,500자.
- **실행하지 않음:** 자동화의 `event` 트리거·`code` 동작, v2 설정 PATCH, 실제 가격이 있는 모델의 비용 집계, PDF의 "저장 위치 묻기" 설정.

### 설치 프로그램: 사용자 수정본 보관 ([PR #72](https://github.com/jihoon22-lee/agent-browser/pull/72))

- GUI와 PowerShell 설치 프로그램 모두, 사용자가 고친 소유 파일을 `<이름>.user-modified-<UTC yyyyMMdd-HHmmss>[-N]<확장자>`로 같은 폴더에 보관하고 업데이트·제거를 계속한다. 이름 바꾸기는 transaction에 기록돼 실패 시 원래 이름·내용으로 되돌린다. 패키지는 이 이름 형식의 파일을 담을 수 없다.
- 등록 후 사용자가 고치거나 지운 `browser` MCP 항목은 건너뛰고 결과에 표시한다(`-RegisterMissing` 또는 GUI의 명시 등록으로 다시 등록). 고친 Startup 바로가기는 업데이트가 그대로 두고, 제거하거나 자동 시작을 끄면 설치 폴더로 옮겨 보관한다.
- 시작·진단은 고친 파일 때문에 멈추지 않는다(진단은 `DIAG_MODIFIED_FILES`로 표시). 해시가 다른 `browser-bridge.exe`는 계속 실행하지 않는다.
- CI Windows 목록에 Rust `unreadable_response` 통합 테스트를 추가했다.
- 실제 Windows(WSL interop)에서 실행해 통과: NativeEngineTests 84 PASS(REVIEW 74 포함), SetupFlowTests 34 PASS, SetupDisplayTests 글꼴 4종(10/12.5/15/20pt) PASS와 업데이트·제거 결과 화면 캡처 육안 확인, `install.tests.ps1`(프로세스 테스트 포함, 27 cases), `jsonc.tests.ps1` 4, `diagnostics.tests.ps1` 3, `security-review.tests.ps1` 1, `runtime-cleanup.tests.ps1` 4, `package.tests.ps1` 5, Rust `unreadable_response` 2 passed(Windows exe). ManagedPathTests·NativeCoreTests·SetupDisplayTests는 CI Windows에서도 실행한다.
- 실행하지 않음: `recovery-package.tests.ps1`(이전 패키지·WSL 필요), `wizard-data-drive.tests.ps1`(CI 전용 인자), `wsl-settings.tests.ps1`(WSL 배포판 실행 필요), ManagedRuntimeUpgradeTests·GuiSmokeTests. 이 가운데 `wizard-data-drive`를 뺀 넷은 게시 후보로 실행했다(아래 "게시 후보의 실제 Windows 검증").
- 상태 알림 잘림 수정: GUI 상단·하단 패널이 기본 폭 200px일 때 좌우 고정된 제목·안내·상태 알림을 넣어, 창 폭 720px에서 이 컨트롤들이 1176px로 늘어났다. 20pt 최종 작업 화면에서 상태 알림 글자가 창 오른쪽 밖까지 이어진 원인이다. 패널에 창 폭을 먼저 주도록 고쳤다. SetupDisplayTests는 레이블·텍스트 상자의 글자 높이만 재고 부모·창 경계는 보지 않아 통과했었다. 모든 화면·글꼴에서 보이는 레이블·텍스트 상자가 부모와 창의 클라이언트 영역 안에 있는지 검사를 추가했다(수정 전 코드에서 실패 확인). 수정 후 실제 Windows에서 SetupDisplayTests 10/12.5/15/20pt PASS, SetupFlowTests 34 PASS, 10pt·20pt 최종 작업 화면과 다른 화면 캡처를 육안 확인했다.
- 단계 표시줄: 20pt에서 마지막 단계 이름이 2px 잘리던 문제(CI Windows에서 발견)를 고쳤다. 이름이 한 줄에 다 들어가지 않으면 현재 단계만 이름을 남기고 나머지는 번호·완료 표시만 보인다. 좁힌 창(600px)의 20pt 화면을 실제 Windows에서 캡처해 눈으로 확인했다.
- 경계 검사와 좁은 화면: CI 러너 화면(1024×768)에서는 15pt·20pt 창이 설계 폭에 이르지 못해 페이지 영역과 고급 설정 창에 가로 스크롤이 생긴다. 검사가 이를 잘림으로 판정하던 것을, 화면 폭에 막힌 창에서 가로 스크롤이 실제로 보일 때는 닿을 수 있는 것으로 보도록 고쳤다.
- **PowerShell 5.1 요약 출력 결함(리허설에서 발견):** `-Quiet` 없이 실행한 `setup.ps1`·`uninstall.ps1`이 작업을 모두 마친 뒤 "인수 형식이 일치하지 않습니다"로 끝났다. 보관·건너뜀 요약이 `List[object]`를 `@()`로 감쌌고 Windows PowerShell 5.1이 이를 거부한다. 설치 테스트가 전부 `-Quiet`라 그 줄에 닿지 않았다. 요약을 고치고 보관 사례의 설치·업데이트·제거 3회를 `-Quiet` 없이 돌리도록 했다(수정 전 실패 확인, 수정 후 실제 Windows PowerShell 5.1에서 20개 사례 통과, 프로세스 테스트 제외).
- **실제 설치 상태 리허설:** 실제 설치(0.1.6)의 복사본에 별도 설치 ID·포트를 주고 자동 시작 없이 이 PR의 CI 패키지로 스크립트 업데이트를 실행했다. ① 죽은 관리 런타임 기록이 남아 있으면 스크립트 업데이트가 안내대로 거절한다. ② 기존 0.1.6 Bridge의 `runtime stop-all`이 그 기록을 오류 없이 정리한다. ③ 그 뒤 업데이트가 끝나고 새 Bridge가 시작되며 페어링 토큰·프로필·확장 ID 기록이 보존된다. ④ 제거는 소유 파일만 지우고 데이터를 남긴다. 전후로 실제 설치의 설치 기록·런타임 기록·시작 바로가기 해시와 실행 중인 Bridge가 같음을 확인했다. 리허설 폴더는 삭제했다.

### 거절된 닫기·나가기의 사용자 확인 (2026-12-11)

편집된 입력 때문에 거절한 탭 닫기와, 요청 자신의 입력이 띄운 나가기 경고 수락을 OpenCode v2에서 사용자에게 묻는다. 동작은 [protocol](./protocol.md#사용자-확인-후-다시-실행-opencode-v2)에 있다.

- **Bridge:** 처리 번호 단위 테스트 7개, 통합 `user_confirmation` 6개, stdio의 2026-07-28 왕복 2개와 Bridge 전체 테스트·clippy 통과.
- **확장·패널:** 전체 단위 테스트 1,137개 통과(새 확인 테스트 18개 포함), `tsc` 통과.
- **독립 리뷰 뒤 고친 것:** ① 짝이 없는 허용 답(만료·재사용된 처리 번호, 답을 기다리는 사이 현재 탭이 바뀐 호출)이 새 호출로 실행되어 묻지 않은 탭을 닫을 수 있던 문제. 이제 아무것도 실행하지 않고 거절을 돌려준다. ② 확인 카드가 같은 프로젝트의 진행 중인 모든 대화에 보이던 문제. 닫기·대화상자 수락 호출이 실행 중인 대화에만 보이고, 패널이 닫혀 있어도 대기 표시가 켜진다. ③ 확인을 물을 수 없는 클라이언트가 마지막 검사에서 `FRAME_UNAVAILABLE`을 받을 수 있던 문제(이전 거절 유지). 세 건 모두 실패하는 테스트를 먼저 썼다.
- **Linux Chromium E2E:** U01(편집 입력이 있는 탭 닫기: 거부 시 보존, 허용 시 닫힘)·U02(에이전트 클릭이 띄운 나가기 경고: 거부 시 머묾, 허용 시 이동) 통과. 닫기·대화상자 회귀(board-navigation·advanced-browser·dialog-input·journeys) 116 통과, 3 제외(선택 실행).
- **실제 OpenCode:** 격리한 실제 OpenCode **2.4.5·2.5.1**, 실제 사이드 패널, Linux Bridge, 로컬 결정적 공급자(attach→snapshot→close)로 실행했다. 두 버전 모두 패널의 대화에 "브라우저 작업 확인" 카드가 Bridge 문장(사이트 호스트만 포함)으로 떴고, **진행 허용** 뒤 탭이 닫혔다(`verified.closed:true`). 2.4.5에서 **거부**하면 모델은 원래 거절만 받았고 탭과 입력은 남았다. 모델이 받은 내용에 처리 번호·확인 표지는 없었다. 리뷰 수정 뒤 2.5.1 허용·2.4.5 거부를 다시 실행해 같은 결과를 확인했다. 실제 모델 호출은 하지 않았다.
- **실행하지 않음:** Windows Chrome에서의 E2E(PR CI에서 실행), 실제 LLM으로 같은 흐름.

### 브라우저 도구 확장 ([PR #79](https://github.com/jihoon22-lee/agent-browser/pull/79))

- **`browser_snapshot`의 `since`:** 같은 문서의 이전 `snapshotId` 이후 추가·변경된 요소(새 ref), 제거된 요소(모델이 가진 ref, 최대 20개), 추가·제거된 텍스트 줄만 돌려준다. 문서가 바뀌었거나(이동·새로고침·다른 `documentId`) ID를 모르거나 만료됐으면 전체 스냅샷과 `since {diff:false, reason}`을 돌려준다. `query`와 함께 쓰면 거절한다.
- **`browser_extract`의 `console`·`network`·`accessibility`:** 디버거를 붙이는 고급 기능(Chrome 125+)과 신뢰 입력이 켜져 있어야 하고, 아니면 빠진 설정을 밝혀 `FORBIDDEN_METHOD`로 거절한다. 기록은 디버거가 붙은 시점부터 쌓고 분리·서비스 워커 재시작·고급 기능 끄기 때 지운다. `network`는 `{method, url, status, type}`만 담는다(헤더 값·본문 없음). `accessibility`는 Chrome 자체 트리의 개요이고 ref가 없다. 종류마다 탭당 500건까지 둔다.
- **`browser_downloads`의 `savePdf`:** 작업 페이지를 `Page.printToPDF`로 인쇄해 다운로드 폴더에 저장하고 기본 이름과 `size`를 돌려준다. 쓰기로 분류해 두 번 저장하지 않으며, 인쇄 중 최상위 문서가 바뀌었거나 PDF가 12 MiB를 넘으면 저장하지 않는다.
- **`browser_webmcp`(`list`, `call`):** 실험 설정 **페이지 WebMCP 도구 (실험)**(기본 꺼짐)이 켜져 있을 때만 목록에 오른다. `list` 결과는 페이지 데이터로 표시하고 페이지 도구를 MCP 도구로 만들지 않는다. `call`은 사용자 확인이 필요한 도구를 실행하지 않고 거절한다. WebMCP가 없는 Chrome은 `UNSUPPORTED_PAGE`다.
- **도구 예산(PR 본문, `main` 병합 전 측정):** 테스트 계산식으로 전체 목록 8,142 → **8,432**자(한도 8,500), 기본 목록 6,146 → 6,261자. `main`·#80과 합친 뒤 도구 fixture를 다시 만들었고 내용은 같았다(한도 검사를 포함한 Bridge `mcp::` 24 통과).
- **검증(PR 본문, 리뷰 수정 head `b9e4ec0`):** 확장 단위 테스트 90 파일 / 1,204 통과, 확장 빌드(tsc 포함), e2e 타입 검사, Linux 전체 E2E(Chromium 156) 296 통과 / 9 제외, Bridge `mcp::` 24 통과. 같은 head의 수동 CI(run 48661946293): Linux 전체 E2E 296 통과 / 9 제외, Windows(설치된 Chrome 158.0.8127.89, headless) 298 통과 / 7 제외(W01–W04 실행·통과), 양쪽 다운로드 단계 3 통과. 리뷰 전 로컬 `cargo test -p agent-browser-bridge`는 350 통과 / 1 실패 / 1 제외였고, 실패는 이 기계의 다른 프로세스가 4096 포트를 쓰고 있어 생긴 `runtime_management` 테스트다(PR CI Linux에서는 통과).
- **리뷰 후속 (2026-12-11):**
  - `since` 차분이 그대로 유효하다고 알린 ref는 그 스냅샷 바인딩을 차분 자신의 바인딩만큼(10분 한도와 200개 상한 모두) 유지한다.
  - 이전 스냅샷이 세기만 하고 목록에 싣지 않은 요소는 추가로 보고한다(`since-unshown-added`).
  - WebMCP 중대 표시(`consequentialHint`)를 Chromium 151/153/156과 Chrome 158에서 측정한 모든 도구 객체 형태에서 읽고, 주석으로 판단할 수 없는 도구는 읽기 전용이 아니면 거절한다.
  - 실패한 페이지 도구의 오류 문구는 `error.details.pageError`로 돌려준다.
  - `Network.enable`이 응답 본문을 보관하지 않고, 기록한 콘솔 객체를 해제한다.
  - 스냅샷 지문 비용을 줄였다. CI browser-metrics의 snapshot-5000 p50은 Linux 50.3 ms(main) → 56.4 ms, Windows 80.4 → 102.5 ms다(5회 표본, 실행 사이 러너·Chrome 패치가 다름). PR 본문의 판단도 회귀가 "줄었지만 없어지지 않았다"이다.
  - PR을 쌓아 병합하는 중에, 페이지 WebMCP 도구 목록 읽기가 실행 중인 요소 선택을 끝내던 문제를 찾았다. 읽기이므로 선택을 끝내지 않도록 고쳤다(실패하는 테스트 먼저).
- **실행하지 않음:** 사람이 쓰는 Windows 데스크톱 Chrome(headed)과 WSL interop 경로, 확장 안의 `chrome.debugger`를 통한 콘솔 객체 해제(raw CDP로만 측정), Chromium 151/153에서의 제품 실행(형태 측정과 단위 테스트만), 스위치 없는 Chrome의 WebMCP, "다운로드 전 저장 위치 확인"을 켠 `savePdf`, 모델 호출.

### Bridge: MCP 핸드셰이크·세션 귀속·도구 목록 ([#64](https://github.com/jihoon22-lee/agent-browser/pull/64), [#68](https://github.com/jihoon22-lee/agent-browser/pull/68), [#70](https://github.com/jihoon22-lee/agent-browser/pull/70), [#74](https://github.com/jihoon22-lee/agent-browser/pull/74))

- **핸드셰이크 (#64):** `browser-bridge mcp`가 상주 Bridge를 기다리지 않고 `initialize`·`tools/list`에 바로 답한다(전에는 닿지 않는 Bridge가 핸드셰이크를 약 13초 붙잡았다). 관리 런타임은 자기가 띄운 프록시가 이 Bridge에 연결된 뒤에야 `ready`다. rmcp 3.5.1 → 3.13.0. 로컬: `cargo test --workspace`(시간에 민감한 `interop_tests`는 기계 부하로 따로 재실행), clippy `-D warnings`, `cargo xwin build --release`. PR CI(Linux·Windows) 통과.
- **세션 귀속 (#68):** OpenCode v2가 `tools/call`마다 보내는 `_meta["ai.opencode/sessionID"]`로 요청 ID 없는 호출을 그 세션(또는 하위 세션을 시작한 대화, 최대 8단계)의 패널 요청에 묶는다. 열린 요청이 없는 세션은 소거법으로 묶지 않고 `BROWSER_BUSY`를 받는다. 대화마다 별도 프록시 레인을 쓴다. 패널 요청 없이 시작한 작업은 마지막으로 쓴 MCP 연결이 10초 넘게 닫혀 있거나, 그 세션과 상위 세션이 유휴이고 새 요청·작업이 브라우저를 필요로 할 때 끝난다. `tab.replaced`로 바뀐 탭 ID에 작업과 요청을 옮긴다. Linux `cargo test --workspace -- --test-threads=4` 전체 통과(lib 205, `request_binding` 28, `mcp_stdio` 13 등), clippy 통과, PR CI(Linux·Windows) 통과. **실행하지 않음:** 패널의 세션 ID와 실제 OpenCode 2.4.5/2.5.1이 보내는 ID가 만나는 실제 실행(fixture로 배관만 확인).
- **설정에 따른 도구 목록 (#70):** `browser_bookmarks`·`browser_pointer`·`browser_dialog`·`browser_downloads`는 선택한 브라우저에서 쓸 수 있을 때만 목록에 오르고, 바뀌면 `notifications/tools/list_changed`를 보낸다(initialize 세대와 2026-07-28 세대 모두). 도구마다 `title`, 읽기만 하는 다섯 도구에 `readOnlyHint`. `mcp_stdio` 15 통과, `tool-availability.test.ts` 33(32개 설정 조합 교차 검사), 확장 전체 1,044 중 1,043 통과(실패 1은 #67이 고친 `wait.test.ts` 타이밍 flake, 단독 실행 통과), Playwright `scenarios.spec.ts` 26 통과, PR CI(Linux·Windows) 통과.
- **v2에 네이티브 도구 제공 (#74):** v2는 서버별 Code Mode가 기본이고, 이름이 `browser`인 서버의 카탈로그 줄에 OpenCode 데스크톱 앱 브라우저 설명을 붙인다(가짜 모델로 2.4.5·2.5.1 요청 본문 기록). 관리 런타임 오버레이와 GUI 설치 프로그램·PowerShell의 v2 등록에 `codemode: false`를 넣었다. 소유한 v2 항목은 다음 업데이트에서 다시 쓰고 v1 항목은 그대로다. 새 Rust 테스트(변경 전 실패), `NativeCoreTests`의 새 검사를 실제 Windows에서 변경 전 실패·변경 후 통과로 확인, Bridge lib 206 통과, clippy 통과, PR CI(Linux·Windows) 통과.

### 사이드 패널: MCP 상태·브랜치·패널 열고 닫기·예약 작업 ([PR #78](https://github.com/jihoon22-lee/agent-browser/pull/78))

- MCP 서버를 상태 행(연결됨·연결 중·사용 안 함·실패·인증 필요)으로 보여 주고 **다시 연결**을 제공한다. 연결된 서버는 프로세스가 다시 시작되므로 먼저 묻는다. Git 브랜치 배지를 v1(`GET /vcs`)과 v2(`GET /api/vcs`, `vcs.branch.updated`) 모두에서 표시한다.
- `chrome.sidePanel.onOpened`(Chrome 141)·`onClosed`(Chrome 142)를 기능 감지로 쓰고(최소 버전 116 유지), 열고 닫을 때 끝난 요청의 브라우저 임대 정리를 바로 실행한다. `requests.reconcile()`이 실행 중에 들어온 호출을 버리던 문제를 고쳤다.
- v2 예약 작업(automation): 서버 명세에 `/api/experimental/automation`이 있을 때만 작업 도구에 보인다. 주기·cron·일회성 작업 생성, 일시 중지·재개·지금 실행·확인 후 삭제. Bridge 변경 없음.
- **검증(`origin/main` 9217956 위로 rebase 후):** 확장 단위 테스트 90 파일 / 1,156 통과, `tsc`, 빌드, e2e 타입 검사, fixture Node 테스트 9 통과, Playwright `workbench`·`workbench-v2`·`panel-tools`(T01–T06)·`issue8-requests` 50 통과, T05 20회 반복 통과. PR CI(Linux·Windows) 통과.
- **리뷰 후속 (2026-12-11):** 연결 revision이 바뀌면 MCP 행의 상태(실패·진행 중·다시 시작 확인)를 초기화한다. 작업 폴더가 없으면 예약 작업 목록을 읽지 않고(서버가 모든 프로젝트의 예약 작업을 돌려주기 때문) 패널에 그 이유를 표시한다.
- **실행하지 않음:** Windows Chrome에서의 `onOpened`/`onClosed`(E2E는 Playwright 번들 Chromium 156 headless와 합성 fixture), 실제 OpenCode 서버 전부(패널의 `/openapi.json` 탐지, 서버가 `every`/`cron`/`at` 문자열을 받는지, `?directory=` 필터, `disabled`/`needs_auth`/`pending` 서버 다시 연결, v1 `/vcs` 읽기).

### 사이드 패널: 프로젝트 전환·요소 선택·커맨드/스킬 저장 ([PR #80](https://github.com/jihoon22-lee/agent-browser/pull/80))

- **프로젝트 전환:** 환경 서랍에 서버의 프로젝트 목록(v1 `GET /project`, v2 `GET /api/project`)을 보이고, 고르면 그 폴더로 패널을 다시 연결한다. v1의 Git이 아닌 전역 항목(worktree `/`)은 뺀다.
- **요소 선택:** 입력창의 **요소 선택**은 패널 창의 활성 탭에서 고른다(작업 탭이 아님). 고른 요소는 역할·접근 가능한 이름·짧은 본문·최신 스냅샷의 ref로 `선택요소.txt` 첨부가 되며, 페이지에서 온 줄은 관찰 데이터 머리말 아래에 둔다. 컨트롤 값은 읽지 않는다. 새 MCP 도구나 Bridge 변경은 없다.
- **커맨드·스킬로 저장:** 항상 경로와 내용을 먼저 보여 준다. v2에서 서버 명세에 `fs/write`가 있으면 **이 내용으로 저장** 뒤에만 `.opencode/command/<이름>.md` 또는 `.opencode/skill/<이름>/SKILL.md`에 쓰고, 이미 있는 이름·파일은 미리보기 전과 쓰기 직전 두 번 확인해 거절한다. v1과 `fs/write`가 없는 v2는 경로·내용 복사만 제공한다.
- **검증(PR 본문, head `3071fbb`):** 확장 단위 테스트 97 파일 / 1,232 통과, `tsc`, 빌드, e2e 타입 검사, `pnpm test:fixtures` 3 통과, Playwright `panel-picker`·`panel-save`·`panel-tools`·`workbench`·`workbench-v2` 49 통과(당시 K01–K03), `trusted-input` 8 통과, `panel-picker`·`input-safety`·`pointer-keys-upload` 26 통과(K01–K05 포함). 리뷰 전 head의 CI(run 48610313147)는 Linux·Windows 통과.
- **리뷰 후속 (2026-12-11):**
  - 요소 선택을 다시 설계했다. 최상위 프레임이 투명한 확장 페이지를 top layer로 탭 전체에 덮고, 모든 누름은 그 페이지에 떨어져 페이지 요소에는 닿지 않는다. 백그라운드가 그 지점을 프레임을 따라 내려가며 찾고, 들어갈 수 없는 프레임(sandbox, `data:`, 오류 페이지, shadow root 안의 iframe)은 iframe 요소로 고른다.
  - 선택은 패널 창의 활성 탭에서 실행되고, 탭 전환·이동·닫힘·Esc·시간 초과(2분)나 에이전트의 입력이 시작될 때 끝난다. 에이전트 입력이 전달되는 동안에는 선택을 시작하지 않는다.
  - Windows 장치 이름(`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`)을 커맨드·스킬 이름으로 쓰지 못하게 했다. 프로젝트를 바꾼 뒤 끝난 저장 미리보기는 버린다.
  - E2E K01–K06(K06: COEP `require-corp`와 `credentialless`의 교차 출처 격리 페이지)이 Linux Chromium에서 로컬 통과.
- **실행하지 않음:** 실제 사이드 패널의 창 찾기(E2E는 패널을 탭으로 연다), headed Chrome. PR 본문 기준으로 탭 전환·이동·닫힘으로 끝나는 경우는 단위 테스트로만 확인했다. 실제 OpenCode 서버(실제 프로젝트 목록, 쓴 커맨드·스킬 파일을 서버가 읽어 목록에 올리는지, `.opencode` 폴더가 없는 프로젝트의 `GET /api/fs/read` 404, v1이 읽는 폴더 이름)도 실행하지 않았다.

### 수명 주기: OpenCode 버전 확인·확장 생명주기·요청 임대 ([#66](https://github.com/jihoon22-lee/agent-browser/pull/66), [#67](https://github.com/jihoon22-lee/agent-browser/pull/67), [#75](https://github.com/jihoon22-lee/agent-browser/pull/75))

- **Bridge 버전 확인·doctor·끊긴 뒤 요청 (#66):** 실패한 `opencode --version`을 v1로 보지 않는다. 한 번 재시도한 뒤 프로필에 기록된 API 버전을 쓰고 진단에 `API_VERSION_UNVERIFIED`를 표시하며, 시작한 서버가 다른 버전이거나 일찍 끝나면 맞는 옵션으로 한 번 다시 시작한다. `doctor`는 프로필 하나의 오류로 보고를 멈추지 않는다. 확장은 Bridge 연결이 인증되면 아직 실행 중인 패널 요청을 다시 시작하고, 이미 끝난 요청은 `OPERATION_INVALID`로 거절된다. #64 위에 rebase한 브랜치에서 `cargo test -p agent-browser-bridge --lib --test runtime_management --test request_binding --test mcp_stdio` 205 + 12 + 19 + 21 통과, `panel-requests` Vitest 53 통과, `tsc`. Windows는 PR CI(Linux·Windows 통과). **알려진 제한:** 느린 WSL 시작의 최악 경우(18초 버전 확인 2회, 60초 시작 2회)는 확장의 `runtime.ensure` 150초 제한을 넘을 수 있다.
- **확장 생명주기 (#67):** 의심 결함 다섯 건을 테스트로 먼저 확인해 네 건을 재현하고 고쳤다. 서비스 워커 재시작 뒤 남은 디버거 세션을 찾아 이어받거나 해제한다. 폐기된 작업 탭은 읽기 때 한 번 다시 불러오고 쓰기는 실행 없이 `STALE_ELEMENT`로 돌려주며, Chrome이 탭 ID를 바꾸면 `tab.replaced`를 보낸다. 앞으로/뒤로 캐시에서 복원된 페이지의 작업 표시를 지운다. 페이지에 닿지 못한 명령을 "실행됨"으로 보고하던 문제를 고쳤다. 확장 제자리 업데이트 뒤 콘텐츠 스크립트 문제는 재현되지 않아 회귀 테스트만 남겼다. Linux: Vitest 1012/1012, `tsc`, 빌드, BFCache를 켠 Playwright `extension-lifecycle`(9)과 T01–T32·B07 17/17, `dialog-input` D14/D17·`reliability` V01 4/4. `extension-lifecycle.spec.ts`를 CI 목록에 넣었다(BFCache 사례는 `AB_TEST_BFCACHE=1`, 폐기 사례는 Windows에서 제외). 로컬 Windows 실행 없음, PR CI(Linux·Windows) 통과.
- **v2 기록·요청 임대·실제 v2 형태 (#75):** v2의 오래된 기록을 위로 스크롤할 때 커서로 이어 불러오고, 서버가 보내는 세션 누적 토큰·비용을 표시한다. 이번 턴의 답변이 있고 세션이 유휴이면 대기 질문·권한·인박스가 없을 때 임대를 바로 끝내고, 잃어버린 `request-finish` 응답은 백오프(0.5–8초, 최대 20회)로 다시 보낸다. 실제 2.4.5·2.5.1에서 잰 형태에 맞춰 권한 카드의 요청 도구, 보낸 커맨드 표시, 실패한 압축의 "실패" 표시, 재연결 뒤 답변 중복, 목록에 없는 커맨드의 재조회와 404 처리를 고쳤다. 모델·에이전트 변경 뒤 "다음 메시지부터 적용"을 표시한다. 확장 Vitest 1,043 통과, `tsc`·e2e 타입 검사, Playwright `workbench`·`workbench-v2`·`issue8-requests` 43 통과, fixture Node 테스트 5 통과, PR CI(Linux·Windows) 통과. **실행하지 않음:** 실제 서버에서의 기록 페이지 넘김, 커맨드 재조회, 재연결 중복 제거.

### A2UI 렌더링·파싱 ([#65](https://github.com/jihoon22-lee/agent-browser/pull/65), [#73](https://github.com/jihoon22-lee/agent-browser/pull/73), [#76](https://github.com/jihoon22-lee/agent-browser/pull/76))

- **모델 JSON·폼·표 (#65):** 문자열 안 제어 문자 이스케이프와 문자열 밖 `/* */` 주석 제거, 폼 입력을 id·라벨 순으로 액션 필드에 연결, 펜스 문법만으로 닫는 `a2ui` 펜스 인식, `value` 없는 `updateDataModel` 무시, 10만 셀이 넘는 표의 페이지 단위 추출, 맨 위 배열의 컴포넌트 묶음을 한 화면으로, 숫자 필드 `when`, A2UI 액션이 입력창 초안을 대체하던 문제. Vitest 12 파일 230 통과, 확장 빌드와 `tsc`, Playwright `scenarios.spec.ts -g "R2[34]"` 3 통과(새 큰 표 사례 포함). PR CI(Linux·Windows) 통과.
- **@a2ui 0.17 (#73):** `@a2ui/react`·`@a2ui/web_core` 0.17.0, `@a2ui/markdown-it` 0.2.5. 중첩 깊이를 라이브러리 한도(50)로 제한하고, 처리 오류가 메시지 목록을 무너뜨리지 않게 했으며, v0.9 경로·호출 바인딩을 v1.0 `@path`·`@call`로 바꾸고, Modal을 320px 패널에 맞췄다. Vitest 1,036 중 1,035 통과(실패 1은 #67이 고친 `wait.test.ts` flake), Playwright W21·W21b·V2-08·R24·R24b 통과, PR CI(Linux·Windows) 통과. zod 권고 GHSA-mrhx-c7xc-m3w5(알림 #11, #12)는 수정이 zod 4에만 있고 @a2ui 0.17이 zod 4를 지원하지 않아 열어 두었다.
- **안내·폴백 (#76):** `A2UI_SYSTEM_PROMPT`와 `SKILL.md`를 0.17 카탈로그에 맞추고, 컴포넌트가 인라인된 v0.9 `createSurface`를 렌더링하며, 폴백 카드에 구체적인 검증 문제를 최대 3개 표시한다. v0.9 스트림의 폼 입력은 `updateDataModel`과 `{path}`로 묶는다. 확장 83 파일 / 1,082 통과, `tsc`·e2e 타입 검사, 빌드, Playwright W21·W21b 통과, PR CI(Linux·Windows) 통과.

### 테스트 실행기: OpenCode v2 모델 실행 ([PR #71](https://github.com/jihoon22-lee/agent-browser/pull/71))

- `tests/agent`가 v1(1.18–1.19)과 함께 v2(2.4/2.5)도 돌린다. `--codemode on|off`, 사용자 전역 v2 설정에서 허용된 공급자 블록 하나를 실행 중에만 임시 설정(0600, 오류·SIGTERM 때도 삭제)으로 복사하는 `--permitted-provider`를 추가했다. `browser_*`(Code Mode면 `execute`도)만 허용하고, 네이티브 호출과 Code Mode 호출을 OpenCode의 `execute` 메타데이터로 센다. OpenCode가 실패한 모델 스트림을 조용히 다시 시도하면 v1 실행을 바로 멈춘다(전에는 마감 시간까지 기다렸다).
- `node --test` 네 파일 40/40 통과, Zen 무료 모델로 실제 2.4.5·2.5.1 `--check-only` 통과(모델 호출 없음). 목표 시나리오 실제 실행 각 1회: v2 2.4.5 + 허용 모델·Code Mode 꺼짐 통과(11회 호출, Bridge도 11회), Code Mode 켜짐은 32회 호출 중 Bridge가 29회를 받았고(OpenCode 자체 인자 검증이 3회 거절) 검색을 두 번 제출, 2.5.1 기본값은 35회 호출에 반환·해제 검사 실패, v1 1.19.6 + Zen은 공급자의 무료 사용 한도로 거절. 허용 공급자의 식별자·주소·키·모델이 diff·커밋 메시지·결과 파일에 나온 횟수 0. PR CI(Linux·Windows) 통과.

### 문서: 범위 결정과 실측 ([PR #69](https://github.com/jihoon22-lee/agent-browser/pull/69))

- 2026-12-10 범위 결정(`AGENTS.md`·`handoff.md`), 실제 2.5.1의 OpenAPI 명세, 1.19.6·2.4.5·2.5.1의 MCP 클라이언트 동작과 패널용 HTTP API 실측, 이 절의 실측 기록을 추가했다. 제품 코드 변경 없음, `node scripts/ci-checks.mjs` 통과.

### 병합 절차 (2026-12-11)

- 열린 PR들이 서로 짝지어 충돌해, 병합 커밋으로 #77 → #72 → #78 → #80 → #79 순서로 쌓고 각자 쌓인 head에서 자기 Linux·Windows CI를 통과한 뒤 병합했다. 다섯 PR 모두 병합됐다.
- 쌓은 head의 PR CI: #78(`f60d509`), #80(`f31332d`), #79(`1788722`) 모두 Linux·Windows 통과. #79를 합친 트리는 로컬에서도 확장 단위 테스트 106 파일 / 1,336 통과, `tsc`, e2e 타입 검사, clippy `-D warnings`, `cargo test --workspace` 366 통과를 확인했다.
- **패키징 허용 목록(CI Windows에서 발견):** #80·#79의 첫 Windows CI가 패키지 단계에서 "Unrecognized extension output path: picker-sink.js"로 실패했다. 요소 선택의 확장 페이지(`picker-sink.js`, `src/picker/sink.html`)가 `scripts/build-release.ps1`과 `scripts/package-release.py`의 확장 산출물 허용 목록에 없었다. 두 목록에 추가했고 다시 실행한 CI가 통과했다.

### 실제 모델 라이브 검증 (2026-12-11)

격리한 실제 OpenCode **2.5.1**, 실제 사이드 패널(Playwright Chromium 156, 440px), Linux Bridge, 사용자 허용 모델로 실행했다. 대상 커밋은 `f60d509`(main + #78)이다. 공급자 블록은 실행 중에만 임시 설정으로 복사했고 임시 폴더는 삭제했다. 모델에는 합성 프롬프트만 보냈다.

- **A2UI(프롬프트 3개, 각 1회, 모두 첫 시도에 렌더링):** ① 대시보드(StatCard 2개·KeyValue·Button), ② 폼(TextField·ChoicePicker·Button): 패널에서 입력하고 제출하자 `A2UI 액션 · submit_form` 칩에 입력값이 담겨 모델로 갔고 모델이 답했다. ③ DataTable 3열×5행. 검증 폴백 0건, 패널 오류 0건. 화면 캡처를 모두 눈으로 확인했고 440px에서 잘림·가로 넘침이 없었다.
- **v2 예약 작업:** 현재 대화를 대상으로 프롬프트 작업 생성 → **지금 실행**(대화에 프롬프트와 모델의 답이 표시되고 서버가 `runCount: 1`) → 일시 정지 → 재개 → 확인 후 삭제. 단계마다 패널 표시와 서버의 `/api/experimental/automation` 목록이 일치했다. 예약 작업은 OpenCode 설정에서 켜야 서버가 받는다.
- **이 실행에서 찾아 고친 것:** ① 서버에서 아티팩트 기능이 꺼져 있으면(`experimental.artifacts` 미설정) 경로가 명세에 있어도 목록 요청마다 403인데, 패널이 세션 전환·갱신 때마다 다시 물었다. 403을 받으면 그 연결에서는 기능을 끈다(500·네트워크 오류는 끄지 않음). ② 예약 작업의 마지막 결과에 서버 문구 `Prompted ses_…`가 그대로 보였다. 대화 제목(모르는 대화면 일반 문구)으로 바꿔 표시한다. 두 건 모두 실패하는 테스트를 먼저 썼다.
- **실행하지 않음:** OpenCode Zen 무료 모델의 같은 실행(무료 모델 두 개 모두 서비스가 "Free usage limit reached" 429로 거절했고, 다시 시도했을 때는 재시도 안내가 약 24시간 뒤였다. 하루 무료 한도다), 2.4.5에서의 같은 실행.

### 도구 설명 변경의 모델 평가 (2026-12-11)

#79가 도구 설명을 줄이고 인수를 추가했으므로, 같은 과제를 이전 설명(`d6f7b6e`)과 새 설명(`28ed2e7`)으로 번갈아 실행해 비교했다. OpenCode **2.5.1**, Code Mode 끔, 사용자 허용 모델, Linux 하네스(Playwright Chromium·Linux Bridge·fixture 서버)이며 한 번에 하나씩 실행했다. 쪽당 2~4회라 작은 차이는 의미가 없다.

- **표준 검색 과제(쪽당 4회):** 새 설명 3회 통과(나머지 1회도 브라우저 조작은 모두 맞았고, 모델이 요약의 `|`를 표 문법으로 이스케이프해 실행기의 요약 비교만 실패), 호출 36회 중 오류 3회. 이전 설명 2회 통과, 호출 32회 중 오류 7회(실패 1회는 모델 응답이 170초 멈춘 것, 1회는 `operationId` 누락 6회 뒤 제한 시간 초과).
- **대화상자 과제(쪽당 2회, 고급 기능·신뢰 입력 켬):** 양쪽 모두 2/2. 새 설명 쪽은 인수 실수가 3회 더 있었다(`operationId` 없는 `respond`, `dialogId` 없는 `respond`, 알 수 없는 `operationId`의 클릭 — 실행 전에 거절돼 중복 클릭은 없었다). 대화상자를 연 클릭을 반복한 실행은 없었다.
- **탭 열고 닫기 과제(쪽당 2회):** 새 설명 2/2(호출 36회 중 12회 실패, 14회 중 6회 실패), 이전 설명 0/2(제한 시간 초과, 탭이 열린 채 남음). 실패는 거의 전부 설명이 아니라 양쪽에 공통인 제품 결함이었다: `browser_tabs`의 `close`가 현재 탭 자신의 `tabId`도 거절했다. 실패하는 테스트를 먼저 쓰고 고쳤다(현재 탭의 ID는 받고, 다른 탭의 ID에는 전환 뒤 `tabId` 없이 닫으라고 안내). 고친 뒤의 모델 재실행은 하지 않았다.
- **`since` 과제(쪽당 2회):** 양쪽 2/2. 새 설명 쪽에서 모델은 `since`를 한 번도 쓰지 않고 전체 스냅샷을 다시 읽었다. `since`의 동작은 단위·E2E 테스트로만 확인했다.
- **평가하지 않은 것:** `browser_pointer`(이미지를 받는 패널 모델 필요), `browser_downloads`·`savePdf`(패널에서 다운로드를 묶어야 목록에 나옴), `browser_webmcp`, `browser_extract`의 새 종류, 나가기 경고 확인, `browser_press`.
- **판단:** 줄인 설명 때문이라고 볼 만한 퇴행은 찾지 못했다.

### 패키지 문서 링크 (CI Windows에서 발견, 2026-12-11)

- PR #81의 첫 Windows CI가 패키지 단계에서 "Broken packaged documentation link: troubleshooting.md -> ./opencode-v1-compatibility.md#…"로 실패했다. 패키지에 들어가는 `docs/troubleshooting.md`가 패키지에 없는 문서로 링크했다. 링크 대신 측정한 사실을 그 자리에 적었다.
- Linux 검사는 저장소 안에서 링크가 풀리는지만 봐서 이 문제를 잡지 못했고, Windows 실행 한 번이 들었다. `scripts/ci-checks.mjs`가 `build-release.ps1`의 패키지 파일 목록을 읽어, 패키지 문서가 패키지에 들어가는 파일로만 링크하는지 Linux에서 검사한다(문서 6개, 목록 파일 21개). 처음 쓴 검사는 스크립트 목록을 읽어 아무것도 검사하지 않았는데, 옛 문서를 넣어도 통과하는 것을 보고 찾아 고쳤다. 고친 검사는 옛 문서에서 실패한다.

### 게시 후보의 실제 Windows 검증 (2026-12-11)

PR CI가 만든 후보 ZIP(`3d7d163`)을 이 PC의 실제 Windows(WSL interop, 1920×1080, 96 DPI)에서 실행했다. 모두 새 격리 폴더만 썼고 운영 설치·전역 OpenCode 설정은 대상이 아니었다. 모델 호출은 없다.

- **설치 마법사:** `SetupDisplayTests` 10/12.5/15/20pt PASS, `ManagedPathTests` **3 PASS**(관리 경로 설치·시작·재설치·제거, ACL·데이터 보존, 권한 변경을 거부하는 폴더), `SetupFlowTests` **34 PASS / 0 FAIL**.
- **후보 ZIP의 `AgentBrowser-Setup.exe` 조작:** `GuiSmokeTests --uia --profiles` **6 PASS**(미리보기·취소, 설치와 WSL 설정 등록, WSL 실행 환경 저장, Chrome → 페어링 → OpenCode → 완료, 같은 버전 재적용, 제거). 게시된 v0.7.1 바이너리로 만든 설치를 `--resume --upgrade`로 0.8.0에 올리는 GUI 업데이트 **3 PASS**(설치 ID·페어링 보존, 설정 보존, 제거). 데스크톱은 잠겨 있지 않았다.
- **화면 확인(직접 봄):** 실제 exe의 환영·설치 위치·고급 설정·업데이트 완료 화면, `SetupDisplayTests`의 10pt 업데이트 결과, 15pt 업데이트 결과·최종 작업 화면, 20pt 첫 페이지·업데이트 결과·제거 결과·최종 작업 화면·고급 설정. 한글이 빠짐없이 보이고 겹침·잘림이 없었다. 20pt 창은 화면보다 커서 화면에 맞춰지고 페이지가 스크롤된다. 글꼴 크기 검사이며 모니터 DPI 설정을 바꾼 검사는 아니다.
- **화면 캡처 보정:** 처음 찍은 15·20pt의 업데이트 결과·최종 작업 그림 4장은 이름과 다른 이전 화면이었고, 20pt 페이지 그림은 화면 밖 부분이 그려지지 않았다. 창 크기를 바꾼 직후에는 `PrintWindow`가 합성기의 이전 그림을 돌려주고, Windows는 화면 밖 창 영역을 그리지 않기 때문이다. `SetupDisplayTests`가 두 프레임을 기다린 뒤 찍고, 화면보다 큰 창은 사용자가 보는 대로 화면에 맞춘 뒤 찍도록 고쳤다. 15·20pt 확인은 고친 뒤의 그림으로 했다. 기하 검사는 처음부터 통과였다.
- **관리 런타임 업데이트:** `ManagedRuntimeUpgradeTests`로 게시된 0.7.1 → 0.8.0, 실제 WSL OpenCode **1.19.6**: PASS(새 런타임과 MCP 경로, browser MCP 연결, 설치 ID·페어링·프로필·세션 보존). 테스트의 프로필에 포트가 없어 Bridge가 OpenCode 기본 포트 4096을 잡으려 했다. 개발 PC의 OpenCode가 쓰는 포트이므로 테스트가 빈 포트를 지정하도록 고쳤고, 고친 테스트로 다시 통과했다.
- **PowerShell 수동 검사:** `wsl-settings.tests.ps1` **6 PASS**, `recovery-package.tests.ps1`(이전 0.7.1) **2 PASS**.
- **WSL 관리 런타임 시작(후보의 Windows `browser-bridge.exe`):** 실제 WSL OpenCode **1.19.6**(`apiVersion: v1`), **2.4.5**·**2.5.1**(`v2`) 모두 `state: ready`(약 5초), MCP 상태의 `browser`는 `connected`, `runtime stop-all` 뒤 프로세스 없음. 오버레이는 v1이 `mcp.browser`만, v2가 `mcp.servers.browser`만(`codemode: false`) 담고, 명령은 `/bin/sh -c … agent-browser-mcp …` 보호 래퍼이며 `environment.WSL_INTEROP`은 `runtime.json`의 keeper 소켓과 같았다. Chrome 확장은 붙이지 않았고 도구 호출은 없다. 새 데이터 폴더의 1.19.6 첫 시작 정지는 두 번의 시작에서 나타나지 않았다.
- **기록해 둘 일:** 1.19.6의 첫 실행은 프로필에 포트를 적지 않아 Bridge가 검증용 OpenCode를 WSL loopback `127.0.0.1:4096`에 약 36초 띄웠다. 사용자의 OpenCode는 다른 인터페이스의 4096이라 겹치지 않았고 건드리지 않았다. 수동 절차([testing](./testing.md#실제-opencode-v2의-wsl-프로필-확인-수동))에 포트 지정 단계를 넣었다. 또 격리 설정 밖에서 `opencode --version`(1.19.6 빌드)을 실제 `HOME`으로 한 번 실행했다. 전역 설정 파일은 바뀌지 않았고, `~/.local/share/opencode`의 로그·DB에 흔적을 남겼는지는 사용자의 서비스도 같은 곳에 쓰고 있어 가릴 수 없었다.

### 운영 설치 업데이트 (2026-12-11)

사용자 결정(2026-12-11)에 따라 이 PC의 운영 설치(`%LOCALAPPDATA%\AgentBrowser`, 0.1.6)를 게시본으로 올렸다.

- **리허설:** 운영 설치를 임시 폴더에 복사해 설치 ID·포트를 바꾸고 Startup 없이 게시본 `setup.ps1`을 실행했다. 남아 있던 관리 런타임 기록 때문에 첫 실행은 변경 전에 거절됐고(의도한 동작), 설치돼 있던 0.1.6 Bridge의 `runtime stop-all`로 기록을 지운 뒤 0.8.0으로 올라갔다. 토큰·페어링·프로필 보존, `status`의 `serverVersion: 0.8.0`, 제거까지 확인했고 그동안 운영 설치의 manifest·`runtime.json`·Startup 바로 가기·Bridge 프로세스는 그대로였다.
- **운영 설치:** 같은 순서로 실행했다. 기록된 `wsl-main` 런타임은 서버가 떠 있지 않은 묵은 기록이었다(`stoppedProfiles: []`). `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir <운영 폴더>` 결과: `Version 0.8.0`, 포트 4317, Startup 바로 가기 유지, `Kept`·`Skipped` 없음. 설치 ID·토큰(해시 비교)·페어링된 확장 ID·`wsl-main` 프로필이 그대로이고 새 Bridge가 4317에서 듣는다. `doctor`는 `ok: true`(Bridge 0.8.0 인증, 프로필의 OpenCode는 v2 **2.5.1**, 런타임은 중지 상태)다. Startup 바로 가기는 업데이트 때 다시 쓰였고 해시가 설치 manifest와 같다. 대상은 버전과 무관한 `start-bridge.ps1`이고, 이 스크립트는 설치 상태의 현재 실행 파일(0.8.0)을 띄운다. 이전 버전 폴더는 `app\0.1.6-…`만 남았다.
- **남은 사용자 동작:** `chrome://extensions`에서 AgentBrowser 확장 새로고침 한 번. 확인 시점에 확장은 Bridge에 연결돼 있지 않았다.
- **게시 뒤 main에 반영한 것(다음 릴리스에 포함):** `setup.ps1`의 설치 완료 안내가 "OpenCode v1 installation"이라고만 하던 문구를 버전 표기 없이 고쳤다.

## v0.7.1 Windows preview — 게시 완료 (2026-12-10)

[v0.7.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.7.1)(prerelease)를 **2026-12-10 09:08:56 UTC / 18:08:56 KST**에 게시했다. 주석 태그는 [PR #62](https://github.com/jihoon22-lee/agent-browser/pull/62)의 main 병합 커밋 **`d17a722d266ef998ab507b593a1adfc357d7bb56`**를 가리킨다.

- **배포 ZIP:** **4,392,005 bytes / 38 files**, SHA256 **`c6663b7d25b2b15a1ebb5f25dc9f5d6407845c612269bef17da8ba018d3d6611`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/48507397332)의 Windows 작업이 만든 아티팩트다. PR #62 CI(Linux 12m17s·Windows 24m40s)와 main CI(Linux 12m16s·Windows 23m52s)가 모두 1차 실행에서 통과했다.
- **반영 내용:** 작업 완료 인식·스트리밍 안정화, A2UI 렌더링·파싱 보강, Bridge·MCP·Service Worker 견고화, 사이드 패널·설정 화면 정돈(세부는 `CHANGELOG.md`의 0.7.1)과, 2026-12-10 전체 검토에서 확인한 결함 수정이다.
  - **사이드 패널:** 재동기화가 대기 질문·권한·상태 조회 중 하나만 실패해도 전체 갱신을 건너뛰던 문제, v2 세션 목록의 하위 세션 혼입(`parentID=null`)과 **더 보기** 뒤 새로고침 때 목록이 줄던 문제, v2 셸 이벤트(`data.shell`) 형태 불일치, 번호 목록 번호 초기화, `ArtifactEmbed` 인라인 이미지 제거.
  - **확장 백그라운드·콘텐츠:** 요청 임대 정리에서 한 대화의 조회 실패가 다른 대화의 정리를 막던 문제, `browser_wait` 텍스트 조건의 전체 텍스트 재읽기(읽기 비용이 4ms 이상인 페이지만 간격을 둔다).
  - **Bridge:** WSL 프로필 + OpenCode v2의 interop 보호 래퍼 적용 위치(`mcp.servers.browser`), 재연결 뒤 다시 끊겼을 때 첫 끊김의 타이머가 45초 유예 없이 작업을 회수하던 문제, 실행 여부 불명 결과의 "The action ran" 문구.
  - **CI·의존성·문서:** Clippy `-D warnings`, 테스트 전용 `ws` 8.23.0, v1 전용으로 남아 있던 문서(`architecture.md`·`README.md`·`README-install.md`·`protocol.md`·`troubleshooting.md`·`user-guide.md`·`handoff.md`)를 v1/v2 결정(2026-12-06)에 맞춤, 완료된 계획 `docs/plans/opencode-v2-support.md` 삭제.
- **실제 실행으로 확인한 것 (모델 호출 없음):**
  - 격리한 OpenCode `2.4.5`에서 `GET /api/session?parentID=null`이 루트 세션만 돌려주는 것(없으면 하위 세션 3개 포함 5개)과 `session.shell.started`/`ended`의 실제 형태(`data.shell`, `ended`는 `data.output` 추가)를 확인했다.
  - 실제 Windows `browser-bridge.exe`(커밋 `10dde8f` 빌드, 이후 `bridge/src/runtime/interop.rs` 변경 없음) + 실제 WSL OpenCode `2.4.5`: `runtime start`가 `state: ready`·`apiVersion: v2`, `opencode serve` 프로세스의 오버레이는 `mcp.servers.browser.command`가 보호 래퍼이고 `environment.WSL_INTEROP`이 keeper 소켓과 같으며 `mcp.browser`는 없음, `GET /api/mcp`의 `browser`는 `connected`. 확인 뒤 `runtime stop-all`로 검증용 프로필만 종료했다.
- **로컬 검증(Linux + 실제 Windows interop, 최종 트리):** `cargo test --offline --locked --workspace -- --test-threads=4`(**314 통과 / 1 제외**), `cargo clippy --offline --locked --workspace --all-targets -- -D warnings`(경고 0건), 확장 `tsc --noEmit`, 확장 Vitest(**79 파일 / 1003 테스트 통과**), 확장 빌드 + MV3 CSP(`eval`/`new Function` 0건), `node scripts/ci-checks.mjs`(30 tracked `.md`), `pnpm --filter agent-browser-e2e check`, Linux Playwright E2E 전체(**272 통과 / 5 제외**, 9.0m), `cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc` + 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.7.1`).
- **E2E `W12` 간헐 실패 (제품 회귀 아님):** 1차 전체 E2E는 271 통과 / 5 제외 / 1 실패(`W12`)였다. `W04`의 fixture가 완료 시각이 없는 답변을 남기면 그 대화의 요청 임대가 30초 고아 유예까지 남는데, `W12`가 `panelBrowserRequest` 전체가 비었는지를 검사해 그 임대에 걸렸다. `W12`가 자기 세션의 임대만 검사하도록 고쳤다(`workbench-v2.spec.ts` + `workbench.spec.ts` 수정 전 반복 실행에서 4회 재현, 수정 후 43회 연속 통과). 남는 제품 동작: 마지막 답변에 완료 시각이 없는 유휴 세션은 임대가 생성 30초 뒤에야 풀린다.
- **E2E `B10` 간헐 실패 (테스트 하네스 경합, 제품 결함 아님):** 게시 뒤 올린 기록 커밋 `d534eea`의 main CI Windows 1차 실행에서 `B10`만 90초 타임아웃으로 실패했다(나머지 271 통과 / 5 제외, 다음 커밋 `9b1188b`의 main CI는 Linux 12m16s·Windows 24m47s로 1차 실행 통과). Linux 로컬에서 `board-navigation.spec.ts` 전체 반복으로 재현했고(6회차, 프로토콜 로그를 켠 실행은 1회차), CDP 로그로 원인을 확인했다. 확장이 연 탭에 Playwright가 붙는 동안 iframe이 커밋되면 그 iframe에는 Playwright utility world가 만들어지지 않는데, Playwright 1.64.0의 `expect`는 첫 판정을 제한 시간 없이 실행하면서(`_expectInternal`의 `noAbort` → `nullProgress`) 그 컨텍스트를 기다리므로 10초 `expect` 제한이 적용되지 않는다. `B10`이 그 탭의 iframe을 프레임 로케이터 대신 메인 월드(`frame.evaluate`)로 읽도록 고쳤다. 수정 후 같은 스펙 50회 연속 통과했고, 프로토콜 로그를 켠 25회 중 1회는 두 iframe 모두 utility world가 없는 실패 조건이었는데도 통과했다. 제품이 연 탭에 프레임 로케이터를 쓰는 다른 스펙은 없다. 2026-10-18부터 미해결로 두었던 B10 조사 절(heartbeat 겹침 가설)은 이 원인으로 종결해 삭제했다.
- **실행하지 않은 것:** 실제 모델 호출(라이브 대화), 설치 화면 육안 확인, 로컬 Windows 설치·업데이트·제거 스위트(PR·main CI의 Windows 작업에서만 통과). 재동기화 내성과 **더 보기** 유지는 분리한 함수의 단위 테스트로, 재연결 유예는 레지스트리 판정의 단위 테스트로 확인했고 훅·타이머 배선 자체를 따로 시험하지는 않았다.
- **게시본 검증 및 정리:** CI 아티팩트에서 `package-manifest.json`(37개 파일 SHA-256 일치, `Version: "0.7.1"`), `extension/manifest.json`(`0.7.1`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.7.1`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치(`cmp`) 및 `sha256sum -c`를 확인했다. 병합된 브랜치(`fix/v0.7.1-stability-a2ui-ux`), 임시 스크래치 스크립트·Playwright 로컬 산출물·Windows 임시 검증 폴더를 정리했다. 최종 파일은 `release/v0.7.1-main/`.

### 2026-12-10 전체 검토에서 나왔으나 v0.7.1에서 고치지 않은 항목

**확인** = 코드를 읽거나 실행해 직접 확인, **리뷰 보고** = 리뷰에서 보고됐고 직접 확인하지 않음, **의심** = 재현이 먼저 필요.

- **Bridge (확인):** OpenCode 버전 확인이 실패하면 경고 없이 v1 옵션으로 시작한다(`runtime/mod.rs`; 실제 Windows·WSL 재현이 필요해 미뤘다). `mcp` 모드는 `serve` 준비를 기다린 뒤에야 MCP 초기 응답을 한다(`lib.rs`; 준비 판정이 MCP `connected`에 기대므로 설계 변경이 필요하다). `doctor`가 프로필 하나의 오류로 전체 보고를 중단한다. 패널 요청 없이 만든 작업(CLI)이 다음 패널 요청을 막는 조건은 확인했고, 그 작업이 풀리지 않는다는 부분은 리뷰 보고다.
- **사이드 패널·요청 임대 (확인):** v2는 최신 200건 이전 기록과 서버 집계 토큰을 불러오지 않는다. 패널은 `messages`가 바뀔 때만 `request-finish`를 다시 보낸다. 확장의 `request.begin` 호출은 요청을 만들 때 한 곳뿐이라 Bridge 재연결 뒤 다시 보내지 않는다(영향은 확인하지 않았다).
- **사이드 패널 (리뷰 보고):** v2 권한 카드의 요청 출처 미표시, v2 커맨드 표기, 실패한 압축이 "진행 중"으로 남는 표시.
- **A2UI·Markdown (확인):** JSON 문자열 안의 실제 줄바꿈·`/* */` 주석 복구(재현 실행 전), 순서로 짝짓는 폼 자동 바인딩, 따옴표가 홀수인 줄에서 닫는 펜스를 놓치는 문제.
- **A2UI (리뷰 보고):** 최상위 배열의 카드 분리, `FormCard` 숫자 필드 `when`, A2UI 액션이 작성 중 초안을 덮어쓰는 문제.
- **콘텐츠·설치·CI (확인):** 10만 셀을 넘는 표의 구조화 추출 거부, 설치 마법사(C#)와 PowerShell의 시작 전 파일 검사 범위 차이, `unreadable_response` 테스트가 Windows CI 목록에 없음.
- **의심:** 서비스 워커 재시작 뒤 디버거 세션 잔류, 폐기된 작업 탭 되살리기, bfcache 복원 페이지의 작업 표시 잔류, 확장 리로드 뒤 콘텐츠 스크립트 재주입, 전달되지 않은 명령의 "실행됨" 보고, 스트림 재연결 직후 답변 중복, v1의 실행 중 슬래시 커맨드 대기.

## v0.7.0 Windows preview — 게시 완료 (2026-12-06)

[v0.7.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.7.0)(prerelease)를 **2026-12-06 06:50:01 UTC / 15:50:01 KST**에 게시했다. 주석 태그는 [PR #60](https://github.com/jihoon22-lee/agent-browser/pull/60)의 main 병합 커밋 **`306293cb78121f10cc0f5460b077bc0f0be81627`**를 가리킨다.

- **배포 ZIP:** **4,346,389 bytes / 38 files**, SHA256 **`6d680eb9489c85fcaa03be6b924dac347ee32d4f119bba710c9dc4cc96bf6816`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/47617722617)의 Windows 작업이 만든 아티팩트다. PR #58 CI(Linux 13m6s·Windows 28m2s), PR #59 CI(Linux 12m49s·Windows 26m58s), PR #60 CI(Linux 11m57s·Windows 24m10s), main CI(Linux 12m9s·Windows 24m44s)가 모두 1차 실행에서 통과했다.
- **포함 PR (OpenCode v2 전면 지원 Phase 1–3):**
  - **Phase 1 (`feat/v2-core`, [PR #58](https://github.com/jihoon22-lee/agent-browser/pull/58), `16be486`):** OpenCode v2.4.5 실측 OpenAPI(`docs/reference/opencode-2.4.5-openapi.json`), 호환성 문서(`docs/opencode-v2-compatibility.md`), Bridge v1/v2 자동 감지·`mcp.servers.browser` 오버레이·`--server` attach, Installer(C#/PowerShell) v1/v2 분기, Extension `AgentClient` + `OpenCodeV1Adapter` + `OpenCodeV2Adapter`.
  - **Phase 2 (`feat/v2-rich-ux`, [PR #59](https://github.com/jihoon22-lee/agent-browser/pull/59), `77cef73`):** Durable Session Log(`/api/experimental/session/:id/log?after=seq&follow=true`) 무손실 재연결 및 2초 폴링 억제(미지원 시 `/api/event` + `resync` 폴백), `LiveActivityDock` v2 정밀 시각화(TTFT·`tool.input.delta` 인자 준비·`tool.progress` 진행 바·`compaction` 라이브·`[백그라운드로 보내기]`), 실행 중 `Steer`/`Queue` 인박스 UI, 백그라운드 `Job` 트레이, 3단계 `Revert` 스테이징 파일 미리보기 배너, 저장된 권한 규칙(`permission/saved`) 관리, Git 브랜치/변경 수 배지(`Vcs.Branch`), 워크스페이스 사용 한도(`usage/limits`) 게이지, 320px/440px × Latte/Mocha WCAG ≥4.5:1 대비·오버플로우 검증 및 렌더링 PNG 육안 폴리싱, 실환경 v2.4.5 이슈(`Vcs.Branch` 객체 파싱 및 `GET /api/session/:id/message?order=asc`) 수정.
  - **Phase 3 (`feat/v2-a2ui`, [PR #60](https://github.com/jihoon22-lee/agent-browser/pull/60), `306293c`):** `Form` ↔ A2UI 통합 렌더러(`FormCard.tsx`: 6종 필드, `when` 조건부 표시 엔진, `external` HTTP(S) 보안 가드, 인라인 검증), A2UI 토글과 `instructions/entries/agent-browser-a2ui` 즉시 동기화, v2 네이티브 스킬 활성화(`POST /api/experimental/session/:id/skill`), v2 A2UI 버튼 회신 `metadata({ source: "a2ui" })` + 접이식 **A2UI 액션 칩** + 실행 중 `steer`, 선별 신규 커스텀 위젯 3종(`DiffPreview`, `ArtifactEmbed`, `StepList`, `SKILL.md` 문서화), `artifacts` 목록 연동, `0.7.0` 버전 승격.
- **실제 격리 WSL `opencode v2.4.5` + Zen 무료 모델 라이브 검증 (`opencode/big-pickle`, 2026-12-06):**
  - 격리 `XDG_*` + `OPENCODE_CONFIG_CONTENT`(`mcp.servers.browser` 연결 확인)로 실제 `opencode v2.4.5` + `browser-bridge 0.7.0` + Chrome Extension `0.7.0` 실행.
  - 로컬 `search.html` 탭을 실제 브라우저 MCP 도구(7회 호출)로 읽고 A2UI 대시보드 카드(`StatCard` 2개 + `KeyValue` + `Button`, Validation 폴백 0건) 생성 → 버튼 클릭 시 구조화 `metadata` 기반 `A2UI 액션 · run_search` 칩 표시 및 실행 중 `즉시/대기` 전환까지 PNG 스크린샷으로 육안 확인 완료.
- **로컬 검증(Linux + 실제 Windows interop):**
  - `cargo clippy --offline --locked --workspace --all-targets -- -D warnings`(경고 0건), `cargo test --offline --locked --workspace -- --test-threads=4`(전체 통과), `cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc` + 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.7.0`).
  - 확장 Vitest(**79 파일 전체 통과**), 확장 Vite 빌드 + MV3 CSP(`eval`/`new Function` 0건), `node scripts/ci-checks.mjs`(31 tracked `.md`), `python3 tests/install/package_release_test.py`(4/4), `pnpm --filter agent-browser-e2e check`, Playwright `workbench.spec.ts` + `workbench-v2.spec.ts`(**29/29 통과**, V2-01~V2-08 포함), 격리 `opencode v2.4.5` 통합 테스트(`opencode-v2-api.mjs`, `opencode-v2-stream.mjs` 통과).
  - PowerShell 5.1 `tests/install/jsonc.tests.ps1`(4개 그룹 통과) 및 C# `NativeCoreTests.exe` 통과. 전체 Windows Chrome E2E·PowerShell 5.1 설치/업그레이드/롤백/제거·GUI 엔진 회귀 스위트는 PR CI 및 main CI Windows 잡에서 통과했다.
- **게시본 검증 및 정리:** CI 아티팩트에서 `package-manifest.json`(37개 파일 SHA-256 일치, `Version: "0.7.0"`), `extension/manifest.json`(`0.7.0`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.7.0`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치(`cmp`) 및 `sha256sum -c`를 확인했다. 병합된 브랜치(`feat/v2-core`, `feat/v2-rich-ux`, `feat/v2-a2ui`), 임시 스크래치 스크립트·스크린샷·Playwright 로컬 산출물·Windows 임시 검증 폴더를 모두 정리했다. 최종 파일은 `release/v0.7.0-main/`.

## v0.6.2 Windows preview — 게시 완료 (2026-11-27)

[v0.6.2](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.6.2)(prerelease)를 **2026-11-27 02:57:10 UTC / 11:57:10 KST**에 게시했다. 주석 태그는 [PR #57](https://github.com/jihoon22-lee/agent-browser/pull/57)의 main 병합 커밋 **`550f864e074cbd1680f41cbe7b49951751dceec9`**를 가리킨다.

- **배포 ZIP:** **4,276,936 bytes / 38 files**, SHA256 **`bb03ae98cb68b39633aff637949687e2e0abc294b93b554e03b6eee4ef685b08`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/45927582393)의 Windows 작업이 만든 아티팩트다. PR CI(Linux 11m26s·Windows 22m38s)와 main CI(Windows 24m28s, Linux는 1차 `B10` 90초 타임아웃 재실행 후 11m47s 통과)가 모두 성공했다.
- **반영 내용 (실제 LLM 라이브 검증 기반 A2UI 폼 자동 바인딩 패치):**
  - `parser.ts`에 `autoBindFormInputs`를 추가해 LLM이 `TextField`/`ChoicePicker`/`CheckBox`/`Slider`/`DateTimeInput`의 `value`에 `{"@path": ...}` 대신 정적 리터럴(`""`, `["query"]` 등)을 출력하더라도 버튼/표 액션 `context`의 미연결 `@path`(또는 `/_form/<id>`)와 `dataModel` 초기값을 자동 연결하고, 빈 버튼 `context`에도 자동 연결 필드를 포함하도록 보강했다.
  - `SafeTextFieldComponent`(`catalog.tsx`)에 로컬 상태 폴백을 추가해 바인딩이 없는 `TextField`에서도 키 입력이 무시되지 않도록 수정했다.
- **실제 OpenCode 라이브 검증 (격리 `OPENCODE_CONFIG`, OpenCode `1.19.6`, Zen 무료 모델 2종):**
  - `v0.6.1` 기준 `opencode/big-pickle`·`opencode/deepseek-v4.1-flash-free` 모두 실제 `search.html` 탭 대시보드/비교 표 및 `Card` 폼 생성(4/4, Validation 폴백 0건, 콘솔 오류 0건) 및 버튼 제출을 확인했고, 이 과정에서 `deepseek`의 정적 리터럴 폼 입력 바인딩 누락을 발견했다.
  - `v0.6.2` 보완 후 `opencode/deepseek-v4.1-flash-free` 라이브 재검증에서 정적 리터럴 `ChoicePicker`(`["검색어"]`) + `TextField` 메모(`"실검증 테스트 메모"`)가 자동 바인딩되어 `[A2UI 액션: submit_form]`(`{"selected": "검색어", "memo": "실검증 테스트 메모"}`)으로 정확히 전송되는 것을 스크린샷 육안 확인까지 완료했다.
- **로컬 검증(Linux + 실제 Windows interop):** `cargo clippy --offline --locked --workspace --all-targets -- -D warnings`, `cargo test --offline --locked --workspace -- --test-threads=4`(전체 통과), 확장 Vitest(**77 파일 / 972 테스트 통과**), 확장 빌드 + MV3 CSP(`eval`/`new Function` 0건), `node scripts/ci-checks.mjs`, Playwright `workbench.spec.ts` W21 통과, `cargo xwin build --release` + 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.6.2`).
- **게시본 검증 및 정리:** CI 아티팩트에서 `package-manifest.json`(37개 파일 SHA-256 일치, `Version: "0.6.2"`), `extension/manifest.json`(`0.6.2`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.6.2`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치(`cmp`) 및 `sha256sum -c`를 확인했다. 병합된 브랜치(`fix/v0.6.2-form-autobind`), 임시 스크래치 스크립트·스크린샷·Playwright 로컬 산출물·Windows 임시 검증 폴더를 모두 정리했다. 최종 파일은 `release/v0.6.2-main/`.

## v0.6.1 Windows preview — 게시 완료 (2026-11-27)

[v0.6.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.6.1)(prerelease)를 **2026-11-27 01:23:30 UTC / 10:23:30 KST**에 게시했다. 주석 태그는 [PR #56](https://github.com/jihoon22-lee/agent-browser/pull/56)의 main 병합 커밋 **`8745872d1fde9cabb1888bf8afb8f2129dce7b48`**를 가리킨다.

- **배포 ZIP:** **4,276,657 bytes / 38 files**, SHA256 **`4d645731f64adc89afa0f1840147a0322b3495659410c5e76913d5e58cb0eea4`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/45920219875)의 Windows 작업이 만든 아티팩트다. PR CI(Linux 11m59s·Windows 21m16s)와 main CI(Linux 12m17s·Windows 20m24s)가 모두 성공했다.
- **반영 내용 (`v0.6.0` 실사용 A2UI `Validation` 렌더링 오류 해결 + 상세 코드 리뷰 핫픽스):**
  - **A2UI LLM 호환성 및 렌더링 복구:** `parser.ts`에서 LLM이 자주 생성하는 `Card`의 `children`/`title`(단일 `child` + `Column` 래퍼 자동 변환), 중첩 인라인 컴포넌트 트리 평탄화, `children: { explicitList }` v0.8 구문, 하이픈 포함 ID(`stat-1` 등 → UAX #31 식별자로 일관 치환), `Button.label`, `Text.variant: "h1"~"h3"`, `Row`/`Column` CSS 여분 속성(`gap`/`padding`/`alignment`/`distribution`), `DataTable` 객체 배열 행, `TextField`/`CheckBox`/`Slider` 필수 기본값 누락, `version: "v1.0"` 등을 자동 정규화하도록 보강했다. `A2UI_SYSTEM_PROMPT`와 `SKILL.md`에 `catalogId`가 조회(fetch)용 URL이 아닌 식별자임을 명시하고 전체 컴포넌트 스키마·예시를 완결형으로 내장했다. `A2uiCard.tsx`에 유효 컴포넌트 격리 복구와 `A2uiErrorBoundary` 키 리셋을 추가했다.
  - **A2UI 보안·액션·안정성:** `Image`를 커스텀 `SafeImageComponent`로 교체해 원격 `http(s)` 이미지의 `<img>` 자동 로드를 차단(안전 링크 표시, 인라인 래스터 `data:image/*;base64`만 라이트박스, `data:image/svg+xml` 차단)하고, `TextField`를 라이트 DOM `SafeTextFieldComponent`로 교체·v0.9 `safeV09Catalog`에서 `Video`/`AudioPlayer`를 제거했다. Zod 검증 전 컬렉션 상한(표 열 30·행 200·KV 50·하위 100)을 강제했다. `MessageProcessor` 생성·정리를 `useEffect` 내부로 이동하고, `onA2uiAction` 결과를 `sent`/`drafted`/`blocked`로 구분하며, `DataTable.onSelectAction.event.context` 내 `@path` 바인딩과 들여쓰기된 ```` ```a2ui ```` 펜스를 지원한다.
  - **리치 뷰어 및 `LiveActivityDock`:** `InteractiveTable`의 검색 필터링 상태 선택 건수·내보내기·액션 전달을 현재 표시 행으로 한정하고 헤더 전체 선택 및 행 축소 시 만료 인덱스 정리를 추가했다. `ImagePreview` 라이트박스의 `Escape` 캡처 전파 차단 및 포커스 복원, `LiveActivityDock` 세션 전환 시 할 일 펼침 초기화·`waiting` 경과 시간 표시·`document.hidden` 타이머 갱신 생략을 반영했다.
- **로컬 검증(Linux):** `cargo clippy --offline --locked --workspace --all-targets -- -D warnings`(경고 0건), `cargo test --offline --locked --workspace`(전체 통과), 확장 Vitest(**77 파일 / 971 테스트 통과**, LLM 비정형 페이로드·보안·필터 선택·타이머 회귀 포함), 확장 Vite 빌드 + MV3 CSP 검사(`eval`/`new Function` 0건), `node --test scripts/ci-checks.test.mjs`(4/4), `python3 tests/install/package_release_test.py`(4/4), `node scripts/ci-checks.mjs`, Linux Playwright `workbench.spec.ts` W01–W21(**21/21 통과**). 갱신된 W21 Latte/Mocha 440px/320px 스크린샷을 육안 확인했다(원격 이미지 링크 카드·라이트 DOM `TextField`·헤더 전체 선택 포함).
- **로컬 실제 Windows 검증(WSL interop):** `cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc`, 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.6.1`), `node scripts/generate-third-party-notices.mjs`(186 packages), `scripts/package-release.py`(38 files). 전체 Windows Chrome E2E 및 PowerShell 5.1 설치/패키징 스위트는 PR CI 및 main CI의 Windows 잡에서 통과했다.
- **게시본 검증:** CI 아티팩트에서 `package-manifest.json`(37개 파일 SHA-256 일치, `Version: "0.6.1"`), `extension/manifest.json`(`0.6.1`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.6.1`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치(`cmp`) 및 `sha256sum -c`를 확인했다. 병합된 브랜치(`fix/v0.6.1-review`)와 임시 검증 폴더를 정리했다. 최종 파일은 `release/v0.6.1-main/`.
- **실행하지 않은 것:** 사내 실환경 LLM 모델의 라이브 A2UI 생성 호출(비정형 LLM 출력 패턴 조합 회귀 테스트 및 합성 OpenCode v1 E2E로 검증).

## v0.6.0 Windows preview — 게시 완료 (2026-11-27)

[v0.6.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.6.0)(prerelease)를 **2026-11-26 23:54:03 UTC / 2026-11-27 08:54:03 KST**에 게시했다. 주석 태그는 [PR #55](https://github.com/jihoon22-lee/agent-browser/pull/55)의 main 병합 커밋 **`83cb0b6533f627f29eb57741f8f520b6553dfe7d`**를 가리킨다.

- **배포 ZIP:** **4,265,765 bytes / 38 files**, SHA256 **`5e16ffe8ccf9c7cb19bad8d45116eebfd10e884a9f4b85f6ecf65b0b06016ad3`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/45853921345)의 Windows 작업이 만든 아티팩트다. PR CI(Linux 13m8s·Windows 24m26s)와 main CI(Linux 13m1s·Windows 25m7s)가 모두 성공했다.
- **반영 내용 (Phase 1 AI-ful 사이드 패널 리디자인 + Phase 2 공식 `@a2ui/react` 생성형 UI):**
  - Catppuccin 4개 테마에 AI 토큰(`--ai`, `--ai-surface`, `--accent-soft`, `--warning`)을 확장하고 전 조합 WCAG 4.5:1 대비를 유지하며 세그먼트 탭, 인라인 SVG 아이콘, 스파클 브랜드 마크, 플로팅 카드형 컴포저, 컨텍스트 미니 게이지, 도구 스텝 레일, 추론 미리보기를 적용했다.
  - 입력란 위 **실시간 작업 상태 독(`LiveActivityDock`)**(추론·도구 실행·재시도·직접 조작 대기, 경과 시간, 작업 탭 바로가기, 접이식 `todo.updated` 진행 바)과 리치 결과 뷰어(`InteractiveTable` 숫자·한국어 통화 정렬/검색/CSV·MD 내보내기, `browser_batch` 단계 미리보기, `ImagePreview` 클릭 확대 라이트박스)를 추가했다.
  - 고정 버전 `@a2ui/react@0.16.1`, `@a2ui/web_core@0.16.1`, `zod@3.25.76`을 번들링(`chunks/a2ui-*.js`, `eval`/`new Function` 0건)하고, ```` ```a2ui ```` JSON/JSONL 스트리밍 스켈레톤·원문 폴백, 브라우저 커스텀 카탈로그(`StatCard`, `Badge`, `KeyValue`, `DataTable`, `TabLink`, `ProgressBar`), OpenCode v1 액션 회신, **작업 도구 → A2UI 생성형 카드** 토글 및 `SKILL.md` 복사/내보내기, 피싱 방어(비밀번호 입력 차단·비 HTTP(S) URL 제거)를 구현했다.
  - `scripts/generate-third-party-notices.mjs`에 npm 라이선스 fallback을 추가하고 `@lit-labs/ssr-dom-shim@1.6.0`의 BSD-3-Clause 라이선스를 `scripts/licenses/`에 고정했다(총 186개 제3자 패키지).
- **로컬 검증(Linux):** `cargo clippy --offline --locked --workspace --all-targets -- -D warnings`(경고 0건), `cargo test --offline --locked --workspace`(전체 통과), 확장 Vitest(**77 파일 / 964 테스트 통과**, 신규 `live-activity-dock`·`rich-result-viewers`·`a2ui` 회귀 포함), 확장 Vite 빌드 + MV3 CSP 검사, `node scripts/ci-checks.mjs`, `tests/install/package_release_test.py`, 합성 Node 회귀, Linux Playwright E2E(**264 통과 / 5 제외**, 신규 W20·W21 포함). Latte/Mocha 및 320px/400px/440px 실제 렌더링 PNG 스크린샷을 육안 확인했다.
- **로컬 실제 Windows 검증(WSL interop):** `cargo xwin build --release`, 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.6.0`), `scripts/package-release.py`(38 files, 186 third-party packages), `tests/install/package.tests.ps1`(**5/5 통과**).
- **게시본 검증:** CI 아티팩트에서 `package-manifest.json`(37개 파일 SHA-256 일치, `Version: "0.6.0"`), `extension/manifest.json`(`0.6.0`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.6.0`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치(`cmp`) 및 `sha256sum -c`를 확인했다. 병합된 브랜치와 임시 테스트 산출물을 정리했다. 최종 파일은 `release/v0.6.0-main/`.
- **실행하지 않은 것:** 실제 외부 유료/무료 LLM 모델의 라이브 A2UI 생성 호출(합성 OpenCode v1 서버 및 스트리밍 fixture로 검증).

## v0.5.5 Windows preview — 게시 완료 (2026-11-24)

[v0.5.5](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.5.5)(prerelease)를 **2026-11-24 09:48:25 UTC / 18:48:25 KST**에 게시했다. 주석 태그는 [PR #54](https://github.com/jihoon22-lee/agent-browser/pull/54)의 main 병합 커밋 **`249157ef46b5bd70532215c6df4e0b7e8c3c28f7`**를 가리킨다.

- **배포 ZIP:** **4,094,555 bytes / 37 files**, SHA256 **`228a9a091aa5e60aa9442d4dcffe8ca0e603a18c399209f96c871591b4084b5f`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/45364779540)의 Windows 작업이 만든 아티팩트다. main CI의 Linux(12m4s)·Windows(23m50s) 작업이 모두 성공했다.
- **반영 내용 (`v0.5.4` 최종 코드 리뷰 핫픽스):**
  - Critical 1건: `SafeMarkdown.tsx` 인라인 링크 정규식의 중첩 수량자(ReDoS) 제거 및 이스케이프 기울임체(`\*`) 수정.
  - Medium 9건 및 주요 Low/Nit: `MessageCard` `onRetry` 메모이제이션 복구, 320px 미디어 쿼리 캐스케이드 및 Options 하단 여백 수정, SSE 델타 rAF 버퍼 정리(`clearDeltas`), `ServeClient` 멀티턴 최신 오퍼레이션 레인 유지, `Store::read()` 단일 핸들 TOCTOU 해소, WebSocket 버퍼 상한 및 `operation.pause`/`resume`·페어링 비교 보강, Shadow DOM `rowText` 쿼리·ARIA 테이블/그리드 스냅샷 `ref` 및 Shadow 행 추출, `overflow-x: hidden` 가로 스크롤 폴백, `urlWait` 마감 반영, `<select multiple>` 상한, `dedupe` 쓰기 실패 캐시 무효화, PowerShell `finally` 개별 `try/catch` 보호·root→leaf `Assert-PlainPath`/`PlainPath` 통일, `SetupForm` 좁은 창 리사이즈 최소 폭 유지 및 `DetectExtension` 창 닫힘 가드.
- **로컬 검증(Linux):** `cargo clippy --locked --workspace --all-targets -- -D warnings`(경고 0건), `cargo test --locked --workspace`(전체 통과), 확장 Vitest(**74 파일 / 949 테스트 통과**, ReDoS·Shadow DOM·ARIA 테이블 회귀 추가), 확장 빌드, `node scripts/ci-checks.mjs`, `tests/install/package_release_test.py`, Linux Playwright E2E(**262 통과 / 5 제외**).
- **로컬 실제 Windows 검증(WSL interop):** `cargo xwin build --release`, `scripts/package-release.py`(37 files, `0.5.5`), `SetupFlowTests`(**33/33 통과**), `SetupDisplayTests`(10pt/12.5pt/15pt/20pt 통과), `ManagedPathTests`(**3/3 통과**), `tests/install/package.tests.ps1`(**5/5 통과**).
- **게시본 검증:** CI 아티팩트에서 `package-manifest.json`(36개 파일 SHA-256 일치, `Version: "0.5.5"`), `extension/manifest.json`(`0.5.5`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.5.5`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치(`cmp`) 및 `sha256sum -c`를 확인했다. 병합된 브랜치와 임시 테스트 산출물을 정리했다. 최종 파일은 `release/v0.5.5-main/`.

## v0.5.4 Windows preview — 게시 완료 (2026-11-24)

[v0.5.4](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.5.4)(prerelease)를 **2026-11-24 07:55:07 UTC / 16:55:07 KST**에 게시했다. 주석 태그는 [PR #53](https://github.com/jihoon22-lee/agent-browser/pull/53)의 main 병합 커밋 **`b16dff19c48395cab1b131779465e0a56bca81d7`**를 가리킨다.

- **배포 ZIP:** **4,100,273 bytes / 37 files**, SHA256 **`b1d7f0b6662f2caf0f91531285805270daea716f301fab3184aa2cc8e79009ce`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/45348430192)의 Windows 작업이 만든 아티팩트다. main CI의 Linux(12m56s)·Windows(23m49s) 작업이 모두 성공했다.
- **포함 PR (전체 코드베이스 리뷰 개선 Track 1–4):**
  - Track 1 안정성·신뢰성: [PR #50](https://github.com/jihoon22-lee/agent-browser/pull/50) (`f72450c`)
  - Track 2 핫패스 성능 최적화: [PR #51](https://github.com/jihoon22-lee/agent-browser/pull/51) (`da35d1c`)
  - Track 3 브라우저 제어·UI/접근성·Windows 설치 마법사 UX/DPI: [PR #52](https://github.com/jihoon22-lee/agent-browser/pull/52) (`b6e3d12`)
  - Track 4 Clippy/데드코드 정리·대형 파일 책임별 분리·문서·`0.5.4` 버전 갱신: [PR #53](https://github.com/jihoon22-lee/agent-browser/pull/53) (`b16dff1`)
- **로컬 검증(Linux):** `cargo clippy --locked --workspace --all-targets -- -D warnings`(경고 0건), `cargo test --locked --workspace`(전체 통과), 확장 Vitest(**74 파일 / 947 테스트 통과**), 확장 빌드, `node scripts/ci-checks.mjs`, `tests/install/package_release_test.py`, Linux Playwright E2E(**262 통과 / 5 제외**).
- **로컬 실제 Windows 검증(WSL interop):** `cargo xwin build --release`, `scripts/package-release.py`(`csc.exe` 분리 C# 빌드·버전·인벤토리 검증), `SetupFlowTests`(**33/33 통과**), `SetupDisplayTests`(10pt/12.5pt/15pt/20pt 통과 및 PR #52에서 실제 `PrintWindow` PNG 육안 확인 — 마법사 0–7단계·`final-actions`·고급 설정 대화상자), `ManagedPathTests`(**3/3 통과**), `tests/install/package.tests.ps1`(**5/5 통과**, `build-release.ps1` 결정적 ZIP 및 PS 5.1 설치/재설치/제거).
- **게시본 검증:** CI 아티팩트에서 `package-manifest.json`(36개 파일 SHA-256 일치, `Version: "0.5.4"`), `extension/manifest.json`(`0.5.4`), 실제 Windows `browser-bridge.exe --version`(`browser-bridge 0.5.4`)을 확인했다. 게시 후 GitHub Release에서 ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치(`cmp`) 및 `sha256sum -c`를 확인했다. 병합된 브랜치를 정리했다. 최종 파일은 `release/v0.5.4-main/`.

## v0.5.1 Windows preview — 게시 완료 (2026-11-19)

[v0.5.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.5.1)(prerelease)를 **2026-11-19 12:15:49 UTC / 21:15:49 KST**에 게시했다. 주석 태그는 [PR #49](https://github.com/jihoon22-lee/agent-browser/pull/49)의 main 병합 커밋 **`071bc8f0dbde9da324c4ced061cc5c10afb75f39`**를 가리킨다.

- **배포 ZIP:** **4,007,605 bytes / 37 files**, SHA256 **`54276324badd171c4ea67335c1fc491a3b0a16e2b9a856d50f20de49c147be55`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/44518191291)의 Windows 작업이 만든 아티팩트다. main CI의 Linux·Windows 작업이 모두 성공했다.
- **PR CI:** 첫 실행과 재실행에서 Linux B10이 알려진 단계(`first-frame-visible`)로 실패했다. 제품 snapshot은 두 iframe을 읽은 상태였고, 배경 탭의 화면 표시 확인이 멈춘 것이라 시험에서 탭을 앞으로 가져온 뒤 확인하도록 고쳤다. 이후 PR CI와 main CI 모두 통과.
- **게시본 검증:** 다시 내려받아 CI 아티팩트와 바이트 일치, `sha256sum -c`, 확장 버전 0.5.1을 확인했다. 병합된 브랜치를 정리했다. 최종 파일은 `release/v0.5.1-main/`.

## v0.5.1 — 속도: 여러 단계 한 번에 (2026-11-19)

`feat/speed-measure`에서 진행했다. 계획 3단계(측정 → 묶음 도구 → 측정 결과에 따라 클릭 대기 단축)를 따랐다.

- **측정 방법:** 에이전트 실행기에 `--paid-budget`(달러 상한)을 더해 사용자가 승인한 `openai/gpt-6-luna`만 격리 설정·해당 키 하나로 실행했다. OpenCode가 보고한 비용이 상한에 닿으면 실행을 끝낸다. 무료 모델 실행은 그대로다. 과제는 기존 goal 과제(검색 → 새 탭 상세 → 표 읽기 → 원래 탭 → 해제), Linux Chrome, OpenCode 1.19.5.
- **측정 결과(묶음 도구 전, 3회 모두 성공):** 작업 18.8·19.0·32.5초 중 브라우저 도구 시간은 1.5·0.6·1.1초(3~8%). 나머지는 모델 단계 7~8회. 그래서 **클릭 대기 단축은 하지 않았다**(줄여도 전체의 몇 %).
- **바뀐 것:** `browser_batch`(click·fill·select·press 1~6단계). 각 단계는 개별 도구와 같은 경로(검사·넘겨받기 대기·게이트)로 실행하고, 실패·페이지 변경·새 탭·대화상자·20초 경과에서 멈춘다. 시작 전에 모든 단계 인수를 검사한다. 도구 설명 크기 한도(8,500자)를 지켰다.
- **측정 결과(묶음 도구 후, 3회 모두 성공):** 3회 모두 모델이 `browser_batch`로 입력·선택·검색을 한 번에 했다. 모델 단계 6~7회, 작업 15.7·12.6·15.2초(중앙값 약 19초 → 15초, 약 20% 단축). 표본이 3회라 수치는 방향을 보는 정도다.
- **비용:** 측정 전체 약 0.007달러(누적 약 0.017달러, 승인 예산 2달러).
- **실행한 검증(Linux):** Bridge 단위 전체, 확장 단위, 실행기 단위 20개, 새 E2E J41(한 번에 입력·저장, 실패 단계에서 멈추고 실행한 수 보고, 잘못된 단계가 있으면 아무것도 실행 안 함). Linux E2E 전체 **260 통과/1 실패/5 제외**: 실패한 S16은 도구 개수(16→17) 단언이라 고친 뒤 다시 실행해 통과.

## v0.5.0 Windows preview — 게시 완료 (2026-11-19)

[v0.5.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.5.0)(prerelease)를 **2026-11-19 10:36:33 UTC / 19:36:33 KST**에 게시했다. 주석 태그는 [PR #48](https://github.com/jihoon22-lee/agent-browser/pull/48)의 main 병합 커밋 **`66429d20b7f63a7289c9ec7e0af7d69f03ca5878`**를 가리킨다.

- **배포 ZIP:** **3,985,080 bytes / 37 files**, SHA256 **`91d724e2f8ef53b8c88523df717839fa7dbff84bdd19a8b37ed630adc0bb1d12`**. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/44503561407)의 Windows 작업이 만든 아티팩트다. PR CI와 main CI의 Linux·Windows 작업이 모두 성공했다.
- **게시본 검증:** 다시 내려받아 CI 아티팩트와 바이트 일치, `sha256sum -c`, 확장 버전 0.5.0을 확인했다. 병합된 브랜치를 정리했다. 최종 파일은 `release/v0.5.0-main/`.

## v0.5.0 — 여러 대화의 동시 작업 (2026-11-19)

한 대화가 브라우저 작업을 하는 동안 다른 대화에서도 지시를 보낸다. `feat/concurrency-gate`에서 진행했다. 계획의 2-1~2-5를 한 브랜치에서 과제 단위 커밋으로 나눴고, 2-1~2-4는 동작이 바뀌지 않는 상태로 테스트한 뒤 2-5에서 켰다. 중간 단계는 따로 게시하지 않았다.

- **바뀐 것:** Bridge 게이트가 작업·요청을 목록으로 관리(한 탭은 한 작업, 상한 4). 패널이 `concurrent`로 표시한 요청끼리만 함께 진행하고, 혼자 진행하는 요청·CLI 작업·이전 버전 확장은 지금처럼 하나씩. 요청이 한 번 겹치면 ID 없는 호출을 묶지 않는다. MCP 프록시는 요청마다 연결(레인)을 따로 써서 서로의 응답을 기다리지 않는다. 확장의 신뢰 입력·취소·작업 표시·아이콘·탭 그룹·대화상자·화면 캡처·첨부 대상이 작업별, 패널 요청 기록이 대화별. 다운로드 후보는 작업이 하나일 때만 기록. 설정 **동시 작업**(기본 켬).
- **하지 않은 것:** OpenCode 플러그인으로 호출에 세션을 붙이는 정확한 귀속은 넣지 않았다. 겹친 요청에서는 모델이 요청 ID를 붙여야 하고, 빠뜨리면 실행하지 않고 다시 시도하라는 안내를 받는다. 숨은 탭의 느려짐은 실제 Windows에서 재지 않았다.
- **리뷰:** 독립 리뷰가 찾은 6건(다른 작업의 캡처 삭제, 캡처 개수 상한 공유, 첨부가 다른 대화의 탭을 읽음, `operationId:null` 생성 호출의 레인 유실, 레인 재사용으로 직렬화, 다른 대화의 attach 중 요청 시작 실패)을 모두 고쳤다. 전체 E2E의 F1(삭제된 프로필의 요청이 다른 대화 전송 때 정리되지 않음)도 고쳤다.
- **실행한 검증(Linux):** 확장 단위 **923개**, Bridge 단위 전체 통과, 새 E2E J40(두 대화가 각자 탭에서 편집·저장, 남의 탭 attach 거부, 한쪽 종료 뒤 다른 쪽 계속). 리뷰 수정 뒤 Linux E2E 전체 **261 통과/5 제외**.
- **성능:** 이번에는 A-B-B-A 성능 비교를 하지 않았다. 바뀐 경로는 Bridge 게이트·프록시 레인과 확장 상태 관리이고 페이지를 읽는 `content.js`는 그대로다.

## v0.4.5 Windows preview — 게시 완료 (2026-11-19)

[v0.4.5](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.4.5)(prerelease)를 **2026-11-19 09:11:42 UTC / 18:11:42 KST**에 게시했다. 주석 태그는 [PR #47](https://github.com/jihoon22-lee/agent-browser/pull/47)의 main 병합 커밋 **`09658f9755d4fb59db60cafb20f547c70bf818ad`**를 가리킨다.

- **배포 ZIP:** **3,958,711 bytes / 37 files**, SHA256 **`ee8c028e739fbec047ff8871ea9e859282db00404753e95b6ff661668869867c`**. `SHA256SUMS` 별도 게시. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/44476777799)의 Windows 작업이 만든 아티팩트다.
- **소스·CI:** PR CI와 배포 커밋 main CI의 Linux·Windows 작업이 모두 성공했다.
- **게시본 검증:** ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치, `sha256sum -c`, 확장 버전 0.4.5를 확인했다.
- **리뷰 반영 뒤 검증:** 독립 리뷰의 작은 지적(고른 탭이 닫힐 때 알림, 늦게 끝난 오래된 목록 무시, 탭이 계속 바뀔 때 1초 안에 목록 갱신, 탭 이동 감지, 첨부의 닫힌 탭 안내)을 고친 뒤 확장 단위 **904개**와 W19·C04 E2E를 다시 실행해 통과했다. 아래의 전체 E2E 260개는 이 수정 전 실행이다.
- **정리:** 병합된 작업 브랜치를 로컬·원격에서 삭제했다. 최종 파일은 `release/v0.4.5-main/`에 있다.

## v0.4.5 — 작업 대상 고르기 (2026-11-19)

패널의 **대상**에서 팝업형 창을 포함한 창·탭을 요청 대상으로 고른다. `feat/target-picker`에서 진행했다.

- **바뀐 것:** 창 목록에 팝업형 창(`type`), 대상 선택(`TargetPicker`, 보내기와 같은 행), 고른 탭을 보내기 직전에 다시 확인하고 쓸 수 없으면 다른 탭으로 넘어가지 않고 보내지 않음, 진행 중 작업이 없을 때 **현재 탭**·**선택 영역**이 고른 탭을 읽음. "자동"과 Bridge의 `request.begin` 인자는 바뀌지 않았다.
- **확인만 하고 바꾸지 않은 것:** 작업 탭이 팝업형 창에 있을 때 링크 새 탭, `new`의 팝업 `windowId`, 작업 탭 창을 이어받는 `new`는 Chrome이 모두 일반 창에 만들고 작업에 편입된다(E2E C04c로 고정).
- **실행한 검증(Linux):** 확장 단위 **899개**, Bridge **278개**, Linux E2E **260 통과/5 제외**(새 C04b·C04c·W19 포함). 기존 `workbench.test.ts`의 "입력창에 label 블록 없음" 검사가 처음 구현에서 실패해 마크업을 고쳤다(테스트는 그대로). 320·440px 패널 화면을 확인했다: 자동 상태는 440px에서 기존처럼 한 행, 320px에서는 대상·보내기가 다음 행으로 내려간다.
- **성능:** main과 이 브랜치를 50표본씩 비교한 첫 측정은 큰 페이지 읽기가 25~238% 느리게 나왔다. 이 PC의 다른 작업 부하(부하 평균 5~25)가 컸다. 큰 페이지를 읽는 `content.js`는 기준과 바이트 단위로 같고 Bridge 소스 변경도 없다. 같은 작업 폴더·Bridge에서 확장 빌드만 A-B-B-A로 8회(각 20표본) 번갈아 재자 모든 항목의 p50 차이가 ±5% 안이었다(5,000행 snapshot +0.5%, query −1.9%, fill −0.6%; 1,000행 snapshot −9.4%). 같은 빌드도 회차별로 최대 3배 흔들렸다. 정확도 13/13, 오대상·거짓 성공·중복·중단 뒤 입력 0.
- **0단계 확인(별도):** 중단 뒤 늦은 호출이 다음 요청에 묶이는 경로는 재현되지 않았다. OpenCode 1.19.5는 세션 중단 때 진행 중인 MCP 호출에 취소를 보내고, 프록시는 이를 받아 보내지 않은 호출을 실행하지 않는다. MCP 호출에는 세션 정보가 없지만 플러그인으로 붙일 수 있다([호환성 기록](./opencode-v1-compatibility.md)). 유료 모델 사용은 사용자 승인(GPT-6 Luna, 총 2달러 이내) 아래 약 0.01달러.

## v0.4.4 Windows preview — 게시 완료 (2026-11-19)

[v0.4.4](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.4.4)(prerelease)를 **2026-11-19 00:13:30 UTC / 09:13:30 KST**에 게시했다. 주석 태그는 [PR #46](https://github.com/jihoon22-lee/agent-browser/pull/46)의 main 병합 커밋 **`4145ecaa38cc2875536b8a072ef95970b287f065`**를 가리킨다.

- **배포 ZIP:** **3,956,997 bytes / 37 files**, SHA256 **`435cb8b4a54a05cc2150daaa704bacaaa7b95a275866cc4e8185094a14c7f4a7`**. `SHA256SUMS` 별도 게시. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/44424022500)의 Windows 작업이 만든 아티팩트다.
- **소스·CI:** [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/44420587439)와 배포 커밋 main CI의 Linux·Windows 작업이 모두 성공했다. PR CI의 Windows 로그에서 새 검사 세 개(마법사, `setup.ps1`, 설치 엔진)가 권한 변경 금지 폴더에서 실행돼 통과한 것을 확인했다(`SetupFlowTests` 33/0, `install.tests.ps1` 21개, `NativeEngineTests` 75개).
- **게시본 검증:** ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치, `sha256sum -c`, 패키지·확장 버전 0.4.4를 확인했다.
- **하지 않은 것:** 게시 ZIP의 `AgentBrowser-Setup.exe`를 화면에서 조작하는 `GuiSmokeTests`. 설치 화면은 바뀌지 않았다.
- **정리:** 병합된 작업 브랜치를 로컬·원격에서 삭제했고 개발 패키지와 시험 폴더를 지웠다. 최종 파일은 `release/v0.4.4-main/`에 있다.

사용자 보고: 사내 보안 폴더에 설치 마법사로 설치되지 않는다. `fix/install-restricted-folder`에서 수정했다.

- **사용자 문제와의 일치 여부는 미확인:** 권한 좁히기 호출은 v0.1.0부터 있었으므로, 재현한 조건의 폴더에는 예전 버전도 설치되지 않았을 것이다. "예전 버전에서는 됐다"는 보고와 맞지 않는다. v0.4.4로도 실패하면 마법사의 오류 원문, 설치됐던 버전, 폴더 종류를 받아 다시 조사한다.

- **원인(실제 Windows에서 재현):** 파일 생성·수정·삭제는 되지만 권한 변경은 거부하는 폴더(사용자·OWNER RIGHTS에 Modify만 준 폴더)에서, 마법사는 설치 중 임시 폴더(`.transaction-*`)와 `data` 폴더의 권한을 좁히다가 `권한이 없는 작업을 수행하려고 했습니다`로 멈췄다. `setup.ps1`은 `data` 폴더에서 같은 오류로, 그다음 `File.Replace`(권한 복사에 WRITE_DAC 필요)에서 `경로에 대한 액세스가 거부되었습니다`로 멈췄다. 기존 `ManagedPathTests`는 테스트 계정이 권한을 바꿀 수 있는 폴더만 다뤄서 잡지 못했다.
- **수정:** 권한 좁히기를 시도하되 Windows가 거부하면 그 위치의 권한을 그대로 두고 진행한다(GUI `PrivateDirectory`, 스크립트 `Set-PrivateDirectoryAccess`). 스크립트의 파일 교체는 권한 복사 실패를 무시한다. 이런 폴더에서는 페어링 등 데이터 폴더를 누가 읽을 수 있는지가 그 폴더의 정책에 따른다.
- **실행한 검증(로컬 실제 Windows):** 세 검사 모두 수정 전 실패를 먼저 확인했다. `ManagedPathTests` **3개 통과**(권한 변경 금지 폴더의 설치·시작·재설치·제거·기존 파일 교체 포함), `SetupFlowTests` **32 통과/0 실패**(같은 폴더에 마법사로 설치하는 새 케이스 포함), `install.tests.ps1` **21개 통과**(같은 폴더의 `setup.ps1` 설치·재설치·제거 포함), `NativeEngineTests` REVIEW **66/0**·전체 **75**. 패키지는 이 checkout으로 만든 개발 ZIP과 게시된 v0.4.3 ZIP을 썼다.
- **확인하지 못한 것:** 사용자의 실제 사내 폴더. 그 폴더가 다른 이유(네트워크 드라이브, 연결 폴더, 보안 프로그램의 파일 차단)로 막는 경우는 이 수정 범위가 아니다. 설치 화면은 바뀌지 않아 화면 검증은 하지 않았다.

## v0.4.3 Windows preview — 게시 완료 (2026-11-16)

[v0.4.3](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.4.3)(prerelease)를 **2026-11-15 18:09:34 UTC / 2026-11-16 03:09:34 KST**에 게시했다. 주석 태그는 [PR #45](https://github.com/jihoon22-lee/agent-browser/pull/45)의 main 병합 커밋 **`4916d740722a7526bb79f8400d8926f4e891c076`**를 가리킨다.

- **배포 ZIP:** **3,956,510 bytes / 37 files**, SHA256 **`e3310a43dae6d5e734f7c3db44c9713a4129773a6361999449698b1bbf660ce5`**. `SHA256SUMS` 별도 게시. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/43742799795)의 Windows 작업이 만든 `windows-x64-package-4916d74…` 아티팩트다.
- **소스·CI:** [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/43739019763)와 배포 커밋 main CI의 Linux·Windows 작업이 모두 성공했다. PR CI 수치: Linux E2E **257 통과/5 제외**, Windows 설치 Chrome E2E **257 통과/5 제외**(D21·D22 포함), PowerShell 설치 회귀 **20개**, `NativeEngineTests` REVIEW **66/0**·전체 **75**, `SetupFlowTests` **32/0**. PR CI의 첫 Linux 실행은 알려진 간헐 실패 B10(`first-frame-visible`, 이번 변경 전 단계)으로 실패했고 실패 작업만 다시 실행해 통과했다. 같은 빌드의 로컬 40회 반복은 모두 통과했으며 기록은 `docs/plans/browser-quality-followup.md`에 더했다.
- **게시 ZIP의 로컬 실제 Windows 검증:** 게시 전 같은 ZIP의 `AgentBrowser-Setup.exe`를 `GuiSmokeTests --uia --profiles`로 조작해 **6개 PASS**, 게시된 v0.4.2에서 올리는 교차 버전 GUI 업데이트 **4개 PASS**(설치 ID·페어링·사용자 설정 보존, MCP 등록 1개, 제거까지).
- **게시본 검증:** ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치, `sha256sum -c`, GitHub 자산 크기·digest, ZIP 내부 **36개 manifest 해시와 전체 37개 파일**, 패키지·확장·Bridge 버전 0.4.3, 릴리스 본문의 세 섹션을 확인했다.
- **Dependabot:** main 병합 뒤 열린 알림 **0건**(이전 10건은 잠금 파일의 `undici` 8.12.4·`@vitest/mocker` 4.1.12로 해소).
- **정리:** 병합된 작업 브랜치를 로컬·원격에서 삭제했다. 최종 파일은 `release/v0.4.3-main/`에 보관했다. 개발 패키지, 세 계획의 진행 원장, 임시 스크립트·로그·검증 사본, `%LOCALAPPDATA%\AgentBrowser-dev`의 이번 시험 폴더(`native-tests`·`ps-tests`·`runtime-probe`·`windows-setup-ui`·`installer-tests`·`libtest`·`probe`와 캡처 파일)를 지웠다. 남은 Bridge 프로세스는 사용자의 기존 설치(0.1.6) 하나뿐이다.

## v0.4.3 후속 작업 — 구현·로컬 검증 (2026-11-15~16)

사용자 요청("계획 1→2→3 순차 진행 후 태그·릴리스·정리")과 후속 지시("작업 중 발견한 이슈는 분석해서 고친다")에 따라 `feat/m4-followups`에서 진행했다. 세 계획(`installer-overlap-and-bridge-adoption`, `browser-action-accuracy`, `bridge-runtime-lifecycle`)의 과제를 모두 마쳤고, 진행 중 발견한 아래 문제도 같은 브랜치에서 고쳤다.

- **진행 중 발견해 고친 것:**
  - **신뢰 입력 팝업:** 신뢰 입력을 켜면 클릭 뒤 스크립트가 연 창이 열리지만 작업에 들어오지 않았다. 디버거 입력도 `isTrusted`라서 에이전트 자신의 클릭이 사용자 입력으로 세어졌다(`user-input.ts`). 이제 에이전트가 보내는 입력이 만드는 이벤트만 종류별로 빼고 센다. E2E T30이 수정 전 실패·수정 후 통과했고, T31은 같은 순간 사람의 클릭이 여전히 `user-intervention`인지 검사한다.
  - **`\\?\` 경로 프로세스:** 이 PC에서만 실패하던 `update-prunes-obsolete-owned-files`의 원인은 경로가 `\\?\C:\WINDOWS\system32\conhost.exe`로 보고되는 콘솔 호스트였다. .NET Framework의 기존 경로 처리(csc 빌드, 대상 프레임워크 특성 없음)는 이 경로에서 예외를 던지고, `ReferencedAppDirectories`가 "확인 불가"로 끝나 업데이트가 쓰이지 않는 이전 실행 파일을 지우지 못했다. PowerShell은 접두사를 그대로 둬 일반 경로와 비교되지 않았다. C#·PowerShell 모두 일반 경로로 읽고, PID 재사용 검사는 읽을 수 없는 경로를 다른 프로세스로 본다. 접두사 경로로 띄운 프로세스로 두 쪽 모두 수정 전 실패·수정 후 통과를 확인했다.
  - **`serve.log` 제한:** 계획 4번 과제의 첫 구현은 Windows에서 동작하지 않았다(추가 모드 핸들은 파일을 비울 권한이 없음, os error 5). Windows lib 테스트 exe로 확인하고 두 번째 핸들로 비우게 고쳤다.
  - **시작 실패 원인:** 서버가 종료된 뒤의 "응답 없음"이 서버가 앞서 돌려준 원인을 덮어썼다. 응답 없음은 더 구체적인 원인을 덮지 않는다.
  - **설치 마법사:** OpenCode·Chrome 연결 단계의 결과 칸이 비어 있거나 한 줄일 때도 세로 스크롤 막대를 보였다. 모든 상태 칸이 글자 높이를 재서 넘칠 때만 막대를 보인다.
  - **테스트 도구:** `windows-runtime.mjs`가 매 실행마다 `%TEMP%\ab-runtime-*` 홈을 남겼고(통과 시 삭제), `concurrent-callers`는 WSL에서만 통과하는 검사를 모든 종류에 적용했다. PowerShell 표식 없는 Bridge 케이스는 실패 시 serve를 남겼다(이전 실패 실행이 남긴 테스트 Bridge 1개를 확인하고 종료). `GuiSmokeTests --resume --upgrade`는 사용자 수정 단계를 건너뛰어 직접 손댄 설정 파일 없이는 실패했고, 창이 최소화되면 원인 대신 "Control missing"으로 실패했다. 모두 고쳤다.
- **자체 코드 리뷰에서 나온 것(모두 고침, 실패하는 테스트를 먼저 씀):**
  - **WSL 목록 인코딩:** `WSL_UTF8=1`이면 `wsl.exe --list`가 UTF-8로 출력해 등록 해제 판정이 늘 "확인 불가"였다. UTF-16LE와 UTF-8을 모두 읽는다. 실제 Windows에서 `WSL_UTF8=1`로 `wsl-unregistered`·`healthy-fixture` 통과.
  - **`Last check`:** 앞 단계가 나중에 통과했는데도 그 단계의 옛 실패가 원인으로 붙었다. 마지막 실패가 속한 단계가 통과하면 지운다.
  - **클릭 대상:** 클릭 지점이 ref 안에 중첩된 다른 컨트롤(카드 안 즐겨찾기 버튼)이면 그 컨트롤을 눌렀다. ref 자신에 닿는 지점을 고르고 중첩 컨트롤로는 넘기지 않는다. 체크 상자·라벨 토글은 `noEffect`로 잘못 표시되지 않는다.
  - **신뢰 입력의 클릭 예산:** Enter·Space 활성화와 라벨 클릭이 Chrome에서 만드는 신뢰 click을 사용자 입력으로 셌다. 키·라벨이 만드는 click까지 에이전트 입력으로 뺀다.
  - **레코드 카드:** 라벨 하나와 입력란 하나가 든 카드를 필드 래퍼로 보아 ref가 레코드에 묶이지 않았다. 입력란 앞에 다른 글이 있으면 레코드로 본다.
  - **세로 스크롤:** 루트가 보이는 넘침(`visible`)인 페이지에서 `body`를 문서로 골랐고, 세로로 몇 픽셀만 넘치는 가로 캐러셀을 세로 스크롤 대상으로 골랐다.
  - **대화상자 안내가 늦음:** 확장은 요청의 대기 + 10초 뒤에 대화상자 가능성을 알렸지만 Bridge는 `browser_wait`을 `timeoutMs`+3초, 후속 snapshot을 8초만 기다려 맨 시간 초과가 먼저 도착했다. 명령 전의 주입·입력 상태 확인은 기한이 없어 이미 대화상자가 열린 페이지의 클릭이 "실행 여부 불명"으로 끝났다. Bridge가 기다릴 시간을 `replyWithinMs`로 보내고 확장이 그 전에 답한다. 확인 단계에서 막히면 아무것도 보내지 않았으므로 `TIMEOUT`/`safe`, 다른 쓰기 뒤에서 시간을 다 쓴 쓰기는 보내지 않는다. E2E D21·D22가 수정 전 빌드에서 실패(`The browser did not answer in time.`)하고 수정 후 통과했다.
  - **시작 제한 시간 불일치:** 복구·제거는 `runtime start`에 150초를 주지만 마법사의 [저장하고 연결 확인]은 90초, 확장의 `runtime.ensure`는 120초였다. 모두 150초(`BridgeControl.RuntimeStartMs`).
  - **이전 버전 Bridge:** 표식이 있고 다른 버전·포트로 떠 있는 이 설치의 Bridge를 C# `Start`가 그대로 둬 이후 시작이 매번 `Bridge PID does not belong to this startup.`으로 실패했다(PowerShell은 이미 교체). 먼저 멈추고 시작한다. 새 케이스가 수정 전 실패·수정 후 통과했다.
  - **토큰 검사 테스트 공백:** 이 설치의 실행 파일이 다른 데이터 폴더로 떠 있는 경우는 토큰 검사만이 막는데 테스트가 없었다. C#·PowerShell 케이스를 추가했다(제품 코드 변경 없음).
  - **clippy:** 이 브랜치가 더한 경고 1건(`is_multiple_of`)을 고쳐 main과 같은 수(lib 15)다.
- **로컬 검증(이 checkout으로 만든 0.4.3 개발 패키지, 실제 Windows 프로세스):**
  - 최종(리뷰 수정 뒤) Linux: Bridge `cargo test` **278 통과/0 실패**(1 제외), 확장 단위 **880 통과**·`tsc` 통과, 전체 Linux E2E **257 통과/5 제외**.
  - 최종(리뷰 수정 뒤) Windows: `NativeEngineTests` REVIEW **66/0**·전체 **75 PASS**(이전 버전 Bridge 교체·100초 연결 확인 시작 케이스는 수정 전 실패 재현), `install.tests.ps1` **20개 통과**, `SetupFlowTests` **31/0**, `GuiSmokeTests --uia --profiles` **6개 PASS**, 게시된 v0.4.2 → 0.4.3 GUI 업데이트 **4개 PASS**, `WSL_UTF8=1`의 `wsl-unregistered`·`healthy-fixture` 통과. 이번 수정은 화면 배치를 바꾸지 않아 화면 확인은 아래 기록 그대로다.
  - 버전 혼합: 0.4.2 확장을 0.4.3 Bridge에 붙여 E2E를 돌리면 확장이 첫 연결에서 스스로 다시 읽어(`reloadIfOutdated`, 설치가 바꾼 파일을 읽는 설계) 하네스가 연결 대기에서 멈췄다. 그래서 섞인 상태의 명령 실행은 확인하지 못했다. 0.4.2 코드에는 매개변수 전체를 순회하는 곳이 없어(코드 검색) 새 `replyWithinMs`는 읽히지 않는다.
  - 리뷰 수정 전 Linux: Bridge 275, 확장 870, E2E 251/5.
  - 리뷰 수정 전 Windows lib 테스트 exe **138 통과/7 제외**. `windows-runtime.mjs`(Windows Node, 합성 fixture, 실제 Ubuntu) cmd·wsl 16개 시나리오 통과(새 `wsl-unregistered`는 0.4.2 Bridge로 실패 재현 후 통과, `health-failure`·`mcp-failure`는 `Last check:` 문구까지 단언). 실행 뒤 `%TEMP%\ab-runtime-*`와 남은 fixture 프로세스 0.
  - 리뷰 수정 전 설치: `NativeEngineTests` 전체 통과(REVIEW **63/0**, 새 70초 시작 케이스는 60초 제한에서 실패 재현), `install.tests.ps1` **19개 통과**, `SetupFlowTests` **31/0**, `SetupDisplayTests` 10·12.5·15·20pt 통과, `ManagedPathTests` **2개 통과**.
  - 리뷰 수정 전 실제 exe: `GuiSmokeTests --uia --profiles` **6개 PASS**. `p0-welcome`·`runtime-step`·`managed-profile-saved`·고급 설정에서 입력란 글자가 처음부터 보이고 결과 칸에 빈 스크롤 막대가 없음을 직접 봤다. **게시된 v0.4.2 → 0.4.3 교차 버전 GUI 업데이트 PASS**(설치 ID·페어링·사용자 모델 수정 보존, MCP 등록 1개, 제거까지).
  - 첫 GUI 스모크 1회는 실행 중 마법사 창이 최소화되어 실패했다(공유 데스크톱, 제품 코드는 창을 최소화하지 않음). 재실행에서 통과했다.
- **실행하지 않은 것:** 실제 모델 호출, 실제 Chrome에서 확장 감지→자동 진행→코드 입력의 끝까지 수동 연결.

## v0.4.2 Windows preview — 게시 완료 (2026-11-15)

[v0.4.2](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.4.2)(prerelease)를 **2026-11-15 13:12:28 UTC / 22:12:28 KST**에 게시했다. 주석 태그는 [PR #44](https://github.com/jihoon22-lee/agent-browser/pull/44)의 main 병합 커밋 **`bc94ccae7708da45e5c0e328b41b4106a2f45db5`**를 가리킨다.

- **배포 ZIP:** **3,942,517 bytes / 37 files**, SHA256 **`7ebbfb25f32f10f6a68a2411c40d5818086a7cfc6b553c17b3048ef02160474b`**. `SHA256SUMS` 별도 게시. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/43716317897)의 Windows 작업이 만든 `windows-x64-package-bc94cca…` 아티팩트다.
- **소스·CI:** [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/43714765181)와 배포 커밋 main CI의 Linux·Windows 작업이 모두 성공했다. PR CI 수치: Linux E2E **243 통과/5 제외**, Windows Chrome **157.0.8103.79** E2E **243 통과/5 제외**, 마법사 `SetupFlowTests` **31 통과/0 실패**(추가 드라이브 케이스 포함), `SetupDisplayTests` 4개 글꼴 크기, 관리 경로 검사 통과.
- **게시 ZIP의 로컬 실제 Windows 검증:** 게시 전 같은 ZIP의 `AgentBrowser-Setup.exe`를 `GuiSmokeTests --uia --profiles`로 조작해 **6개 PASS**(미리보기·취소, 설치와 WSL 설정 등록, WSL 실행 환경 저장, 연결 설정 → 페어링 → OpenCode → 완료, 같은 버전 재적용, 제거)를 확인했다. v0.4.1 → v0.4.2 교차 버전 GUI 업데이트는 실행하지 않았다. 데스크톱이 잠겨 있어 화면 복사는 증거로 쓰지 않았다.
- **게시본 검증:** ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치, `sha256sum -c`, GitHub 자산 크기·digest, ZIP 내부 **36개 manifest 해시와 전체 37개 파일**, 확장 버전 0.4.2, 릴리스 본문의 세 섹션을 확인했다.
- **정리:** 병합된 작업 브랜치를 로컬·원격에서 삭제했다. 최종 파일은 `release/v0.4.2-main/`에 보관했다. 개발 패키지·다운로드·임시 파일, `%LOCALAPPDATA%\AgentBrowser-dev`의 이번 시험 폴더(`gui-smoke`·`runtime-probe`·`bridge-probe`·`wizard-scratch`), 오늘 런타임 실행이 남긴 `%TEMP%\ab-runtime-*` 홈 13개를 지웠다. 설치 테스트 스크립트의 작업 폴더 `AgentBrowser-dev\installer-tests`는 남아 있다(다음 실행 때 새로 만든다).

## v0.4.2의 알려진 문제와 후속 계획 (2026-11-15)

사용자 보고("업데이트·설치·제거를 고르는 부분 등에서 글자가 가려진다")를 실제 v0.4.2 `AgentBrowser-Setup.exe`로 확인했다. 96 DPI 화면에서 `PrintWindow`로 창을 캡처했다.

- **설치 마법사의 입력란 왼쪽이 가려진다.** 시작 화면의 `수행할 작업`은 `설치`가 `치`로, `업데이트`가 `데이트`로 보인다. OpenCode 단계는 `Windows`가 `ndows`로, 실행 파일·작업 폴더 경로의 앞 두세 글자가 보이지 않는다. 값은 정상이고 표시만 가려진다. 원인은 `LabelAt`의 기본 폭 170과 x=154·150에서 시작하는 입력란의 겹침(16px·20px)이다. 2026-10-13(시작 화면)과 2026-10-16(OpenCode 단계)부터 있었고 v0.2.2~v0.4.2에 모두 들어 있다. 고급 설정 대화상자는 겹치지 않는다.
- **GitHub Dependabot 알림 10건**(높음 4, 중간 6, 0.4.3 병합 뒤 0건)은 모두 `extension`의 테스트 도구 경로다: `jsdom` 30.1.2 → `undici` 8.11.2(8건, 수정 8.12.2), `vitest` 4.1.11 → `@vitest/mocker`(2건, 수정 4.1.12). `extension/dist`에는 들어 있지 않다.
- **후속 계획:** 세 계획 모두 0.4.3에서 완료했다(위 절). 계획 파일은 삭제했다.
- 문서 커밋 `9cd24ea`의 main CI는 Linux·Windows 모두 성공했다.

## Bridge 런타임 실제 Windows·WSL 실행과 관찰 (2026-11-15)

사용자 요청(Bridge 프로세스 관리와 브라우저 조작 검토)에 따른 검토 중 실행한 것만 기록한다. 제품 코드는 바꾸지 않았다. `windows-runtime.mjs`에 쓴 `browser-bridge.exe`는 `feat/m4-wizard-flow`에서 버전을 0.4.2로 올리기 전에 만든 MSVC release 빌드다(런타임 코드는 v0.4.2와 같다). 표식 없는 Bridge 관찰은 게시된 v0.4.1 ZIP의 Bridge와 그 브랜치의 설치 관리자 소스로 실행했다.

- **`bridge/tests/windows-runtime.mjs` (Windows Node 24.18.1, 합성 fixture, 모델 호출 없음):** `RUNTIME_KIND=cmd`의 `cmd-tree-stop`(2026-11-11에 실행하지 못했던 시나리오), `healthy-fixture` 통과. `RUNTIME_KIND=wsl`(실제 Ubuntu 배포판)의 `healthy-fixture`, `concurrent-callers`, `previous-boot`, `startup-crash`, `orphan-leader`, `wsl-start-failure`, `wsl-unknown-marker` 통과. 실행 뒤 Windows·WSL 양쪽에 남은 프로세스가 없음을 확인했다. `interop-keeper`·`interop-review`·`health-failure`·`doctor-env`는 실행하지 않았다.
- **관찰(0.4.3에서 수정): 표식 없는 Bridge.** 격리 설치에서 Bridge를 종료한 뒤 `browser-bridge.exe start`로 다시 띄우면(MCP 프록시가 Bridge를 다시 띄울 때와 같은 경로) `.installer-bridge-process.json` 표식이 없다. 이 상태에서 C# `BridgeControl.Stop`은 false를 돌려주고 Bridge를 그대로 두며, `BridgeControl.Start`와 같은 패키지 업데이트는 `Bridge PID does not belong to this startup.`으로 실패하고, 제거는 `액세스가 거부되었습니다`로 실패해 설치 기록이 남았다. PowerShell `start-bridge.cmd`의 인수 경로는 실행하지 않았다.
- **관찰:** 없는 배포판 이름으로 `wsl.exe -d <이름> --exec /bin/true`를 실행하면 종료 코드 255(`WSL_E_DISTRO_NOT_FOUND`)다. 2026-11-11에 전제를 확인하지 못해 보류한 "등록 해제된 WSL 배포판의 복구 경로"의 전제다(0.4.3에서 해결). `%LOCALAPPDATA%\AgentBrowser-Setup\<해시>` 유지보수 exe 캐시는 지우는 코드가 없었다(0.4.3에서 정리 추가).
- **브라우저 조작 검토:** Linux headless Chromium 156.0.8078.4와 단위 테스트의 임시 프로브로 확인했고 프로브는 삭제했다. 신뢰 입력을 끈 기본 설정만 실행했으며 Windows·실제 모델은 실행하지 않았다. 결과는 대화로 보고했고 수정 과제는 정하지 않았다.

## 설치 마법사 흐름 단축·단계 표시·오류 강조 — 구현·로컬 Windows 검증 (2026-11-15)

사용자 요청("설치 위자드를 조금 더 개선", 이어서 흐름 단축과 진행 표시·오류 강조를 바로 진행)에 따라 `feat/m4-wizard-flow` 브랜치에서 진행했다. 변경은 `installer/SetupForm.cs`와 설치 테스트, 안내 문서에 한정된다. 설치 엔진·페어링 인증·소유권 검사는 바꾸지 않았다.

- **흐름 단축:** 설치·업데이트 뒤와 **기존 설치의 연결 설정**은 Bridge 상태를 읽어 남은 단계부터 연다. 이미 페어링한 설치는 Chrome 단계를, 기본 실행 환경까지 저장한 설치는 OpenCode 단계도 건너뛰고 **설정 완료** 점검 화면을 연다(이전에는 업데이트마다 네 화면을 다시 지나갔다). 확장을 감지하면 **Chrome 연결** 단계로 스스로 넘어가고, 그 단계가 열리면 6자리 코드를 바로 발급한다(버튼은 **코드 다시 받기**). **뒤로**로 돌아온 화면에서는 자동으로 넘기거나 코드를 새로 발급하지 않는다.
- **단계 표시·오류:** 머리글에 `설치 › 확장 추가 › Chrome 연결 › OpenCode › 완료` 단계 표시(제거는 `제거 › 완료`)를 넣었다. 오류는 ⚠와 붉은 바탕으로 일반 안내와 구분한다. 완료 화면은 실패한 점검에 **Chrome 연결 단계로**·**OpenCode 설정으로**·**다시 확인** 버튼을 보이고, 실패가 있으면 큰 ✓ 대신 !를 보인다. 페어링은 됐지만 Chrome이 연결되지 않은 경우는 실패(✗)가 아닌 안내(•)로 표시하고 1분 동안 2초 간격으로 다시 확인한다.
- **함께 고친 것:** (1) 기본 크기 창에서도 모든 페이지에 세로·가로 스크롤 막대가 항상 보이던 문제(스크롤 최소 크기가 720×412로 고정). 이제 표시 중인 페이지 크기에 맞추고 기본 창 높이를 640으로 늘렸다. (2) 늦게 도착한 진행 문구("파일 적용 n / N")가 설치 결과·오류 문구를 덮어쓸 수 있던 기존 경합. 진행 보고와 설치 후속 처리가 서로 다른 대기열로 창에 도착한다. 설치가 반환되면 진행 보고를 더 반영하지 않는다. (3) 확장 감지 타이머가 창이 닫힌 뒤에도 돌던 문제(창 Dispose에서 정리). (4) 확장 설정 화면과 Bridge 오류 문구에 남은 옛 버튼 이름 **[Chrome에 연결]**.
- **실행한 검증(로컬 실제 Windows, 이 checkout으로 만든 개발 패키지):** `SetupFlowTests` **30 통과/0 실패**(새 케이스 6개 포함). `SetupDisplayTests`는 맑은 고딕 10/12.5/15/20pt에서 8개 페이지·고급 설정·작은 창·단계 표시·완료 화면의 버튼과 오류 표시를 검사해 통과했고, 10pt 기본 창에서 스크롤 막대가 없음도 검사한다. `ManagedPathTests` **2개 통과**(관리 경로 설치·시작·재설치·제거, ACL·데이터 보존). `GuiSmokeTests --uia --profiles`로 실제 `AgentBrowser-Setup.exe`를 조작해 미리보기·취소, 설치와 WSL 설정 등록, WSL 실행 환경 저장, 연결 설정 → 페어링 → OpenCode → 완료, 같은 버전 재적용, 제거의 **6개 PASS**를 확인했다. 확장 설정 단위 **3파일/14개**, Rust `pairing_window` **3개** 통과.
- **화면 확인:** `SetupDisplayTests`가 실제 Windows에서 그린 PNG 중 10pt 전 페이지(0·1·4·5·6·7)와 고급 설정, 12.5pt OpenCode, 15·20pt 완료 화면(버튼·오류 표시), 20pt 확장 추가를 직접 보았다. 글꼴 배율 검사이며 모니터 DPI 설정을 전환한 검사는 아니다. **정정(2026-11-15):** 이 확인은 틀렸다. `DrawToBitmap`은 자식 컨트롤을 실제 z-order대로 그리지 않아, 줄 라벨이 같은 줄 입력란의 왼쪽을 덮는 문제가 그림에 나오지 않았다. v0.4.2에도 이 문제가 있다(아래 "알려진 문제"). `GuiSmokeTests`의 화면 복사는 데스크톱이 잠겨 잠금 화면만 담겼으므로 증거에서 제외했다.
- **테스트 하네스에서 찾은 것:** `Application.DoEvents()`가 끝나면 WinForms가 동기화 컨텍스트를 되돌려, 그 뒤의 `PerformClick`으로 시작한 비동기 작업이 풀 스레드에서 화면을 건드렸다. 한 번은 예외 대화상자가 떠서 실행이 멈췄다. 클릭을 컨텍스트를 설정하는 `Click` 도우미로 바꾸고, UI 스레드 예외가 대화상자 대신 해당 케이스 실패가 되게 했다. 위 (2)의 경합은 13회 실행 중 2회 실패로 드러났고, 순서를 강제한 회귀 검사로 수정 전 실패·수정 후 통과(전체 실행 3회 연속)를 확인했다.
- **실행하지 않은 것:** 확장 감지 → 자동 진행 → 코드 입력 → 연결은 실제 Chrome으로 끝까지 실행하지 않았다(감지·페어링 상태는 테스트에서 주입, 코드 발급과 Bridge 조회는 실제 Bridge). `NativeEngineTests`·PowerShell 설치 회귀·Windows Chrome E2E는 로컬에서 다시 돌리지 않았고 CI 결과를 따른다. 실제 모델 호출은 없다.

## v0.4.1 Windows preview — 게시 완료 (2026-11-11)

[v0.4.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.4.1)(prerelease)을 **2026-11-11 04:57:40 UTC / 13:57:40 KST**에 게시했다. 주석 태그는 [PR #43](https://github.com/jihoon22-lee/agent-browser/pull/43)의 main 병합 커밋 **`4e157ef46c3f3fb9cc5e139095c2c0b9cf018cae`**를 가리킨다.

- **배포 ZIP:** **3,937,615 bytes / 37 files**, SHA256 **`edfcd2c8b383a5014f0dbdb4e72654e5fa84fc720cd7eeb20ecdffc8a12d8d62`**. `SHA256SUMS` 별도 게시. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/42960412791)의 Windows 작업이 만든 `windows-x64-package-4e157ef…` 아티팩트다. WSL interop 오류로 로컬 Windows 재빌드·설치 검증은 하지 않았다.
- **소스·CI:** PR 최종 커밋 CI와 배포 커밋 main CI의 Linux·Windows 작업이 모두 성공했다.
- **게시본 검증:** ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치, `sha256sum -c`, GitHub 자산 크기·digest, ZIP 내부 **36개 manifest 해시와 전체 37개 파일**, 확장 버전 0.4.1을 확인했다. 릴리스 본문의 세 섹션도 다시 읽어 확인했다.
- **정리:** 완료된 계획 문서, 작업 worktree와 로컬·원격 작업 브랜치를 삭제했다. 최종 파일은 `release/v0.4.1-main/`에 보관하고 다운로드·임시 파일을 지웠다.

## 2026-11-11 전체 코드 리뷰 수정 — v0.4.1 (2026-11-11)

사용자 요청("전체 코드리뷰", 이어서 "모두 다 작업… 릴리스까지")에 따라 `fix/review-2026-11-11` 브랜치에서 진행했다. 리뷰는 코드 추적 기준이었고(높음 2·중간 15·낮음 약 30건과 개선 사항), 수정은 영역별 5개 묶음으로 나눠 항목마다 회귀 테스트와 함께 커밋했다. [PR #43](https://github.com/jihoon22-lee/agent-browser/pull/43).

- **고친 것:** 변경 내용은 `CHANGELOG.md` 0.4.1, 결과 계약 변화는 `docs/protocol.md`의 "2026-11-11 리뷰 보완"에 있다. Bridge 응답 필드 추가: `browser.use`의 `persisted`/`persistError`, 탭 목록의 `omittedTabs`/`note`, 새 탭의 `loadIncomplete`, 대화상자의 `detached`.
- **실행한 검증(Linux):** `tsc --noEmit`, 확장 단위 **71파일/852개**, `cargo test -p agent-browser-bridge` 전체 통과(lib 161개), clippy는 기존 스타일 경고 17건만, Playwright E2E **243 통과/5 제외**, Node 합성 **38개**, 문서·도우미 **3개**.
- **실행한 검증(CI):** [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/42956154971)의 Linux·Windows 작업이 모두 성공했다. Windows 작업은 MSVC 빌드, Rust 테스트(이번에 `pairing_window`·`request_binding`·`snapshot_paging` 추가), 설치된 Chrome E2E, PowerShell 5.1 설치·업데이트·제거 회귀, C# 설치 엔진·마법사 회귀(이번에 `NativeCoreTests` 추가)를 포함한다. 첫 실행은 새 테스트 하나가 Windows 경로 구분자를 가정해 실패했고 테스트를 고쳐 다시 통과했다.
- **로컬 Windows 미실행:** WSL interop 오류(`UtilAcceptVsock accept4 failed 110`)로 로컬 Windows 프로세스 검증을 하지 못했다. PowerShell·C# 변경과 Windows 전용 Rust 경로는 CI의 hosted runner 실행이 유일한 Windows 증거다. `windows-runtime.mjs`의 새 `cmd-tree-stop` 시나리오와 기존 cmd·wsl 시나리오, WSL 전용 ignored 테스트는 실행하지 않았다.
- **화면 미확인:** 설치 마법사의 고급 설정 대화상자 크기 계산과 확장 감지 타이머 변경은 화면으로 확인하지 않았다(`SetupDisplayTests`·`SetupFlowTests`만 통과).
- **전제를 확인하지 못해 적용하지 않은 것:** WSL mirrored 네트워킹의 준비 판정(하드코딩 경로만 `%ProgramFiles%` 기준으로 변경), 등록 해제된 WSL 배포판의 복구 경로(0.4.3에서 해결), 설정 파일 교체 시 ACL 명시 복사, 재분석 지점을 통한 OpenCode shim 탐색, snapshot의 프레임별 페이징 커서(계약 결정 필요).
- **전제가 달랐던 것:** 접힌 `<details>` 내부는 Chromium 156에서 이미 제외되고 있었다(`checkVisibility()` 보강만 추가). WSL 프로브 15초·콜드 부팅, 신뢰 입력 왕복 시간은 측정하지 않고 적용했다.
- **부분 적용:** 오류 분류의 코드 기준 전환은 `BROWSER_DISCONNECTED`·`TIMEOUT`·`AUTH_*`·`NOT_PAIRED`만 해당한다. 런타임 실패는 Bridge가 일반 코드로 보내므로 메시지 규칙이 남아 있다. 실행 중 폴링의 `limit=1` 조회는 실제 서버에서 확인하지 않았고, 응답이 여러 건이면 전체 스냅샷으로 쓰며 5회마다 전체를 받는다.

## v0.4.0 Windows preview — 게시 완료 (2026-11-01)

[v0.4.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.4.0)(prerelease)을 **2026-11-01 14:50:15 UTC / 2026-11-01 23:50:15 KST**에 게시했다. 주석 태그는 [PR #41](https://github.com/jihoon22-lee/agent-browser/pull/41)의 main 병합 커밋 **`52bd2ef1adf3c8a3b56d1fe62a80bee81902027b`**를 가리킨다. 사용자 지시("푸시 pr 릴리스 배포까지 알아서")에 따라 push·PR·병합·게시를 이어서 진행했다.

- **배포 ZIP:** **3,878,180 bytes / 37 files**, SHA256 **`184ffca6e3e6a6bb71016e31a390f0f7089e9993afcdfe2391c7a19a476c3921`**. `SHA256SUMS` 별도 게시. ZIP은 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/41316911690)의 Windows 작업이 MSVC release Bridge·확장·고지문으로 만든 `windows-x64-package-52bd2ef…` 아티팩트다. WSL interop 오류로 로컬 Windows 재빌드·설치 검증은 하지 않았다.
- **소스·CI:** [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/41315462211)와 배포 커밋 main CI의 Linux·Windows 작업이 모두 성공했다. PR head `774f0f0`와 병합 커밋의 트리(`d32d874e`)가 같다.
- **CI 수치(PR·main 동일):** Linux E2E **235 통과/5 제외**, Windows Chrome **156.0.8078.48** E2E **235 통과/5 제외**(W15–W18의 첫 Windows 실행 포함). 확장 단위 **68파일/775개**, Linux Rust **227개**(1개 ignored), Node 합성 **38개**, 문서·도우미 **3개**, 별도 다운로드 각 **2개**, Windows 북마크 **2개**, 합성 품질 gate, Windows 설치·패키지·GUI 회귀가 통과했다.
- **게시본 검증:** ZIP과 `SHA256SUMS`를 다시 내려받아 CI 아티팩트와 바이트 일치, `sha256sum -c`, GitHub 자산 크기·digest, ZIP 내부 **36개 manifest 해시와 전체 37개 파일 목록**, 확장 버전 0.4.0을 확인했다. 릴리스 본문의 세 섹션·링크·해시도 다시 읽어 확인했다.
- **정리:** 병합된 작업 브랜치를 로컬·원격에서 삭제했다. 최종 파일은 `release/v0.4.0-main/`에 보관하고 다운로드·임시 파일을 지웠다.

## M4 사용성 개선 — 구현·Linux 검증 (2026-11-01)

사용자 요청("더 나은 기능과 쉬운 사용을 위한 방향으로 권장 방안을 찾아 작업 진행해")에 따라 `feat/m4-usability` 브랜치에서 진행했다. 사용자 요청으로 보안 정책 항목은 넣지 않았고 페어링 등 기존 보호는 바꾸지 않았다. 이후 PR #41로 병합해 v0.4.0으로 게시했다(위 게시 기록).

- **입력창·상단 행:** 2026-10-27 합의한 `[모델 ▾] [추론 옵션 ▾] [에이전트 ▾]` 한 줄 배치를 실제로 구현했다. 라벨 행을 없애고 접근 이름은 유지했다. 모델 검색·즐겨찾기는 ☆로 접고 이미지·시각 조작 표시는 한 줄로 남겼다. 입력란은 2줄에서 내용에 따라 늘어나고 첨부 버튼과 보내기가 한 행이다. 환경 요약과 실행 설정 행을 합쳤고, 머리글 중단 버튼은 브라우저 작업이 있을 때만 보인다.
- **시작 화면·오류:** 빈 대화가 페어링 필요·Bridge 끊김·실행 환경 없음/미선택·준비 중·준비 실패·준비됨을 구분해 다음 행동 버튼을 보인다. 패널은 첫 Bridge 상태를 받기 전 "연결 중"으로 시작한다(이전에는 "연결 끊김"이 잠깐 보였다). 알려진 Bridge·실행 환경·네트워크 오류는 한국어 설명과 다음 행동으로 보이고 원문은 접어 둔다. 샘플 문구가 Rust·확장 원문에 그대로 있는지 테스트로 고정했다. 준비된 빈 대화의 예시 요청은 입력란만 채운다. 끊긴 동안 생긴 Bridge 연결 오류는 Bridge가 다시 연결되면 지운다. 이전에는 실행 환경이 이미 연결된 경우 연결된 화면에 남았다.
- **작은 개선:** 도구 카드 본문은 펼칠 때만 그린다. 도구 이름·작업 기록 결과를 한국어로 표시하고 원래 이름·오류 코드는 남긴다. 최소 글자 크기를 11px로 올렸고 띄어쓰기가 빠진 문구 4개를 고쳤다. 복사는 완료/실패를 표시하고, 되돌리기는 메시지 안에서 확인한다. @현재탭·선택영역이 16,000자에서 잘리면 알림과 첨부에 적는다. 초안 텍스트는 `chrome.storage.session`에 보존한다(첨부 제외). 새 대화 첫 메시지의 초안은 만든 세션으로 옮긴 뒤 원래 키에서 지운다. 20,000자를 넘는 초안(붙여 넣은 로그 등)은 입력 복구 기록과 같은 저장소를 채우지 않도록 메모리에만 두고, 그 전에 저장된 짧은 초안도 지운다. 브라우저 기능 설정 리스너는 자기 local 키가 바뀔 때만 다시 읽는다(이전에는 초안 저장마다 다시 읽었다).
- **설정 화면:** 연결되면 페어링 입력을 접고, 미페어링이면 코드 입력에 커서를 둔다. 빈 프로필 ID는 실행 방식으로 자동 생성한다. 연결 진단은 ✓/!/✗/i 목록으로 보이고 원본 JSON은 접는다. Chrome 연결 항목은 Bridge가 판정한 선택 상태를 그대로 쓴다. 첫 상태를 받기 전에는 "연결하는 중"으로 시작한다. 페어링된 브라우저가 Bridge에 연결할 수 없으면 새 코드 안내 대신 입력을 접고 `start-bridge.cmd` 시작 안내와 **다시 연결**을 보인다. 페어링이 없거나 거부됐을 때만 입력을 펼친다.
- **측정(Linux Chromium headless, 합성 fixture, 추론 옵션이 있는 모델):** 메시지 영역 400×640 **12→263px**, 400×700 **21→323px**, 400×760 **81→383px**, 320×700 **29→313px**. 입력창 **423→181px**, 메시지 영역 위쪽 **256→196px**. 변경 전 값은 같은 날 리뷰 probe, 변경 후 값은 W15 결과다. Windows에서는 다시 재지 않았다.
- **실행한 검사:** 과제마다 실패 테스트를 먼저 확인했다(예: W15의 400×640 메시지 영역 12px, 초안 크기 제한·저장소 리스너 필터·재연결 뒤 남는 오류·설정 화면 첫 상태). 최종 확인(코드 기준 `395728b`): 확장 단위 전체 **68파일/775개**, production build(`tsc --noEmit` 포함), E2E 타입 검사, `ci-checks` **3개**와 문서 링크, `git diff --check`, Node 합성 **38개**, Python 패키징 **3개**가 통과했다. Linux Chrome **156.0.8078.4 headless** 전체 E2E는 **235 통과/5 제외/0 실패**(새 W15–W18 포함, 7.3분)다. 직전 전체 실행에서는 새 W18만 실패했다(234 통과/1 실패/5 제외). 원인은 W12였다. W12는 `prompt_async`를 204로 가로챈 뒤 `parentID` 없는 합성 응답을 넣어서, 패널의 브라우저 요청 예약이 끝나지 않고 남았다. 같은 파일에서 W12 다음에 메시지를 보내는 테스트가 W18뿐이라 그때 드러났다. W12의 합성 응답이 OpenCode처럼 제출한 메시지를 가리키게 하고 예약 해제를 확인하도록 고쳤다. W12+W18 연속 실행으로 실패 재현과 통과를 확인했다. 중간 확인으로는 패널을 여는 4개 spec **74개**, W17·W18·R25 **3개**, panel·workbench·error-text 단위 **127개**를 돌렸다. 이전 회차에서는 여러 파일을 병렬로 돌린 단위 실행 중 기존 R8(중단 연타) 검사가 한 번 실패했다. 단독 3회, 변경 전 커밋 1회, 이후 전체 실행에서는 통과했으며 제한 시간은 바꾸지 않았다.
- **Windows 전용 패널 스크립트(코드만 확인):** `opencode-panel.windows.mjs`·`request-target.windows.mjs`·`panel-journeys.mjs`가 쓰는 화면 요소는 이번 브랜치에서 바뀌지 않았다. form 안의 `textarea[aria-label="메시지"]`, `응답 중단`의 `disabled`(hidden/disabled 조건이 main과 같음), 모델 `option[value]`, 원문 `HTTP 400`이 든 `role=alert`(해당 한국어 변환 규칙 없음), provider 오류의 `innerText`가 그렇다. 이 스크립트들은 실행하지 않았다. W15–W18은 이후 PR #41·main CI의 Windows Chrome 156.0.8078.48에서 통과했다.
- **실행하지 않은 것:** WSL interop 오류(`UtilAcceptVsock accept4 failed 110`)로 실제 Windows 실행·화면 확인은 하지 않았다. Bridge(Rust)·설치 관리자는 바꾸지 않았고 Rust 테스트는 다시 돌리지 않았다. Windows 검증은 PR #41과 main CI의 Windows 작업 결과다(위 게시 기록). 실제 모델 호출은 없다.

이번에 하지 않은 개선과 이유:

| 항목 | 이유 |
| --- | --- |
| 응답 중 전체 메시지 재조회 축소 | 1.18.29에서 `limit`/`before`의 순서·커서 의미가 검증되지 않았다(로컬은 1.19.3). 계약 테스트를 먼저 확보해야 한다. |
| 비활성 고급 도구 숨김 | tools/list 계약이 바뀌고 OpenCode의 `list_changed` 처리가 확인되지 않았다. |
| 설치 마법사 코드 자동 발급·페이지 축소 | 실제 Windows GUI 화면 확인이 필요하다. |
| OpenCode 미리 시작 | handoff §7-4(패널을 열 때 `runtime.ensure`)와 달라 사용자 결정이 필요하다. |
| `waitFor` 안내 문장 | `browser_click` 설명에 이미 있고 모델 실행 없이 효과를 잴 수 없다. |
| 설치 직후 설정 화면 자동 열기 | GUI 마법사와 `show-pairing.ps1`이 이미 설정 화면·토큰을 안내해 탭만 중복된다. |
| content script 재주입 캐시 | 브라우저 제어 경로 변경이라 별도 측정 과제다. |

## v0.3.1 Windows preview — 게시 완료 (2026-10-28)

[v0.3.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.3.1)(prerelease)을 **2026-10-28 00:02:39 UTC / 2026-10-28 09:02:39 KST**에 게시했다. 주석 태그는 [PR #40](https://github.com/jihoon22-lee/agent-browser/pull/40)의 main 병합 커밋 **`131a16d55c8cfbbbda1bd256cc58a9d899c4100b`**를 가리킨다.

- **배포 ZIP:** **3,839,531 bytes / 37 files**, SHA256 **`f30c97c3ae2d341bf64108a5e2fc88e1f91a7a5494a639e33747537b2915c21a`**. `SHA256SUMS` 별도 게시.
- **소스·CI:** [최종 PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/40602167397)와 [배포 커밋 main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/40604231905)의 Linux·Windows 작업이 모두 성공했다. PR head와 병합 커밋의 트리가 같음을 확인한 뒤 main에서 MSVC release·확장·고지문·ZIP을 다시 만들었다. 최종 ZIP은 아래 로컬 Windows 전체·설치 검증에 사용한 후보와 바이트 단위로 같으므로 동일 바이트의 설치를 반복하지 않았다.
- **최종 PR CI 수치:** Linux E2E **231 통과/5 제외**, Windows Chrome **156.0.8078.48** E2E **231 통과/5 제외**. Windows는 기존 BFCache 검사 포함, D17 raw-discard 제외다. 별도 다운로드 **2개**, Windows 북마크 **2개**, 합성 품질 gate, 설치 **15개+프로세스**, GUI review **53개**·마법사·관리 경로·배율 검사 통과. 로컬 Windows Chrome 155의 최초 D17 실패와 제외 근거는 아래 보존했다.
- **게시본 검증:** ZIP과 `SHA256SUMS`를 다시 내려받아 빌드본과 바이트 일치, GitHub 자산 digest/크기, ZIP 내부 **36개 manifest 해시와 전체 37개 파일 목록**을 확인했다. 릴리스 본문의 세 섹션·링크·해시도 다시 읽어 확인했다.
- **정리:** 병합된 작업 브랜치를 로컬·원격에서 삭제했다. 임시 Windows 설치·시험 폴더·프로세스, 브라우저 산출물·중복 후보·다운로드본·작업 임시 파일을 정리하고 검토 에이전트를 보관 처리했다. 최종 파일은 `release/v0.3.1-main/`에 보관하며 완료 계획은 완료로 표시했다. 기존 B10 조사 계획은 유지한다.

## v0.3.1 입력 해제·후속 입력 보호 — 구현·검증 기록 (2026-10-28)

- 사용자에게 패치·v0.3.1 배포·정리까지 승인받았다. 실행 계획(`docs/plans/dialog-input-release.md`)은 완료 후 삭제했으며 git 기록에 남아 있다. 최초 v0.3.0 검증의 키·마우스 4건 실패와 정상 대조군 4건은 아래 기록과 JSON에 보존한다.
- 대화상자·취소·응답 유실 때 이미 누른 키의 허용된 해제만 역순으로 보낸다. 다음 keydown·클릭·드래그는 재실행하지 않으며, 해제 응답을 잃으면 같은 up을 다시 보내지 않는다. 입력 전송 직전에도 문서·연결·작업·설정·취소·대화상자 변화를 재확인한다.
- 마우스나 Space 해제는 클릭·드롭을 추가할 수 있어 중단 후 보내지 않는다. 불확실한 원래 문서의 자동 입력·이동·닫기를 차단하고 직접 확인·저장 후 수동 새로고침을 안내한다. 누르기 전에 session storage에 기록해 워커 재시작·새 작업·설정 변경·같은 문서 이동으로 차단을 우회하지 않는다. 대화상자 응답·읽기·중단은 유지한다. BFCache 문서 ID 복원 차단은 단위 검사다.
- 키·fill·click·pointer의 incomplete/recovery 정보와 패널 안내를 보강했다. 마지막 해제까지 완료된 동작의 대화상자는 불완전으로 오인하지 않으며 기존 이동 관찰을 유지한다. 대화상자를 이미 응답한 뒤 복구 상태 조회에 실패하면 응답 성공과 상태 미확인을 구분한다.
- 선행 실패: 최초 키 해제 단위 3건, 쓰기 차단 검사, 탭 종료/늦은 정리 경합을 재현했다. 최초 Chrome 회귀는 14 통과/마우스 결과의 recovery 전달 누락 2 실패였고 수정했다. 독립 검토에서 Space 취소, 최종 문서 조회 중 취소/대화상자, detach 거부 후 영구 차단, 마지막 해제의 완료 오인 등을 추가 실패 검사로 재현·수정했다. 두 검토자가 최종 정적 재검토에서 추가 배포 차단 결함을 찾지 못했다(별도 테스트 실행은 아님).
- D14 최초 Chrome 실행은 23 통과/폐기 탭 1 실패였다. Chrome의 discard가 탭 ID를 바꾸는데 옛 ID의 작업을 재사용한 fixture 문제로 확인했다. 이를 D17의 옛 ID 거부/다른 탭 비변경 검사로 분리했고 새 탭·crash·discard 집중 3개가 통과했다. 제품의 탭 연결 정책·timeout·재시도는 바꾸지 않았다.
- Windows D17은 headless와 headed 모두 `tabs.discard` 뒤 시험 브라우저 연결이 종료됐다. 기존 v0.3.0 ZIP으로 작업 연결·제품 입력 없이 raw `tabs.discard`만 실행해도 같은 종료를 재현했다. 정확한 Chrome/Playwright 원인은 미확정이며 이 검사는 Windows에서 명시적으로 제외하고 Linux에서 유지한다. 거짓 통과·오류 코드 완화·자동 재시도로 처리하지 않았다. 새 탭/crash 이동과 패치 관련 입력 복구 23개는 Windows에서 통과했다.
- 로컬 전체 확장 **64파일/736개**, Linux Rust **227개+Windows helper 1개 ignored**, Node 보조 **41개**, Python 패키징 **3개**, E2E 타입·production build·clippy(기존 경고 유지)·문서 링크 검사 통과.
- Linux Chrome **156.0.8078.4 headless** 전체 **231 통과/5 제외**. 실제 Windows Node **24.18.1**, Chrome **155.0.8059.86 headless**, WSL cargo xwin MSVC **0.3.1** 후보 ZIP 전체 **230 통과/위 D17 1 실패/5 제외**. D17을 Windows 제외로 명시한 뒤 Linux 집중 D17도 통과했다. 최종 전체 원격 CI 결과는 위 게시 기록에 별도로 구분했다.
- 실제 Windows 후보 ZIP: 관리 경로 GUI 설치·시작·재설치·제거와 부모/설치 폴더 ACL·데이터 보존, PowerShell 5.1 설치 **15개+프로세스 검사**, package allowlist·manifest·재현성·문서 링크·네이티브 `-File` 설치/재설치/제거 통과. 검증된 게시 v0.3.0 ZIP→후보 업데이트·시작·재설치·설치 ID/프로세스 재사용·합성 데이터 보존·제거도 통과했다.
- 화면: Windows 설치/고급 설정의 맑은 고딕 10/12.5/15/20pt 검사, 15pt 설치/고급 및 20pt 설치 경로 이미지를 직접 확인했다. 복구 안내는 고급 on/off 각각 Windows 400 CSS px 패널 이미지를 직접 확인했다. 실제 모니터 DPI를 전환한 검사는 아니다.
- 원격 PR/main CI·최종 main 패키지·게시본 검증은 위 게시 기록에서 확인했다. 실제 모델 호출·사용자 설치 변경·전역 OpenCode 설정 변경 없음.

## v0.3.0 대화상자 중 입력 해제 누락 최초 검토 — 유효 (패치 전 기록) (2026-10-28)

- [PR #39 리뷰](https://github.com/jihoon22-lee/agent-browser/pull/39#discussion_r4391254649)의 **P2** 지적을 확인했다. 원격 main `f734d71`까지 fetch했으며 v0.3.0과 해당 제품 코드 차이가 없다. 이번 작업은 타당성·심각도 검증이며 제품 수정·push·재배포는 하지 않았다.
- 원인: `trusted-input.ts:138`의 dialogEpoch 변경 시 정상 return이 keyUp/mouseReleased와 catch의 heldInputs 정리를 모두 건너뛴다. finally는 입력 관찰 시간만 갱신한다. 일반 요청 취소에서 detach하는 경로와 별개다. `content/actions.ts:379`는 키 응답의 incomplete도 최종 결과에 전달하지 않는다.
- 실제 **Windows Chrome 155.0.8059.86 / Node 24.18.1**, 검증된 **v0.3.0 ZIP의 확장·MSVC exe**와 격리 프로필로 재현했다. Ctrl+Enter keydown 또는 mousedown에서 alert를 열면 **고급 기능 on/off 각각 키·마우스 4개 해제 검사 모두 실패**했다. 다음 ArrowRight 뒤에도 페이지의 Control/Enter 누름 기록이 남았고, 다음 hover는 mouseup을 기다리던 합성 페이지의 드래그 이동 카운터를 1회 늘렸다. Linux Chrome 156.0.8078.4에서도 같은 4건을 재현했다.
- 대조군: 신뢰 입력 on + 대화상자 없음(키/마우스), 신뢰 입력 off + 대화상자 있음(키/마우스) **4개 통과**. DOM 대조군의 대화상자는 테스트 실행자가 직접 닫았다. 고급 기능만 끄면 우회되지 않으며, 신뢰 입력 off 또는 해당 동작의 수동 수행이 임시 대응이다.
- [합성 이벤트 근거](reference/dialog-release-review-2026-10-28.json)에 환경·조건·down/up 기록과 후속 입력을 남겼다. OS 전역 Ctrl 고착·실제 업무 데이터 손상은 확인하지 않았다. 후속 ArrowRight 이벤트의 ctrlKey는 false였다. 실제 사용자 설치 상태는 검사하지 않았고 배포 ZIP을 격리 실행했다.
- 판정: **P2(중간), 다음 패치에서 우선 수정할 입력 신뢰성 결함**. 페이지별 누름/드래그 상태가 잘못 남아 이후 행동에 영향을 준다. 앞선 출시 검증은 이 down→dialog→release 조합을 놓쳤다. 수정 시 키 해제·잔여 상태 정리, 마우스 해제가 의도치 않은 click/drop을 추가하지 않는 정책, 불완전 결과 전달을 함께 검증해야 한다.

## v0.3.0 Windows preview — 게시 완료 (2026-10-28)

[v0.3.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.3.0)(prerelease)을 **2026-10-27 16:55:42 UTC / 2026-10-28 01:55:42 KST**에 게시했다. 주석 태그는 [PR #39](https://github.com/jihoon22-lee/agent-browser/pull/39)의 main 병합 커밋 **`df3a8497a4028e91397c53261301313f7c7c90ff`**를 가리킨다.

- **배포 ZIP:** **3,836,924 bytes / 37 files**, SHA256 **`869469360aa5701d6ad86916c182bc0967e86e74f05e94dc60ea171fb88350b7`**. `SHA256SUMS` 별도 게시.
- **배포 커밋 CI:** [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/40540247828)와 [main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/40543313995)의 Linux·Windows 작업이 모두 성공했다. PR head와 병합 커밋의 트리가 같음을 확인하고 정확한 main 커밋에서 MSVC release·확장·고지문·ZIP을 다시 만들었다.
- **최종 ZIP 실제 Windows:** 게시된 v0.2.2의 해시를 확인하고 격리 경로에서 v0.2.2→v0.3.0 업데이트·실제 시작·재설치·제거를 실행했다. 설치 ID·프로세스 재사용, 합성 사용자 데이터·JSONC 주석/다른 설정 보존, 소유 프로세스 종료를 확인했다.
- **게시본 검증:** ZIP과 `SHA256SUMS`를 다시 내려받아 빌드본과 바이트 일치, GitHub 두 자산 digest/크기, ZIP 내부 **36개 manifest 해시/37개 파일 목록**을 확인했다. 릴리스 본문의 세 섹션·링크·해시도 다시 읽어 확인했다. 다운로드본은 검증한 최종 ZIP과 동일한 바이트이며 재설치하지 않았다.
- **정리:** 병합된 기능 브랜치를 로컬·원격에서 삭제했다. 비교 worktree·전용 Cargo 산출물, 임시 Windows 검증/설치 폴더와 실패한 패키지 fixture, 중간 ZIP·다운로드본·합성 브라우저 산출물을 정리했다. 검토 에이전트는 보관 처리했다. 수치 원장은 아래 JSON으로 남기고 최종 배포 파일은 `release/v0.3.0-main/`에 보관했다. 완료 계획은 완료로 표시하며 기존 B10 조사 계획은 유지한다.

### 구현과 검증 기록

- 사용자에게 구현·태그·Release·작업 정리까지 승인받았다. 실행 계획(`docs/plans/browser-controls-expansion.md`, 완료 후 삭제)의 모델/agent/variant 입력창 선택과 고급 기능 5개를 구현했다. Chrome 116 기본 경로, Chrome 125 이상 명시 옵션을 구분한다. 추가 MCP는 pointer/dialog/downloads이며 전체 16개다.
- 모델 판정: 선택한 요청 capability를 고정하고 실제 v1 root ToolPart의 모델·도구·인수·busy 상태를 확인한다. 최초 작업을 붙인 MCP 연결에도 결합한다. 이는 실행 상관관계 확인이며 암호학적 호출자 증명은 아니다. 별도 모델/하네스 호출은 없다.
- 선행·회귀: 실패 테스트 후 구현했다. 실제 Chrome에서 최상위 CDP Unicode 입력이 교차 출처 iframe에 전달되는 것과 clip 캡처를 실측했다. 디버거 연결로 viewport가 줄어드는 경합, modal에서 차단된 입력, Tab 이후 포커스 이동, hover 캔버스 변경 등을 추가 검증했다.
- 독립 검토의 4개 결함(두 번째 클릭 재검사, 요청 취소 뒤 드래그, 시각 대상의 부모 링크 목적지, 키 응답 유실 뒤 cleanup 교착)을 각각 실패 테스트로 재현하고 수정했다. 최종 재검토에서 4건 해소·추가 차단 결함 없음. 300회 입력 취소, 300회 fill 응답 유실, 300개 stale 캡처, 300개 동시 다운로드 후보를 결정적 단위 검사했다. 이는 실제 Chrome 경합을 각 300회 실행한 결과는 아니다.
- 로컬 전체: Extension **62파일/700개**, Linux Rust **227개(Windows helper 1개 ignored)**, Node 합성 **41개**, Python 패키징 **3개**, E2E 타입·production build·clippy(기존 경고 유지) 통과. 첫 전체 Extension 실행에서 300회 fill 검사가 5초 제한을 넘었고, 동일 300회를 50회씩 나눈 뒤 전체 통과했다. 제품 제한시간은 늘리지 않았다.
- Linux Chrome **156.0.8078.4 headless** 전체는 **203 통과/1 실패/4 제외**였다. J01 web/window 새 탭 snapshot에서 FRAME_UNAVAILABLE가 한 번 발생했다. 추가 관련 실행은 86 통과/1 실패/2 제외였고 실패는 A10 시작의 serviceworker 미기동이었다. 두 실행 모두 공유 extension/dist의 병렬 재빌드와 겹쳤다. 제품 코드/제한시간 변경 없이 고정 확장 복사본으로 실행한 최종 전체는 **207 통과/5 제외**였다. 타임아웃 완화나 쓰기 재시도는 하지 않았다.
- 실제 Windows: Windows Node **24.18.1**, Chrome **155.0.8059.86**, WSL `cargo xwin`으로 만든 MSVC release exe. 첫 전체 **204 통과/4 제외**, 최종 입력 수정 뒤 고급·포인터·키·업로드 **35 통과/2 제외**, 다운로드 선택 권한 별도 **2 통과**. GET/redirect/POST/blob과 동시 사용자 다운로드는 자동 소유 확정 없이 수동 ID 결합을 확인했다. BFCache/북마크 선택 경로는 CI 별도 검사다.
- 실제 Windows 설치: 관리 경로 설치·시작·재설치·제거와 ACL/데이터 보존, PowerShell 5.1 설치 **15개+프로세스 검사**, ZIP allowlist·manifest·재현성·설치/재설치/제거 통과. 패키지 검사 초기에는 복사 누락과 병렬 준비 중 파일 변경으로 실패했고, 완성된 고정 입력으로 재실행해 통과했다.
- 화면: Windows 설치/고급 설정의 한글 렌더를 직접 확인했다(맑은 고딕 10/12.5/15/20pt 검사, 15pt 이미지 육안 확인). Windows headed Chrome에서 패널 320/400/600 CSS px × device scale 1/1.25/1.5의 9개 렌더를 생성했고 좁은/중간/넓은 대표 이미지를 확인했다. 실제 모니터 DPI 설정 변경은 아니다. 첫 시각 probe는 Playwright가 viewport를 재설정해 이미지 크기가 잘못됐으므로 제외했고 CDP 캡처의 실제 픽셀 크기를 검사하도록 고쳤다.
- OpenCode **WSL 1.19.3** 실제 서버 + 로컬 합성 provider로 MCP PNG가 다음 provider 입력에 포함되고 실행 중 root ToolPart 모델/인수가 조회되는 것을 확인했다(합성 provider 요청 2회, 실제 LLM 호출 0회). 무료 모델의 화면 판단은 미검증이다.
- 성능: [수치 원장](reference/browser-controls-2026-10-28.json). 동일 최종 하네스·Linux Chrome·도구별 50표본에서 기본 DOM의 fill p50 **63.2→63.5ms**, 변경 click **697.2→703.4ms**, 5,000행 snapshot **116.4→122.2ms**. 고급/신뢰 입력 설정에서도 상태 oracle **13/13**, 관찰한 오대상·거짓 완료·중복·중단 뒤 입력 **0**. 이는 관찰된 fixture 결과이며 실사용 사고율 추정이 아니다.
- 일부 p95는 최초 비교에서 20~32ms 증가했다. 100행 query는 브라우저 처리 p95 **51.2→51.4ms**로 유지되고 브라우저 밖 대기가 늘었다. 1,000행 query/5,000행 snapshot은 별도로 두 격리 브라우저를 번갈아 호출했다(5회 워밍업 뒤 각 50표본). 고급 on의 query p50 **49.7→50.7ms**, p95 **69.5→81.6ms**; snapshot p50 **98.1→97.0ms**, p95 **142.0→130.5ms**, 반환 바이트 동일. 동일 검사의 기본 off도 p50 차이 ±1ms 내였다. 최초 값은 삭제하지 않았고 별도 계측의 절대값을 전체 workload와 직접 비교하지 않는다. 속도 개선을 주장하지 않으며 지속적인 읽기 비용 증가가 교대 측정에서는 재현되지 않았다.
- 원격 최종 [PR #39](https://github.com/jihoon22-lee/agent-browser/pull/39) / [CI 40540247828](https://github.com/jihoon22-lee/agent-browser/actions/runs/40540247828)에서 Linux·Windows 모두 성공했다. Linux E2E **207 통과/5 제외**, Windows **208 통과/4 제외**, 각 다운로드 **2개**, Windows 북마크 **2개**, 설치 **15개+프로세스**, GUI review **53개**와 마법사 **24개**, 관리 경로·배율 검사가 통과했다.
- 제약: Chrome 116/124/125는 gate 단위 검사이며 실제 구버전 브라우저는 미실행. OS/Chrome 권한 창·beforeunload 자동 승인, 파일 내용/존재 검사, 자동 다운로드 소유 추정은 지원하지 않는다. 선택 권한 API는 격리 시험 manifest로 검증했으며 실제 사용자 권한 프롬프트 동의 검증은 아니다. 기존 B10의 간헐적 iframe 대기는 미해결 상태를 유지한다.

## 입력창 실행 선택·브라우저 제어 확장 검토 — 2026-10-27

- 사용자 요청에 따라 타당성 검토와 구현 계획(`docs/plans/browser-controls-expansion.md`, 완료 후 삭제)을 작성했다. 입력창 모델·에이전트·추론 옵션, 텍스트/iframe 신뢰 입력, 화면 좌표 조작, 대화상자 응답, 전체/영역 캡처, 다운로드 완료 확인을 함께 다룬다.
- 저장소 코드와 공식 Chrome/CDP 계약에서 구현 경로를 확인했다. Chrome 116/125 호환성, 캡처 후 화면 변경, 대화상자 대기로 막힌 원래 명령, 다운로드의 작업 소유 연결을 선행 실측 과제로 구분했다. 기존 B10은 미해결 상태를 유지한다.
- 후속 사용자 합의를 반영해 기존 기능/입력창 UI는 Chrome 116 이상, 이번 고급 기능 5개는 125 이상으로 계획을 확정했다. 현재 요청 모델의 이미지 입력 capability를 자동 판정하는 안을 권고하며, 자동 보조 모델 호출은 기본 범위에서 제외했다. 정상/경합 대조군, 기존 기능 전후 비교, 사고·완료·불필요한 거부·복구·지연 지표와 표본/통과 기준 초안을 보강했다. 이 수치는 새 측정 결과가 아니다.
- **계획만 작성했으며 제품 코드는 변경하지 않았다.** 새 기능의 브라우저·Windows·LLM 검증은 미실행이다. 변경 문서 2개의 로컬 링크 검사와 공백 검사를 통과했다(외부 URL·앵커 자동 검사는 제외).

# v0.2.2 Windows preview — 게시 완료 (2026-10-23)

[v0.2.2](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.2.2)(prerelease)을 **2026-10-23 11:41:02 UTC / 20:41:02 KST**에 게시했다. 주석 태그 `v0.2.2`는 [PR #38](https://github.com/jihoon22-lee/agent-browser/pull/38)의 병합 커밋 **`41374fe9ff45a45d2532e08c7062b13ffa268d3a`**를 가리킨다.

- **배포 ZIP:** **3,820,236 bytes / 37 files**, SHA256 **`a1ede5f43702895a4fa1e166cecfae317a1a7c0375a4f4ab4d6bc619a9492a6d`**. `SHA256SUMS`도 별도 자산으로 게시했다.
- **최종 소스 검증:** [최종 PR CI 39945828164](https://github.com/jihoon22-lee/agent-browser/actions/runs/39945828164)의 Linux·Windows 작업이 모두 성공했다. Linux E2E **181 통과/선택 실행 3개 제외**, Windows Chrome E2E **182 통과/북마크 별도 실행 2개 제외** 및 별도 북마크 **2개 통과**. Windows의 설치 15개+프로세스, GUI 엔진 62개, 마법사 24개, 관리 경로와 배율 검사도 통과했다. 앞선 [CI 39943408798](https://github.com/jihoon22-lee/agent-browser/actions/runs/39943408798)도 모두 성공했으며, 이후 차이는 설치 안내의 ZIP 파일명 0.2.2 정정뿐이었다.
- **병합 커밋 빌드:** 검증된 PR head와 병합 커밋의 트리가 동일한지 확인한 뒤, main에서 MSVC release·확장·고지문·Windows ZIP을 다시 만들었다. 최종 ZIP은 문서 수정 후 후보와 바이트 단위로 같다. 전체 Windows 검증에 사용한 최초 후보와 비교하면 설치 안내와 해당 manifest 해시만 다르며 exe·확장·스크립트는 같다.
- **최종 ZIP 실제 Windows:** `browser-bridge --version` = `0.2.2`, 새 격리 경로 설치·실제 시작·재설치의 프로세스/설치 ID 재사용·제거와 프로세스 종료를 확인했다.
- **게시본 재다운로드:** `sha256sum -c` 통과, ZIP과 `SHA256SUMS`가 빌드본과 바이트 일치, GitHub 자산 digest 일치, package-manifest **36개 해시**와 전체 **37개 파일 목록** 일치.
- **정리:** 정식 회귀로 옮긴 임시 probe, 측정용 worktree·합성 설정·Windows 테스트 설치/프로세스·이번 검사에서 생성한 유지보수 캐시·중복 후보/다운로드본·임시 파일 87개를 정리했다. 병합된 두 작업 브랜치를 로컬·원격에서 삭제했다. 완료된 계획은 정리하고 B10 미해결 계획은 유지한다. 최종 배포 파일은 로컬 `release/v0.2.2-main/`에 남겼다.

---

# 리뷰 수정 — 2026-10-23, 완료

`feat/m1-review-safety`에서 7건을 수정하고 [PR #38](https://github.com/jihoon22-lee/agent-browser/pull/38) 병합과 v0.2.2 게시를 완료했다. 아래는 로컬 실행의 최초 실패와 후속 검증을 포함한 기록이며, 최종 원격 CI의 전체 통과 결과는 위에 구분했다.

- **전체 검사:** 확장 **57파일/665개**, Rust **225개 + Windows 실행용 helper 1개 ignored**, 합성 Node **41개** 통과. 확장 production 빌드, Linux Bridge 빌드, MSVC release cross-build, E2E 타입, Python 패키징, 문서 링크 **31개** 통과. clippy 종료 0이며 기존 경고 줄 23개를 유지한다.
- **Linux E2E:** 전체 **180 통과/1 실패/선택 실행 3개 제외**. F7 테스트가 관찰 뒤 폼 목적지를 바꿔 새 안전 규칙에 의해 입력이 차단됐다. 최종 목적지를 먼저 관찰하고 click 성공도 검사하도록 고쳤으며, 관련 이동 검사 **8개**가 통과했다. 실패를 숨기는 timeout 변경·자동 재시도는 넣지 않았다.
- **실제 Windows E2E:** Windows Node **24.18.1**, Chrome **155.0.8059.86 headless**, 실제 MSVC `browser-bridge 0.2.2`로 전체 **182 통과/2 실패**. 하나는 같은 F7 fixture, 다른 하나는 실행자가 북마크 허용 옵션을 권한 거부 검사와 함께 켠 구성 오류였다. fixture 수정과 옵션 분리 후 관련 **15개** 통과. 새 안전 회귀 **6개**, DOM/신뢰 입력, BFCache, 북마크 허용 경로를 실제 Windows에서 확인했다. 기존 B10은 이번 실행에서는 발생하지 않았으며 미해결 상태를 유지한다.
- **Windows 설치:** PowerShell 5.1의 설치 수명주기 **15개 + 프로세스 검사**, 런타임 정리 **4개**, JSONC·진단·경로·패키징 검사가 통과했다. GUI 엔진 **62개**, 마법사 최종 **23개**, 관리 경로 **2개**가 통과했다. GUI와 스크립트 모두 관리 경로에서 설치·실제 시작·재설치·제거 및 부모/설치 폴더 권한 보존을 확인하도록 회귀 검사를 보강했다. 게시된 **v0.2.1 → 후보 v0.2.2** 격리 업데이트·시작·페어링·진단·제거도 통과했다.
- **GUI 실제 실행과 육안 확인:** 후보 ZIP의 설치 exe로 미리보기·취소·WSL 임시 설정 등록·설치·업데이트·설치된 제거기를 실행했다. 설치 화면과 고급 설정의 Windows 네이티브 렌더링을 직접 확인했다. 별도로 맑은 고딕 **10/12.5/15/20pt**의 설치·고급 설정 렌더링에서 한글과 버튼 잘림을 확인했고 8개 페이지 및 작은 창의 검사도 통과했다. 이는 글꼴 배율 검사이며 모니터 DPI 설정을 전환한 검사는 아니다. 잠긴 데스크톱의 화면 복사는 폼을 담지 못했으므로 그 이미지는 증거에서 제외하고 `PrintWindow`/`DrawToBitmap` 결과를 확인했다. 첫 마법사 실행은 초기 표시 1.5초 제한에서 **22 통과/1 실패**했으며, 동일 제한의 계측 실행은 **84ms**로 통과했다. GUI 제품 코드는 바꾸지 않았고 최초 지연 원인은 확정하지 못했다.
- **큰 페이지 비용:** [합성 수치와 환경](./reference/review-safety-2026-10-23.json)에 최초 결과와 후속 측정을 함께 보존했다. 전체 50표본 비교의 5,000행 snapshot p50은 **167.6 → 185.5ms**, 일치 없는 query는 **177.1 → 283.1ms**였다. 다른 설치 검사와 겹쳤고 호스트 부하는 통제하지 않았다. 같은 5,000행만 별도로 전후/후전 순서로 각 50회 검사하면 query p50은 **80.8 → 91.9ms**, **93.1 → 100.1ms**였다. 한 페이지에서 교대로 측정한 레코드 탐색 자체는 **31.2 → 28.7ms**였다. 성능 개선을 주장하지 않으며 이 workload의 추가 비용과 측정 변동을 기록한다. 전체 합성 상태 검사 **Linux 13/13, Windows 13/13**, 오대상·거짓 성공·중복 입력·중단 후 입력 **각 0회**. Windows 비용은 5표본의 탐색적 측정이다.
- **검증 범위:** 새 7건의 수정 전 실패와 수정 후 실제 상태를 검사했다. 실제 LLM은 호출하지 않았다. 전역 OpenCode 설정과 사용자 Chrome 프로필은 변경하지 않았다. 아래 과제별 수치는 직접 관련된 중간 검사이며 위 전체 결과와 중복 합산하지 않는다.

- **R5 수정:** 신뢰 입력을 기다린 뒤 DOM 클릭/키/드래그로 전환하기 전에 취소를 재검사한다. 수정 전 6종 입력의 단위 검사와 Linux MCP E2E 1개가 실패했다. 수정 후 취소 단위 **15개**, 직접 관련 액션/신뢰 입력/Shadow DOM **88개**, Linux MCP E2E **1개**, 확장 빌드가 통과했다. 새 검사는 취소 후 실제 입력 이벤트가 0회인지 확인한다. 최종 Windows 검증은 위 통합 기록에 포함했다.
- **R6 수정:** 신뢰 입력을 보내지 않았다는 명시 응답만 DOM 전환을 허용한다. 응답 유실·잘못된 응답·첫 CDP 콜백 실패는 실행 불명확으로 중단하며, CDP 이벤트 사이에도 요청/작업 유효성을 재검사한다. 수정 전 새 단위 **8개**와 실제 CDP 이후 응답 유실 Linux E2E **1개** 실패를 확인했다. 수정 후 관련 단위 **204개**, 신뢰 입력/취소/응답 유실 Linux E2E **6개**, 확장 빌드·E2E 타입 검사가 통과했다.
- **R1 수정:** 레코드 식별 정보도 open Shadow DOM과 슬롯의 실제 배치를 따라 읽는다. 중첩 shadow·일반 shadow 카드·슬롯 이동을 검사하고, 할당되지 않은 light DOM은 제외한다. 수정 전 단위 **5개**와 Linux MCP E2E **1개**가 실패했다. 수정 후 관련 단위 **62개**와 해당 E2E **1개**, 확장 빌드가 통과했다. 기존 순회 API 호출 횟수 검사는 실제 텍스트를 한 번만 읽는지 확인하도록 바꿔 캐시 비용 검증을 유지했다.
- **R3 수정:** DOM click/double/right의 이벤트 사이에 대상과 레코드를 재검증한다. 컨트롤 자체의 키·행 키·목적지를 포함하며 두 번째 click도 새 레코드로 넘어가지 않는다. 수정 전 단위 **9개**와 Linux MCP E2E **1개** 실패, 수정 후 관련 단위 **109개**, 포인터/품질/안전 E2E **26개**, 빌드·타입 검사가 통과했다. **동작 경계:** 표식 없는 텍스트의 피드백과 업무 대상 변경을 DOM만으로 구별할 수 없으므로 레코드 키가 없는 일반 텍스트 변화는 추가 클릭을 중단한다. 기존 Idle→Pressed 사례를 삭제하지 않고 중단·0회 클릭으로 검사하며, 동일 사례에 안정적인 키가 있거나 선언된 상태 영역이면 정상 클릭을 확인한다. 입력 후 값 확인은 계속 일반 검증 문구 변화를 허용한다.
- **R2 수정:** native 필드·contenteditable의 focus 이후 값 변경 전에 대상과 편집 가능 상태를 다시 확인한다. DOM/신뢰 키 입력 준비에도 같은 ref 재검증을 적용했다. 수정 전 포커스 후 키·부모·이름·연결·readonly/disabled 변경 단위 **16개**와 Linux E2E **1개** 실패, 수정 후 관련 단위 **159개**와 품질/안전 E2E **16개**, 확장 빌드가 통과했다. 실패한 대상에 input/change가 발생하지 않고 원래 값이 유지되는지 확인했다.
- **R4 수정:** DOM 키 이벤트와 beforeinput 뒤에는 대상·폼·기본 제출 버튼을 확인하고, ref를 생략한 현재 포커스 입력도 최초 대상에 묶는다. 확인된 기본 동작이 대상을 바꾼 경우 마지막 keyup을 그 대상에 추가하지 않는다. 수정 전 단위 **10개**와 Linux E2E **1개** 실패를 확인했다. 추가 대조 검사에서 페이지 단위 Escape가 본문 변경을 과도하게 차단하는 회귀 **1개**를 발견해 문서 바인딩으로 고쳤다. 최종 관련 단위 **162개**, 품질/안전/포인터·키 E2E **28개**, 빌드·타입 검사가 통과했다. 신뢰 키의 브라우저 기본 동작을 임의로 대체하지 않는다.
- **R7 수정:** PowerShell 제거의 빈 설정 판정을 GUI와 같은 공백-only 빈 객체 검사로 바꿨다. 실제 설치로 만든 설정의 루트 줄/블록 주석·browser/mcp 내부 주석·끝 주석 **5종이 수정 전 삭제됨**을 확인했다. 수정 후 다른 설정·빈 생성 파일·기존 파일을 포함한 **8종**과 재제거 동작이 통과했다. Windows PowerShell 5.1의 설치 파일 수명주기 **12개** 및 JSONC 두 PASS 묶음이 통과했다. 이 중간 실행은 `SkipProcessTests`였으며, 최종 프로세스 포함 결과는 위 통합 기록에 구분했다.

---

# 5단계 교차 코드리뷰 — 2026-10-23, 수정 전 결함 7건 확인

대상은 `main` **`8aa7ced`**다. 요구사항/미완료 계획/저장된 v1 API 계약 대조 → content/background/MCP 및 런타임·설치·패널 흐름 추적 → 대상 변경·취소·응답 유실 조건 구성 → 단위/실제 브라우저 재현 → 기존 정상 동작과 반증·증거 범위 확인 순서로 리뷰했다. 제품 코드는 수정하지 않았다.

| ID | 우선순위 | 위치 | 재현과 영향 |
|---|---|---|---|
| R5 | P1 | `extension/src/content/actions.ts:220` | 신뢰 입력 응답 대기 중 취소한 뒤 `not-allowed`가 도착하면 취소 상태를 다시 검사하지 않고 DOM fallback을 실행한다. 작업 중단과 content 취소를 확인한 **뒤** 합성 클릭 1회가 발생했다. MCP는 `EXECUTION_UNKNOWN`을 반환했다. |
| R6 | P1 | `extension/src/content/trusted.ts:10` | `sendMessage` 예외를 실행 전 실패와 동일한 `unavailable`로 처리한다. 실제 CDP 클릭 뒤 응답 유실을 주입하면 신뢰 클릭 1회에 DOM 클릭 1회가 더해지고 `ok:true`를 반환한다. 실행 여부가 불명확한 전송 실패는 자동 재입력하면 안 된다. |
| R1 | P1 | `extension/src/content/record-context.ts:29` | 레코드 root는 ShadowRoot 밖까지 찾지만 identity의 TreeWalker는 shadow 내부를 읽지 않는다. `li > host`의 open shadow 안에서 주문 A를 B로 바꿔도 기존 취소 버튼 ref가 유효하며 B의 handler가 실행된다. |
| R3 | P1 | `extension/src/content/refs.ts:35`, `actions.ts:254` | pointerdown 이후 `scope:'target'` 검사는 레코드 텍스트를 제외한다. `data-id/data-key`가 없는 행의 주문명이 A→B로 바뀌어도 같은 버튼의 click이 B에 전달된다. 일반 피드백 변화 허용과 업무 대상 식별을 구분해야 한다. |
| R2 | P1 | `extension/src/content/actions.ts:282` | `focus()` handler가 행의 `data-id`를 A→B로 바꿔도 바로 native setter와 input/change를 실행한다. 뒤의 `afterInput`이 오류를 반환할 때는 B의 input handler가 이미 실행된 뒤다. 포커스 후 실제 쓰기 전에 대상 재검증이 필요하다. |
| R4 | P1 | `extension/src/content/keyboard.ts:109` | keydown/keypress 뒤 연결 여부·native disabled만 확인하고 기본 동작을 흉내 낸다. keydown에서 링크를 `/order-A`→`/order-B`로 바꾸면 Enter의 `target.click()`이 B를 실행하고 성공을 반환한다. 키 이벤트 뒤 기본 쓰기 동작 전에 ref를 다시 확인해야 한다. |
| R7 | P2 | `scripts/uninstall.ps1:31` | 설치기가 만든 설정 파일에 사용자가 주석을 추가한 뒤 제거하면 `Get-JsonMinified`가 주석을 버려 빈 객체로 판정하고 설정 파일을 삭제한다. Windows PowerShell 실제 합성 설치 상태에서 `Removed:true`, `UserSettingsFilePreserved:false`를 확인했다. 백업 1개는 남아 복구 가능하지만 원본의 사용자 편집 보존 요구를 어긴다. GUI의 공백-only 빈 객체 검사와도 다르다. |

- **결함 재현:** 새 단위 probe **6개**, Linux 전체 MCP 경로 **6개**, 실제 Windows 전체 MCP 경로 **6개**, Windows PowerShell 제거 probe **1개**가 의도한 안전 조건에서 실패했다. 이는 결함 확인이며 수정 완료/제품 회귀 통과라는 뜻이 아니다. R5/R6은 응답 지연·유실을 통제해서 주입했다. 실제 worker crash의 발생 빈도나 자연 발생 재현을 측정하지 않았다.
- **기존 검사:** 직접 관련된 확장 **429개**, Rust **76개**, 네이티브 Windows Chrome `browser-quality`/`trusted-input` E2E **15개**가 통과했다. Windows `jsonc.tests.ps1`도 두 PASS 묶음 모두 통과했다. 따라서 기존 검사의 정상 결과와 위 누락된 경계 조건은 함께 존재한다.
- **빌드·환경:** 확장 타입/production 빌드, Linux debug Bridge, `cargo xwin` MSVC release 빌드 통과. Linux Node **24.18.0**/Chromium **156.0.8078.4**, Windows 네이티브 Node **24.18.1**/Chrome **155.0.8059.86**/PowerShell **5.1.26100.9711**. 브라우저는 각각 임시 headless 프로필이며 Windows에서는 복사한 실제 `.exe`를 실행했다.
- **보존·범위:** 리뷰 당시 합성 probe와 관측 요약을 임시 보존했으며, 수정 과정에서 정식 회귀 검사로 편입한 뒤 임시 원본을 정리했다. 이 리뷰 단계에서는 전체 마일스톤 검사·설치 GUI 육안/배율 확인·실제 모델 호출을 실행하지 않았다. 후속 검증은 위 수정 기록을 따른다. B10의 원인과 기존 알려진 제한은 이번에 해결됐다고 표시하지 않는다. 전역 OpenCode 설정·사용자 Chrome 프로필·실제 설치는 변경하지 않았으며 commit/push/PR/Release도 하지 않았다.

---

# 브라우저 품질 후속 — 2026-10-22, 드래그 개선·Linux 검증 완료

URL-only `browser_wait(match:all)`은 본문 frame을 resolve/inject하지 않고 탭 URL만 관찰하도록 수정했다. 포인터 카드의 자식이 사용 가능한지도 공통 `isDisabled`로 판단하므로 ARIA-disabled 자식 때문에 카드 ref가 누락되지 않는다. 수정 전 단위 **3개**·실제 브라우저 **2개** 실패를 확인했으며, 수정 후 전체 단위 **602개**, 관련 E2E **32개**, 빌드·타입 검사가 통과했다. 중단 후 재개 과정에서 URL-only 기존 빌드 실패도 다시 확인했다. 최신 로그는 ignored `tests/agent/results/pr37-review-final/`에 남겼다.

리뷰 본문의 pointerdown/mousedown 피드백 경로도 수정했다. 포인터 이벤트 뒤에는 원래 컨트롤·부모·레코드 키·href를 확인하고, 주변 안내 텍스트 변화 때문에 실제 click을 누락시키지 않는다. 최초 입력 전 전체 레코드 검사는 유지한다. 수정 전 단위 **2개**·실제 브라우저 **1개** 실패, 수정 후 전체 단위 **599개**·관련 E2E **30개**와 링크 변경 차단 B08 **1개**가 통과했다. 빌드·타입 검사도 통과했다.

추가 프레임 대기 리뷰도 수정했다. standalone `browser_wait(match:all)`의 본문 조건은 원래 documentId에 묶고, 조회 전·응답 후·반환 직전에 교체/제거를 확인해 `STALE_ELEMENT`로 거부한다. 액션 `waitFor`는 계속 도착 문서를 관찰한다. 수정 전 단위 **4개**·실제 브라우저 **1개** 실패를 확인했으며, 수정 후 확장 전체 **597개**, 관련 E2E **29개**, 빌드·타입 검사가 통과했다. 최종 원격 결과·병합은 아래 PR의 checks와 병합 기록에 남긴다.

[PR #37](https://github.com/jihoon22-lee/agent-browser/pull/37)에 push했다. [첫 원격 CI 39776237431](https://github.com/jihoon22-lee/agent-browser/actions/runs/39776237431)은 양쪽 성공: Linux E2E **169 통과/3 제외**, 네이티브 Windows Chrome E2E **170 통과/2 제외**, 각각 5표본 품질 gate **13/13**. Windows는 Node 24.18.0·Chrome 155.0.8059.40·release exe이며 Rust·설치 수명주기·GUI 엔진·패키징 검사도 통과했다. 이 원격 실행은 로컬 WSL interop이나 설치 화면의 육안 검증을 대신하지 않는다. 리뷰 수정 후 최종 커밋의 CI·병합 상태는 PR checks와 병합 이력을 따른다.

제품 리뷰 수정 뒤 [CI 39779033152](https://github.com/jihoon22-lee/agent-browser/actions/runs/39779033152)도 양쪽 성공했다. 확장 **593 통과**, Linux E2E **171 통과/3 제외**, Windows E2E **172 통과/2 제외**, 품질 gate 양쪽 **13/13**이다. Linux 의존성 설치가 지연됐지만 실패·재실행 없이 끝났다.

추가 리뷰에서 fixture만 비교하던 해시를 전체 workload 지문으로 고쳤다. benchmark·설정·수집기·harness·runtime·MCP driver·테스트 의존성 명세·fixture 서버·사용 페이지를 해시하며, 옛 fixture-only 기록은 자동 비교를 거부한다. 실패 검사부터 수정 후 수집기 **6개**, 타입 검사, 5표본 smoke의 **13/13** 품질 검사가 통과했다. 과거 `54b04e7..e631b53` 측정 소스를 대조한 결과, 실제 호출·fixture·harness·설정·runtime은 같고 long-task 미측정값 처리만 달랐다. 아래 관측 수치는 보존하되 당시 해시가 전체 workload를 검증했다고 해석하지 않는다. 새 비교기로 기존 자료를 읽은 결과는 로컬 `comparison-pr37-legacy-guard/report.html`에 있다.

리뷰 지적 두 건도 실패 검사부터 고쳤다. 입력 후 검증은 같은 컨트롤의 연결·직접 부모·요소 식별·원래 레코드 키를 확인하되 일반 검증/가격 문구 변화는 허용한다. 입력 **전**의 전체 레코드 검사는 유지한다. iframe 입력이 최상위 문서를 교체하면 완료 조건은 도착한 frame 0에서 읽는다. iframe만 제거된 경우에는 top 문구로 성공을 대신하지 않는다. 수정 전 단위 실패 13개와 실제 브라우저 실패 2개를 확인했으며, 수정 후 전체 확장 **593개**, 관련 E2E **28개**가 통과했다.

리뷰 수정 `e631b53` 빌드를 같은 Linux 환경에서 다시 50회씩 측정했다(동시 로컬 시험 없음). 실제 상태 **13/13**, 오대상·잘못된 성공·중복 쓰기·중단 후 쓰기 모두 **0**. 5,000행 query p50/p95 **144.2/181.6ms**, snapshot **119.0/151.9ms**로 초기 기준선 대비 p50은 각각 **90.7%·47.2% 감소**했다. fill **62.0/64.4ms**, 무변화 클릭 **1,631.7/1,635.6ms**다. 아래 표는 앞선 측정 이력이고, 최신 결과는 후속 JSON의 `postReviewMetrics` 및 로컬 `comparison-pr37-final/report.html`이다.

리뷰 회귀 중 게시판을 포함한 별도 실행은 **36 통과/1 실패/1 제외**였다. 기존 B10이 `first-frame-visible`에서 90초 timeout으로 다시 재현됐다. 당시 새 탭 snapshot에는 자식 frame 두 개의 요소가 있었고, relay 완료는 3.6~54.3ms, heartbeat는 0.48~0.62ms, 연결 끊김은 0이었다. 따라서 이 실행의 멈춤 위치는 Playwright의 첫 iframe 표시 확인까지 좁혔지만 최초 원인은 아직 미확인이다. 아래 50회 무재현 실험과 구분해 보존한다.

명시 `waitFor` 조건이 있는 드래그에도 남아 있던 고정 500ms 관찰을 제거했다. 드래그 입력은 한 번만 보내고 지정 조건을 확인한다. 명시 조건 없는 일반 클릭의 기존 지연 이동 관찰은 유지한다. [후속 수치·환경·반복 기록](./reference/browser-quality-followup-2026-10-22.json). 이때 남겨 둔 B10 간헐 실패 조사는 2026-12-11에 닫았다(위 "v0.9.0 게시 뒤 main에 반영한 것" 참고).

| DOM 드래그 + 완료 조건 | 수정 전 p50 / p95 | 수정 후 p50 / p95 |
|---|---:|---:|
| 포인터 정렬 | 699.8 / 745.8ms | **207.1 / 248.3ms** |
| HTML5 drop | 697.1 / 739.7ms | **210.2 / 245.6ms** |

Linux Chromium 156.0.8078.4 headless·Node 24.18.0·debug Bridge에서 각 1회 예열+50회 측정했다. 매번 실제 정렬/drop 결과와 이벤트 1회 실행을 확인했다. p50은 각각 70.4%·69.8% 감소했다. 호스트 부하는 완전히 통제하지 않았고, 수정 전 측정 일부는 단위 검사와 겹쳤다. 신뢰 입력은 기능 E2E로 확인했으며 이 반복 성능 수치에 합치지 않았다.

- **검증:** 먼저 실패한 드래그 대기 회귀 검사 수정 후 확장 **54파일/575개 통과**, 집중 E2E **16개 통과**, 최종 전체 Linux E2E **169개 통과/선택 실행 3개 제외**(4.7분). 확장 빌드와 E2E 타입 검사 통과. 이번 후속에서 Rust 제품 코드는 바뀌지 않았다.
- **B10 미해결:** 기본 6회, 2 CPU 제한 12회, 25ms heartbeat·Bridge 재시작 6회, 새 탭 결과 진단 20회, Chrome 프로토콜 메타데이터 수집 6회의 완료된 게시판 반복은 **450개 통과/50개 제외**였지만 기존 멈춤을 재현하지 못했다. 초기 수집기 오류로 중단한 반복은 이 합계에서 제외했다. 실패 시 시험 단계·새 탭 snapshot 오류·frame 상태·relay 왕복을 남기도록 보강했다. timeout·재시도로 실패를 숨기지 않았다.
- **관찰 경계:** 설치본 Playwright 1.64의 첫 `expect` 조회에는 `nullProgress` 경로가 있다([상류 이슈](https://github.com/microsoft/playwright/issues/42880)). assertion의 10초 설정을 넘어 시험 90초까지 멈춘 현상을 설명할 수 있지만, 최초 renderer/관찰 정지 원인은 아직 확인하지 못했다. 의존성은 바꾸지 않았다.
- **결과:** ignored `tests/agent/results/browser-metrics/drag-{before-linux,after-linux,comparison-linux}/`에 원시 수치와 비교 HTML을 보존했다. 로컬 Windows·모델 호출은 추가 실행하지 않았다. 사용자 요청에 따라 이 변경과 앞선 품질 개선을 함께 push·PR·원격 CI·merge로 마무리한다. 원격 검증 결과는 해당 PR에도 기록한다.

---

# 브라우저 품질 측정·개선 — 2026-10-22, Linux 검증 완료

`feat/m1-browser-quality`에서 [초기 검토](./review-browser-performance-2026-10-22.md)의 결함을 실패 테스트부터 수정하고, 전후 benchmark와 실제 모델용 수집기를 구성했다. [실행·보고서 사용법](./browser-quality-metrics.md), [환경·전체 수치·검증 기록 JSON](./reference/browser-quality-2026-10-22.json).

- **정확도:** 행의 정적 텍스트·ID·링크가 바뀐 재사용 ref 거부, 접근 이름 우선순위와 ShadowRoot 레이블, aria-disabled/inert, query 뒤 행 문맥, 입력 이벤트 뒤 값/대상 재확인을 보강했다. 제거된 링크의 URL host를 ShadowRoot host로 오인한 회귀도 단위 실패 테스트와 실제 B02 재현 뒤 고쳤다.
- **완료·움직임:** click/press의 `waitFor`에 text/textGone/urlIncludes를 지정하면 조건을 관찰하고 도착 snapshot을 반환한다. default all·5초이며 최대 30초다. 입력 후 timeout/취소가 재입력으로 이어지지 않는다. `browser_wait`도 match:all을 지원한다(refGone 조합 제외). 스크롤은 smooth CSS에 영향받지 않는 즉시 이동 후 위치·경계를 반환한다. 클릭은 이미 도달 가능한 대상을 불필요하게 스크롤하지 않는다.
- **비용:** query에 맞지 않는 행을 먼저 걸러 읽고, mutation 때 추가 subtree만 스캔한다. 한 snapshot 안에서 native labels 연관을 한 번 구성해 수천 버튼의 반복 조회 비용을 줄였다. snapshot 사이의 장기 캐시나 TCP 설정 변경은 넣지 않았다.
- **수집:** 합성 benchmark는 숫자 JSON·HTML·Markdown, 실제 상태 정답·오대상·잘못된 성공·중복/중단 후 쓰기·왕복/heartbeat/복구·반환량을 기록한다. 모델 runner는 목표만 주는 평가와 호출/step/토큰/시간을 추가했다. 누락은 미측정으로 보존한다. CI에 Linux/Windows 5표본 정확도 gate와 artifact 업로드를 구성했으나 원격 CI는 실행하지 않았다.

최종 Linux: Node 24.18.0, Chromium **156.0.8078.4 headless**, DOM 입력, debug Bridge. 같은 fixture/workload, 각 1회 예열 + **50회**. 중간에 WSL 재시작이 있었고 호스트 부하는 통제하지 않았으므로 이 합성 workload의 관측 결과이며 Windows/일반 사이트 SLA가 아니다.

| 지표 | 수정 전 | 수정 후 |
|---|---:|---:|
| 5,000행 일치 없는 query p50 / p95 | 1,555.3 / 3,694.1ms | **121.3 / 150.4ms** |
| 5,000행 snapshot p50 / p95 | 225.4 / 293.7ms | **110.8 / 155.7ms** |
| 1,000행 query p50 / p95 | 188.7 / 225.7ms | 68.6 / 90.9ms |
| fill p50 / p95 | 53.0 / 67.6ms | 62.7 / 64.0ms |
| 변화 없는 click p50 / p95 | 1,642.4 / 1,663.4ms | 1,632.5 / 1,638.3ms |
| DOM 변경 click p50 / p95 | 724.1 / 768.3ms | 702.7 / 728.6ms |
| 실제 상태 검사(각 1회, 총 13개) | 5/13 | **13/13** |
| 오대상 / 잘못된 성공 | 2 / 5 | **0 / 0** |
| 중복 쓰기 / 중단 후 쓰기 | 0 / 0 | **0 / 0** |

5,000행 query p50은 92.2%, snapshot은 50.8% 감소했다. fill은 실제 값 재확인 비용이 더해져 중앙값이 9.7ms 늘었다. 명시 조건 없는 무변화 클릭의 기존 관찰 대기 약 1.6초는 개선되지 않았다. 13개 정답은 결함 회귀 검사 수이며 모델 성공률 표본은 아니다. 최종 510개 측정 호출 동안 의도적 worker 종료 전 연결 끊김은 0, heartbeat p50/p95 0.5/0.6ms(8회), 강제 worker 종료 후 복구는 257.9ms(1회)였다.

- **검증:** 확장 **54파일/574개**, Rust **225개 통과 + Windows 실행용 helper 1개 ignored**, 합성 Node **36개**, 최종 기본 Linux E2E **167개 통과/3개 선택 실행 제외**. 새 품질·게시판 집중 E2E **14개 통과/1개 제외**. 확장·Linux Bridge 빌드, MSVC release cross-build, E2E 타입, actionlint·shell 구문 통과. clippy 종료 0(기존 경고 줄 23개). 측정·모델 수집기 통계/누락/격리/대체 경로 회귀도 통과했다.
- **실패 이력:** 첫 전체 E2E는 B02만 실패(166 통과/3 제외)했고 위 detached link 수정 뒤 전체 통과했다. 별도 게시판 3회 반복 도중에는 B02 재현 2회와 기존 B10 90초 timeout 1회가 나왔다. B02 원인 확인 후 반복을 중단했으며 중단된 B06과 미실행 13개를 통과로 세지 않았다. B10은 최종 전체 실행에서는 통과했지만 아래 미해결 항목을 유지한다.
- **Windows:** 수정 전 기준선만 실제 Windows Node 24.18.1 + Chrome **155.0.8059.85** + release exe로 50표본 수집했다(동일 결함 5/13, query 5,000행 p50/p95 1,109.7/1,327.1ms). 수정 후에는 WSL interop `accept4 failed 110`/Windows 프로세스 무응답이 재발했다. 사용자가 **이번에는 Linux 결과까지**로 범위를 정했으므로 수정 후 Windows 실행·GUI 검증은 하지 않았다. cross-build 성공을 실제 Windows 통과로 취급하지 않는다.
- **실제 모델:** OpenCode **1.19.3**, 공식 무료 가격·가용성·격리 preflight 확인 후 `opencode/big-pickle` 목표 평가를 1회 시도했다. Zen **HTTP 403 FreeTierError**로 도구 호출 전에 중단됐다(CLI 4,720.8ms, 도구 0, step/usage 미측정). 모델 성공률·토큰 절감은 측정하지 못했다. 유료 fallback·전역 설정 변경 없음.
- **로컬 결과:** ignored `tests/agent/results/browser-metrics/{before-linux,before-windows,after-linux-verified,comparison-linux-verified}/`, 모델 `tests/agent/results/2026-10-22T10-52-59-479Z-305025/`. 원시 수치와 HTML은 로컬에 보존하고 위 JSON에는 합성 수치만 커밋한다. 기존 사용자 설치·Chrome 프로필은 건드리지 않았다. 로컬 과제별 커밋만 만들었으며 push/PR/Release는 하지 않았다.

---

# v0.2.1 Windows preview — 게시 완료 (2026-10-22)

[v0.2.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.2.1)(prerelease)을 **2026-10-22 00:13:00 UTC / 09:13:00 KST**에 게시했다. 주석 태그 `v0.2.1` → main `786fee5316464569d10c5b4cc5b571231cb70873`([PR #35](https://github.com/jihoon22-lee/agent-browser/pull/35) 병합 커밋). v0.2.0 뒤의 변경은 serve.pid 시작 경합 수정 하나다.

- **배포 ZIP:** 3,846,920 bytes / 37 files, SHA256 **`aaab927825e3cc98d347e41ff4d4f21a98ad5e6b71b97da76205425b467cb3c5`**(GitHub asset digest 일치), `SHA256SUMS` 별도 자산.
- **빌드 경로(이번만 다름):** WSL interop이 `UtilAcceptVsock accept4 failed 110`으로 2시간 넘게 멈춰 `build-release-wsl.sh`(Windows에서 `--version` 확인 필요)를 실행하지 못했다. WSL 재시작은 할 수 없었다. 대신 태그 커밋의 [main CI 39693158602](https://github.com/jihoon22-lee/agent-browser/actions/runs/39693158602) Windows 작업이 `build-release.ps1`로 만든 artifact `windows-x64-package-786fee5…`를 게시했다. 그 작업이 Windows에서 `--version`을 확인했다. 받은 ZIP의 package-manifest 해시 36개가 모두 일치했고, 스크립트·문서 15개는 `786fee5`와 바이트 단위로 같았다.
- **CI(같은 Windows 작업, 이 exe·ZIP):** PowerShell 5.1 설치 수명주기 14개 + 프로세스 검사, 런타임 정리 4개, 패키징·보안·진단·JSONC, GUI 엔진 설치·업데이트·롤백·제거와 설치 마법사 회귀, Windows Chrome E2E 163개 통과. Linux 작업도 성공.
- **게시본 재다운로드:** `sha256sum -c` 통과, CI artifact와 ZIP·SHA256SUMS 바이트 일치.
- **실행하지 않음:** 로컬 실제 Windows 검사(설치 테스트, 게시된 v0.2.0 → 0.2.1 격리 업데이트). interop 장애 때문이다.
- **정리:** 완료된 계획 문서(`docs/plans/`)를 지우고 이 문서를 현재 상태만 남기도록 줄였다(PR #35).

---

# serve.pid 시작 경합 수정 — 2026-10-22 KST

PR #30 리뷰 지적([discussion](https://github.com/jihoon22-lee/agent-browser/pull/30#discussion_r4306856384))을 [PR #34](https://github.com/jihoon22-lee/agent-browser/pull/34)로 고쳐 main에 병합했다(`599a9f8`).

- **결함:** Bridge가 꺼진 상태에서 같은 home·포트로 `start`·`mcp`가 겹치면, 두 serve가 모두 bind 전에 `serve.pid`를 쓰고 진 쪽이 `AlreadyRunning` 뒤 파일을 무조건 지웠다. `start`가 `pid: null`이나 곧 종료될 PID를 보고해 `Start-OwnedBridge`(`scripts/installer-common.ps1:526-531`)가 실패했고, 마커가 남지 않아 Bridge를 직접 끌 때까지 같은 실패가 반복됐다.
- **수정:** 포트를 bind한 serve만, accept 전에 PID를 쓴다(`server::start_publishing_pid`). 인증을 마친 클라이언트는 항상 승자의 PID를 읽으므로 v0.2.0에서 고친 "pid 파일 없음" 경합도 다시 생기지 않는다. 정상 종료 때는 포트를 놓기 전에, 자기 PID일 때만 지운다. 리뷰가 제안한 "자기 PID일 때만 삭제"만으로는 진 쪽이 나중에 덮어쓴 경우를 막지 못한다. 쓰는 프로세스가 하나뿐이고 읽는 쪽은 기록 뒤에야 인증되므로 임시 파일+rename은 넣지 않았다.
- **Linux:** 실패 테스트 2개(`losing_serve_keeps_the_running_servers_pid_file`, `graceful_exit_removes_only_its_own_pid_file`)가 수정 전 실패·수정 후 통과. 회귀 방지 `serve_publishes_its_pid_before_answering_clients` 추가. `serve_port_conflict` 5회 반복 통과, Bridge Rust 전체 **223 통과**, clippy 경고 수 main과 동일(23).
- **Windows:** 로컬 WSL interop이 `UtilAcceptVsock accept4 failed 110`으로 멈춰 로컬 실제 Windows 실행은 하지 못했다. [PR #34 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/39687166655) Windows 작업에서 `serve_port_conflict` **4개 통과**(graceful exit 테스트는 Unix 전용). 같은 작업에서 이 exe로 PowerShell 설치 수명주기·런타임 정리·패키징·GUI 엔진 회귀와 Windows Chrome E2E도 통과했다.

---

# v0.2.0 Windows preview — 게시 완료 (2026-10-18)

[v0.2.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.2.0)(prerelease)을 **2026-10-18 12:03:06 UTC / 21:03:06 KST**에 게시했다. 주석 태그 `v0.2.0` → main `1b1dc7b23f2b83c5b4807b0eaa3e17df41f0fe6e`(PR #30 병합 커밋).

- **배포 ZIP:** 3,795,462 bytes / 37 files, SHA256 **`b297dd328a775ad082674b3e60221f1947926ffafe28f211dd5f4154fab4aa5d`**(GitHub asset digest 일치), `SHA256SUMS` 별도 자산. 정확히 태그 커밋의 main에서 `build-release-wsl.sh`로 만들었다. Linux `package_release_test.py` 통과.
- **최종 ZIP 실제 Windows:** `--version` = `browser-bridge 0.2.0`. `install.tests.ps1` **14/14 + 프로세스 검사**, `runtime-cleanup.tests.ps1` **4 PASS**, 게시된 v0.1.11 → 0.2.0 격리 업데이트·제거 **3 PASS**(아래 후보 검사와 같은 드라이버). 패키징·보안·진단·JSONC 검사는 후보 ZIP 결과이며, 최종 ZIP과 스크립트·문서는 같고 Bridge exe만 pid 수정으로 다르다.
- **CI:** [PR #30 CI 39123610916](https://github.com/jihoon22-lee/agent-browser/actions/runs/39123610916) Linux·Windows 성공. [태그 대상 main CI 39124432525](https://github.com/jihoon22-lee/agent-browser/actions/runs/39124432525)는 1차에서 Linux E2E B10(`board-navigation.spec.ts:160`)이 90초 시간 초과로 실패했다. 이 테스트는 이전에도 같은 방식으로 한 번 실패했다. 로그에 close 결과 줄이 없어, 자체 시간 제한이 없는 대기(서비스 워커 evaluate·MCP 호출·스냅샷) 중 하나에서 멈춘 것으로 보인다. 로컬 3회 반복은 모두 0.6초 안에 통과했다. 실패 작업 재실행(2차)에서 Linux·Windows 모두 성공했다. 원인은 조사하지 않은 채 남아 있다.
- **게시본 재다운로드:** `sha256sum -c` 통과, 검증본(`release/v0.2.0-main`)과 ZIP·SHA256SUMS 바이트 일치. 다운로드본으로 설치를 다시 실행하지는 않았다.
- **미검증:** 설치 GUI 화면·배율 육안 확인, 실제 Chrome에서 0.2.0 확장 로드 후 사용자 흐름, 실제 모델 수행 품질. 운영 설치·사용자 Chrome 프로필·전역 OpenCode 설정은 건드리지 않았다.

---

## 실측 환경 (2026-10-11 기준, OpenCode 행은 2026-12-10 갱신)

| 항목 | 값 |
|---|---|
| WSL | Ubuntu 26.04.1 LTS, kernel 6.18.33.2-microsoft-standard-WSL2, NAT 네트워킹. WSL PATH에 Windows 경로 없음 → `/mnt/c/...` 절대 경로 |
| Windows | Windows 11 `10.0.26200.9457` AMD64, PowerShell 5.1(pwsh 없음), node·git 있음, Rust 없음 |
| Chrome | 154.0.8037.99 |
| OpenCode | WSL `~/.opencode/bin/opencode`는 2026-12-10 현재 2.4.5(v2 계약 기준). v1 계약은 1.18.29 기준이며 1.19.3·1.19.6에서도 확인했다 |
| WSL 툴체인 | node 24.18.0, pnpm 9.15.9, rustc 1.98.1/1.97.1, cargo-xwin, target `x86_64-pc-windows-msvc` |

## 알려진 제한

- 인증: Extension·MCP는 토큰을 전송하지 않는 HMAC-SHA256 상호 인증을 쓴다. 구형 인증 클라이언트와 호환되지 않으므로 Bridge와 Extension을 함께 갱신한다.
- 지원하지 않는 대상: Chrome 내부 페이지·OS 대화상자 및 닫힌 Shadow DOM/canvas의 구조화된 DOM 읽기. 고급 기능의 화면 좌표 조작과 전체·영역 캡처는 위 지원 조건을 따른다.
- 고치지 않고 남긴 작은 결함(계획 6 판단): 늦은 이동 감시 중 Bridge 연결이 끊긴 클릭의 결과 재조회, 고급 기능 off 경로의 신뢰 클릭 좌표 왕복 뒤 재확인, 긴 같은 이름 첨부의 지시문 표시, 탐색 재표시의 드문 경합.
- GitHub Dependabot 경고(2026-12-10 조회): `zod`(고친 판은 4.6.6뿐)가 열려 있다. `@a2ui/react`·`@a2ui/web_core`는 0.16.1과 0.17.0 모두 `zod ^3.25.76`을 요구하고, zod 4.6.6으로 올리는 Dependabot [PR #63](https://github.com/jihoon22-lee/agent-browser/pull/63)(`ws`까지 묶었던 PR #61을 대체)은 A2UI 테스트 7건이 실패하므로 A2UI가 zod 4를 지원할 때까지 병합하지 않는다. 테스트 전용 `ws`는 v0.7.1에서 8.23.0으로 올렸고 그 경고는 병합 뒤 닫혔다.

## 참고 사항

- 전역 `~/.cargo/config.toml`의 `build.target-dir`이 다른 프로젝트 캐시를 가리킨다. 이 저장소는 `.cargo/config.toml`로 `target/`을 쓴다.
- 전역 OpenCode 설정에는 기존 MCP(playwright 등)가 있다. 수정하지 않고 테스트는 별도 설정으로 격리한다.
- 실제 사용자 설치의 Bridge는 사용을 위해 실행 상태로 유지한다. 검증용 프로세스는 테스트가 끝나면 종료한다.
