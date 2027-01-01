# 테스트와 실행 증거

요구사항 원장은 [handoff.md](./handoff.md) §17, 최신 실행 결과는 [status.md](./status.md)다.
Linux 테스트 통과, Windows용 빌드 성공, 실제 Windows 프로세스 실행, 실제 에이전트 판단 성공은 서로 다른 검증이다.

브라우저 지연·정확도·모델 호출 지표와 HTML 비교 보고서는 [브라우저 품질 측정](./browser-quality-metrics.md)을 따른다.

## v0.15.1 막힌 Bridge 포트 회귀

아무도 쓰지 않는데 운영체제가 열지 못하게 하는 포트로 검사한다. Windows에서는 `netsh interface ipv4 show excludedportrange protocol=tcp`에 나온 번호 중 실제로 거부되고 아무도 응답하지 않는 첫 번호를 실행할 때 찾는다. 80번처럼 Windows 웹 서비스가 쓰는 번호도 이 목록에 있어 응답까지 확인한다. Linux에서는 1번을 쓴다. 찾은 번호는 로그에 `refused port: <번호>`로 남는다. 없으면 `skipped`(Rust)나 `SKIP`(설치 마법사와 `install.tests.ps1`)을 남기고 그 검사를 건너뛰므로, 통과 기록에는 어느 쪽이었는지를 함께 적는다.

- `bridge/tests/serve_port_conflict.rs`: `start`·`serve`·`doctor`와 MCP 클라이언트가 막힌 포트를 이유로 드는지, `serve.log`에 남는지, 실패한 `start`가 돌아온 뒤 실행 파일을 바로 지울 수 있는지. 실제 Windows에서는 `cargo xwin test --no-run`으로 만든 실행 파일에 `AGENT_BROWSER_TEST_EXE`로 같은 코드의 `browser-bridge.exe`를 지정한다.
- `SetupFlowTests`: 막힌 포트로 설치하면 이유를 말하고 파일을 남기지 않고 되돌리는지, 이어서 다른 포트로 설치되는지, Chrome 확장 추가 화면의 실패 안내가 잘리지 않고 **뒤로**로 포트 설정까지 갈 수 있는지.
- `install.tests.ps1`: 막힌 포트로 처음 설치하거나 업데이트하면 파일을 남기지 않고 되돌리는지, 이어서 다른 포트로 되는지, 되돌리기가 잠깐 사용 중인 파일을 기다리는지, 중간에 끊긴 첫 설치와 업데이트를 다시 실행할 수 있는지. 설치 마법사의 같은 규칙은 `InstallerReviewTests`의 `interrupted-setup-can-be-run-again`이 검사한다.
- `diagnostics.tests.ps1`: 공유용 진단 보고서에 `port_refused`가 남는지, `start-bridge.cmd`와 `diagnose.cmd`가 스크립트의 종료 코드를 그대로 돌려주는지.
- `SetupDisplayTests`: 시작 실패 안내를 두 화면에서 네 가지 글자 크기로 검사하고 `font-*-failed-start-page-*.png`로 저장한다.

## v0.15.0 화면·연계·확인 회귀

합성 페이지와 격리된 프로필만 쓴다. 모두 확장과 debug Bridge를 빌드한 뒤 실행한다.

| 파일 | 확인하는 것 |
|---|---|
| `automation-flow.spec.ts` | 자동화 허브의 목록·폼·기록, 표 작업 페이지, 화면 점검, 멈춘 실행의 화면 저장 |
| `chat-links.spec.ts` | 끝난 답변을 플레이북·예약·감시로 잇기, 입력창의 플레이북 추천, 멈춘 단계를 대화에서 고쳐 반영하기 |
| `fewer-stops.spec.ts` | 조회 버튼·로그인 단계·빈 탭·늦은 화면에서 멈추지 않는지, 확인을 패널이나 작은 창으로 받는지, 예약·감시의 값과 쓰기 허용 |
| `approval-usability.spec.ts`, `user-confirmation.spec.ts` | 결제 확인 한 번, 허용한 단계만 한 번 실행, 엔터·두 번 누르기 |
| `extension/test/action-risk.test.ts` | 버튼 이름으로 결제·제출·조회를 가리는 목록 |

`tests/e2e/panel-controls.ts`의 `pressIn`·`openTools`·`openModel`·`setTheme`으로 패널의 메뉴를 연다. 새 E2E 파일은 `tests/e2e/playwright.config.ts`의 `testMatch`에 추가한다.

## v0.14.1 승인·녹화·재개 회귀

합성 페이지와 격리된 프로필만 사용한다. `approval-usability.spec.ts`가 인계·배치·페이지 반복·빈 편집창·녹화 기본값과 인증을, `user-confirmation.spec.ts`가 일반 클릭과 동시 대화 알림을 검사한다. `panel-tools.spec.ts` T07은 실제 문서·금액·시각·타이머 변경을 대조한다. `stdio.spec.ts`와 `workbench-v2.spec.ts` V2-14는 합성 요청 도중 프로필을 편집하고 워커 인스턴스, 스트림 연결 수, 응답 완료를 확인한다.

실제 하네스는 아래의 `native-harness.config.ts` 절차로 검증한다. `uses the panel's Chrome tab`은 탭 연결 후 옵션에서 이름을 바꾸고 같은 요청으로 스냅샷·입력·응답을 완료한다. OpenCode는 격리한 시험 폴더의 `runtime.json`에서, Pi·OMP는 `runtime.status`에서 실행 ID를 대조한다. `mixed harnesses`는 네 대화에서 확장 워커를 재시작해도 각 패널이 선택한 프로필과 탭을 유지하는지 확인한다. OMP는 도구 자동 그룹화가 있는 19.8.11과 공식 기준선 19.8.0에서 개별 도구 이름을 확인한다.

Linux에서는 빌드 후 `pnpm --filter agent-browser-e2e exec playwright test approval-usability.spec.ts user-confirmation.spec.ts panel-tools.spec.ts stdio.spec.ts workbench-v2.spec.ts`를 실행한다. Windows는 `bash scripts/test-windows.sh --prepare-only`로 준비한 격리 폴더의 `tests/e2e`에서 Windows Node로 실행한다.

```powershell
$env:AB_APPROVAL_SAMPLES = '100'
$env:AB_GUARD_SAMPLES = '100'
node .\windows-run.ts -- approval-usability.spec.ts user-confirmation.spec.ts panel-tools.spec.ts stdio.spec.ts workbench-v2.spec.ts -g 'A141|U0[1-5]|T07|T08|V2-14|flows through'
$code = $LASTEXITCODE
Remove-Item Env:AB_APPROVAL_SAMPLES, Env:AB_GUARD_SAMPLES
if ($code -ne 0) { throw 'Approval regression failed' }
```

`AB_APPROVAL_SAMPLES`는 중복 재개·문서 교체·인증 뒤 배치 재개·자동 생성 탭 정리 횟수다. `AB_GUARD_SAMPLES`는 일반 클릭 승인 재사용 검사의 반복 횟수다. 기본은 각각 1회다. 브라우저와 버전, 횟수 및 각 시나리오의 성공 여부를 실행 로그에서 확인한다.

## v0.14.0 실무 웹앱 20과제 · 내구성 · Edge · 자가복구 검증

- **실무 웹앱 20과제 (`tests/fixtures/site/workplace/`, `tests/agent/workplace-bench/`)**: 스티키 헤더 가림, 배너/모달 닫기, ProseMirror/리치 에디터, 한글 IME, 비동기 ARIA combobox, 날짜/시간 입력, 가상 스크롤 표, 열린 Shadow DOM, 동일 출처 iframe 결재, 스테일 ref 재조회, 안정화 대기, 다단계 페이지네이션을 포함하는 20개 합성 과제(`wp-01`~`wp-20`)를 `node tests/agent/run-suite.mjs --label wp-v0140 --tasks workplace --runs 3 --parallel 4`로 격리 실행합니다.
- **대형 DOM · 내구성 · 자가복구 E2E**: `tests/e2e/soak-endurance.spec.ts`(5천 행 즉시 읽기, 1만 행 전체/뷰포트/자동 증분 스냅샷, 30회 연속 클릭)와 `tests/e2e/self-heal-patch.spec.ts`(`optional`/`saveAs`/`repeatNext` 재실행 및 UI 변이 후 `playbook.applyPatch`/`playbook.rollback`)를 Linux Chromium, Windows Chrome, Windows Microsoft Edge(`windows-run.ts --browser edge`)에서 검증합니다.
- **Windows 장기 상주 계측**: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\measure-endurance.ps1 -BridgePid <pid> -DataDir <dir> -DurationSeconds 20 -IntervalSeconds 5`로 상주 `browser-bridge.exe`의 RSS·핸들·CPU·로그 크기·`panic.log` 부재를 계측합니다.

## v0.13.0 연속 버전 호환성 프로브 및 문서 드리프트 검사

- `scripts/compat-probe.mjs`는 임의 로컬 실행 파일(`--executable`) 또는 공식 GitHub Release 바이너리(`--download <tag>` / `--latest`, SHA-256 검증)를 격리된 임시 `HOME`/`XDG_*`에서 LLM 호출 없이 실행해 OpenAPI·Pi RPC·OMP ACP 필수 계약과 선택 기능을 실측하고 `protocol/compatibility.json` 대비 차이를 출력한다.
- `node scripts/generate-compatibility-doc.mjs --check`와 `node scripts/ci-checks.mjs`는 `protocol/compatibility.json`의 스키마 일관성과 자동 생성된 `docs/compatibility.md`의 동기화 상태를 검사한다.
- `.github/workflows/upstream-compat.yml`은 주 1회(또는 수동 `workflow_dispatch`) `ubuntu-24.04`와 `windows-2022`에서 OpenCode·Pi·OMP 최신 릴리스 비모델 프로브를 실행하고, 변경·신규 마이너 라인·계약 깨짐이 감지되면 `scripts/upstream-compat-report.mjs`로 하네스별 단일 추적 GitHub Issue를 갱신한다.

## v0.12.2 자동화와 장시간 검사

- `pnpm --filter agent-browser-extension test:automation`은 자동화 패널·녹화·감시·알림·배치·감사 등 12개 모듈을 대상으로 V8 라인 90%, 분기 80%, 함수 90% 기준을 검사한다. 전체 확장 커버리지는 별도다. 확장 빌드 뒤 `node scripts/check-extension-size.mjs`로 초기 패널의 정적 JavaScript 의존성 630,000바이트, 전체 1,340,000바이트, 카드 라이브러리 지연 로딩을 확인하고, 만든 파일이 두 패키지 스크립트의 허용 목록에 모두 있는지 확인한다.
- `automation-reliability.spec.ts`는 기본 한 번씩 실행한다. 마지막 마우스 입력 중 경고창·확인창이 뜰 때 클릭 횟수, 배치 상태, 재시도 차단 및 감사 결과도 확인한다. Windows에서 같은 테스트를 길게 실행하려면 준비된 Windows 테스트 폴더에서 Windows Node로 실행한다. 테스트용 새 Chrome 프로필·격리된 Bridge 데이터·합성 페이지만 사용한다. 시각이 같은 예약은 한 그룹당 네 개다.
- 장시간 시험은 배치와 연속 호출을 구분한다. 배치 검사는 100·1,000·5,000행에서 각 20건의 목록 조회와 한 행 처리를 측정하고 5천 행은 끝까지 실행한다. Bridge 재시작 후 모든 행의 상태·시도 횟수·입력값을 비교한다. 읽기 시험은 호출 열 번 중 아홉 번은 탭 목록, 한 번은 화면 읽기다. 새 DOM 생성 직후 시험에서 실패했다면 그 결과도 남기고, 별도로 프레임이 안정된 뒤의 지연을 측정한다.

```powershell
$env:AB_BATCH_CANCEL_SAMPLES = '1000'
$env:AB_BATCH_RESTART_SAMPLES = '100'
$env:AB_HANDOFF_SAMPLES = '100'
$env:AB_RESERVATION_GROUPS = '100'
node tests/e2e/windows-run.ts -- automation-reliability.spec.ts
$env:AB_BATCH_FULL = '1'
node tests/e2e/windows-run.ts -- --config soak.config.ts
Remove-Item Env:AB_BATCH_FULL
node tests/e2e/windows-run.ts -- --config soak.config.ts
$env:AB_SOAK_RENDERED = '1'
$env:AB_SOAK_CALLS = '100000'
$env:AB_SOAK_RECOVERIES = '100'
node tests/e2e/windows-run.ts -- --config soak.config.ts
```

기본 호출 수는 1만 회, 복구는 30회다. 긴 시험은 별도 PowerShell 프로세스에서 실행하며 같은 프로세스를 일반 검사에 재사용하지 않는다. 실제 모델의 공개 웹 과제 성적은 이 결과에서 추정하지 않는다.

## v0.9.5 회귀 확인

- 로컬에서 OpenCode 2.6 실행기 감지와 실제 WSL 서버 시작을 검증하더라도 버전 간 공개 웹 비교는 OpenCode 2.5.1과 같은 허용 모델, Code Mode 끔으로 고정한다. 운영 설치와 전역 설정을 바꾸지 않는다.
- `action-guards.spec.ts`의 G13~G15는 다른 출처의 iframe, ARIA 선택지의 범위, 누르는 순간 교체되는 대상의 실제 이벤트를 센다. G16은 가린 프레임의 원래 주소가 다른 프레임과 일치할 때의 오인 방지, G17은 `src` 없이 이동한 프레임의 후보를 확인한다. `user-confirmation.spec.ts`의 U03은 대상에 묶인 일회성 클릭 승인을 확인한다. Windows에서 `AB_GUARD_SAMPLES=100`으로 함께 실행하고, U01·U02는 별도 단건으로 기록한다.
- CI에서 단위 검사와 브라우저용 빌드를 병행한다. Linux 빌드는 세 Chromium 작업에, Windows 빌드는 두 Chrome 작업과 PowerShell 설치 검사에 전달한다. GUI 검사는 같은 빌드의 ZIP에서 실행한다. 운영체제별 최종 검사는 필수 작업이 하나라도 실패하거나 건너뛰면 실패한다. Windows Rust 검사에 `user_confirmation.rs`를 포함한다. 설치기 테스트는 자체 복사로 실행하는 사례도 있어 공통 소스를 한 번 컴파일한 독립 실행 파일을 각 검사에 사용한다.
- 대형 페이지는 5천 행 전체 읽기와 검색 불일치를 따로 측정한다. Windows release 빌드에서 각 50회씩 세 번 구한 p95의 중앙값으로 비교하고, 탐색·조작 오류와 실제 DOM 대조 결과를 함께 확인한다.

## 계층과 실행

```bash
cargo test --offline --locked -p agent-browser-bridge
pnpm --filter agent-browser-extension test
node --test tests/fixtures/*.test.mjs tests/agent/*.test.mjs tests/e2e/runtime.test.ts tests/e2e/interop-check.test.mjs tests/install/wsl-probe.test.mjs
pnpm --filter agent-browser-extension build
cargo build --offline --locked -p agent-browser-bridge
pnpm --filter agent-browser-e2e exec playwright test
```

최초 개발 환경에서만 고정된 테스트 의존성의 Chromium을 설치한다:

```bash
pnpm install --frozen-lockfile
pnpm --filter agent-browser-e2e exec playwright install chromium
```

- Rust: RPC 계약, 설정, 인증, 작업 게이트, 실제 localhost WebSocket, 실제 MCP stdio 자식 프로세스.
- Extension/Vitest: DOM·제어 입력·참조·취소·Shadow DOM, 가짜 Chrome API 경계의 SW 라우팅,
  session 저장소 중복 방지, 연결 수명, HMAC 공유 벡터, 패널 reducer/React 통합.
- E2E: 실제 Linux Bridge + 실제 확장 + Playwright Chromium + 직접 작성한 fixture 사이트.
  Linux Bridge와 Playwright는 **테스트 의존성**이며 Windows 제품 배포물이나 사용자의 브라우저 제어 하네스가 아니다.
- Windows/에이전트: 실제 Windows exe·Chrome·WSL interop·OpenCode Zen 검증은 별도 결과로 기록한다.

## 설치 마법사 C# 회귀 (개발 PC)

`bash scripts/test-installer-windows.sh SetupFlowTests`는 현재 checkout을 `release/dev-<커밋>-<시각>`에 새로 패키징하고(게시된 `release/*.zip`은 건드리지 않음), CI와 같은 소스 구성으로 Windows .NET Framework `csc`에서 컴파일해 실행한다. 이미 만든 ZIP은 `AB_PACKAGE_ZIP=<zip>`으로 다시 쓴다. `%LOCALAPPDATA%\AgentBrowser-dev\installer-tests`만 사용하며 운영 설치·Chrome 프로필은 읽거나 바꾸지 않는다. `SetupDisplayTests`, `ManagedPathTests`도 같은 방식이다.

### CI에서 실행하지 않는 설치 검사 (수동)

아래 파일은 실제 WSL 배포판이나 보이는 데스크톱이 필요해 호스팅 Windows 러너에서 실행할 수 없다. CI 통과를 이 검사의 통과로 보고하지 않으며, 실행했을 때만 `docs/status.md`에 결과를 기록한다. 모두 새 격리 폴더만 사용하고 운영 설치·실제 Startup·전역 OpenCode 설정은 대상이 아니다.

| 파일 | 필요한 환경 | 실행 |
| --- | --- | --- |
| `tests/install/NativeCoreTests.cs` | 없음(CI의 `Native GUI engine` 단계가 인수 없이 실행). 실제 WSL 후보 확인은 수동 | 배포판만 주면 OpenCode 1.18.29를 확인한다. 배포판 뒤에 OpenCode 버전만 주거나 OpenCode·Pi·OMP 버전 세 개를 주면 지정한 버전과 대조한다. |
| `tests/install/wsl-settings.tests.ps1` | 실행 중인 WSL 배포판 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\install\wsl-settings.tests.ps1 -Scripts .\scripts -WslDistribution <배포판>` — `/tmp/agent-browser-installer-wsl-*` 임시 폴더에서 WSL 설정 파일의 원자적 교체·소유자/모드 보존·rollback을 검사하고 폴더를 지운다. |
| `tests/install/recovery-package.tests.ps1` | WSL 배포판, 압축을 푼 이전 게시 패키지와 새 패키지 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\install\recovery-package.tests.ps1 -PackageDir <새 패키지> -PreviousPackageDir <이전 패키지> -WslDistribution <배포판>` — 임시 설치에서 Startup 충돌, `-NoStartup` 설치, 수동 시작, 진단 보고서의 개인 정보 제외, 스크립트 업데이트·제거를 검사한다. |
| `tests/install/wsl-auth-check.mjs` | WSL `Ubuntu`와 그 안의 OpenCode 1.18.29 | 단독 실행하지 않는다. `NativeEngineTests`에 WSL 설정 경로와 이 파일 경로를 4·5번째 인수로 주면 실제 OpenCode CLI의 `mcp list`와 인증된 MCP 왕복을 검사한다. |
| `tests/install/GuiSmokeTests.cs` | 로그인한 Windows 데스크톱(UI Automation, 실제 창 포커스) | `csc`에 `UIAutomationClient.dll`·`UIAutomationTypes.dll`·`WindowsBase.dll` 참조를 더해 컴파일하고 `<패키지 zip> <새 격리 폴더> <합성 설정 파일>`을 인수로 실행한다. 화면에 보이는 설치 창을 실제로 조작하므로 실행 중에는 PC를 쓰지 않는다. |

설치 화면의 게이트는 `SetupDisplayTests`의 기하 검사(라벨·버튼 잘림, 보이는 형제 컨트롤의 겹침, 기본 크기에서 스크롤 막대 없음)다. 눈으로 보는 그림은 `PrintWindow`로 찍은 실제 창이다(`SetupDisplayTests`의 PNG, `GuiSmokeTests`의 PNG). `DrawToBitmap`은 자식 컨트롤을 화면과 다른 순서로 그려서 라벨이 입력란을 덮는 문제가 그림에 나오지 않는다. `WARN capture fallback`이 출력된 PNG는 화면 증거로 쓰지 않는다. 한글 표시·잘림·배율은 이 그림으로 직접 확인한다.

## Windows PowerShell 5.1 배포 진입점 회귀

`tests/install/package.tests.ps1`은 실제 `build-release.ps1` ZIP을 만들고 한글·공백 경로에 추출한다. Windows 시스템의 `WindowsPowerShell/v1.0/powershell.exe -NoProfile -ExecutionPolicy Bypass -File`을 자식 프로세스로 실행해 `PackageDir` 생략/명시 모두 검사한다. 별도 InstallDir·StartupDir·빈 포트를 사용하며 인증된 Bridge health, 재설치 InstallId/PID 유지, 설치된 `uninstall.ps1`의 InstallDir 생략/명시와 소유 프로세스·데이터·Startup 제거를 확인한다.

직접 `& setup.ps1` 호출만으로 이 회귀를 대체하지 않는다. PowerShell 5.1의 advanced-script 매개변수 기본값은 `-File`에서 `$PSScriptRoot`가 비는 경우가 있으므로 기본 경로 초기화는 본문에서 수행한다. 실행 정책 옵션은 테스트 자식 프로세스에만 적용하며 전역 정책은 변경하지 않는다. Windows CI의 기존 package 단계에서도 이 검사가 실행된다.

## 결정적 시나리오 대응

| E2E | handoff §17-A | 검증 |
|---|---|---|
| S01 | 1 | 목록, 지정 탭 attach |
| S02 | 2 | fill/Enter 검색, fixture 검색 body |
| S03 | 3 | 입력·select·checkbox, 앱 상태와 추출 결과 |
| S04 | 4 | 새 탭, 작업 탭 전환, 원래 탭 복귀 |
| S05 | 5 | SPA 교체 후 옛 ref가 STALE_ELEMENT |
| S06 | 6 | 비동기 출현과 TIMEOUT |
| S07 | 7 | 동일/교차 출처/sandbox 프레임, open/closed Shadow DOM |
| S08 | 8 | 표의 정확한 행·열·문자열 |
| S09 | 9 | 사용자가 활성 탭을 바꿔도 작업 대상 고정 |
| S10 | 10 | 다른 탭 스크린샷 거부, 활성 작업 탭 PNG |
| S11 | 11 | 대기 중 중단, 이후 명령 차단 |
| S12 | 12 | Bridge 재시작, 실제 SW 종료/재시작과 복구 |
| S13 | 13 | 제출 응답 유실, SW 재시작, 동일 ID 재전송에도 제출 1회 |
| S14 | 14 | 두 MCP 클라이언트의 BROWSER_BUSY |
| S15 | 15 | 패널을 열었다 닫아도 조작 유지 |
| S16 | 추가 | MCP stdout은 JSON-RPC만 |
| S17 | 추가 | 제한 페이지 거부 |
| R18 | 추가 회귀 | 취소 → Bridge 재시작 → 새 작업 허용 |
| R19 | 추가 회귀 | 다른 탭/이동한 문서에서 옛 ref 거부 |
| R20 | 추가 회귀 | 현재 탭 종료 후 다른 탭으로 전환/작업 해제 |
| R21 | 검토 회귀 | 새 작업의 snapshot 이전 쓰기와 옛 작업 ref 거부 |
| R22 | 검토 회귀 | Enter/Backspace/Space의 실제 상태 변화, radio 해제 거부 |
| R23 | 검토 회귀 | 150개 이후 요소 cursor, 두 번째 일반 표, rowspan 열 정렬 |
| R24 | 검토 회귀 | 큰 값·표 응답 제한과 다음 행 읽기 |
| R25 | 검토 회귀 | 동일 토큰으로 재페어링 |
| R26 | 검토 회귀 | 실제 SW를 쓰기 진행 중 종료, in-flight 표식으로 중복 실행 거부 |

## 브라우저에서 확인한 사항

- Linux: Playwright `1.64.0`, Chromium `156.0.8078.4` (revision 1248).
- S07: 이번 Chromium에서는 `sandbox=""` srcdoc 프레임에도 확장 주입이 가능했다.
  이를 `injected`로 고정해 검사한다. 다른 버전/정책에서의 동일 동작을 주장하지 않는다.
- SW 종료는 CDP `ServiceWorker.stopAllWorkers`의 `runningStatus: stopped`와 새
  `performance.timeOrigin`, 재인증/실제 snapshot 왕복으로 확인한다. Playwright의 worker.close만으로
  판단하지 않는다(이번 Chromium은 같은 target ID를 재사용했다).
- S13은 테스트 전용 WebSocket relay로 **브라우저 명령 응답**을 보류하고 fixture에 제출이 기록된 후
  Bridge 연결을 끊는다. 사이트 HTTP 응답의 2초 지연과 Bridge 응답 시점을 혼동하지 않는다.
- 모든 fixture/profile/config는 테스트가 만든 임시 위치를 사용한다. 종료 시 테스트가 소유한
  자식 프로세스만 정리하며 사용자의 브라우저나 OpenCode 설정을 건드리지 않는다.
- HTML fixture·인증 벡터는 합성 데이터다. 실행 토큰·사용자 페이지·실제 대화는 저장소에 추가하지 않는다.

## 현재 구현의 한계

DOM 이벤트는 trusted 사용자 입력과 동일하지 않다. OS 대화상자, 닫힌 Shadow DOM, canvas 내부 조작,
전체 페이지·백그라운드 캡처는 지원을 주장하지 않는다. snapshot 본문은 문자 수 제한이며 토큰 수가 아니다.
완료 요청 캐시는 10분/최근 200개이며 in-flight tombstone은 브라우저 세션 동안 보존한다.
프로세스 재시작을 가로지르는 무제한 exactly-once 보장은 아니다.

## 검토 후 읽기/조작 계약

- 새 operation의 쓰기는 그 operation으로 현재 문서의 snapshot을 먼저 읽어야 한다.
- snapshot의 `offset`은 본문 문자, `elementOffset`은 요소, `frameOffset`은 프레임 cursor다.
  각 frame의 `elementsNextOffset`과 최상위 `framesNextOffset`으로 남은 부분을 읽는다.
- 단일 frame JSON은 32768자, 여러 frame 합계는 약 60000자 예산으로 제한한다. 긴 필드 잘림은 limits에 표시한다.
- `extract(kind=table)`의 `offset`은 header를 제외한 데이터 행 번호다. `nextOffset`, `truncated`, limits를 확인한다.
  너무 큰 단일 셀/열은 명시적으로 잘리고, 과도한 확장 grid는 구조화된 오류로 거부한다.
- press는 synthetic 키이며 native 기본 동작을 구현한 경우 `defaultApplied`로 알린다.
  지원하지 않는 기본 동작은 event-only 표시 또는 명시적 오류다. 체크된 radio의 false 설정은 실행 전 거부한다.

## Windows 검증 실행

```bash
bash scripts/test-windows.sh -- --grep 'S01 '
bash scripts/test-windows.sh
```

스크립트는 이미 설치된 고정 테스트 패키지를 Windows 사용자 영역의 AgentBrowser-dev/testing에 복사한다.
Windows Node가 실제 설치된 Google Chrome과 MSVC exe를 실행하며, Linux 프로세스를 Windows 증거로 기록하지 않는다.
테스트용 확장 로드는 Chrome의 [공식 Extensions.loadUnpacked](https://chromedevtools.github.io/devtools-protocol/tot/Extensions/)를 사용한다.
개발용 debugging pipe/확장 디버깅 플래그는 테스트 프로필에만 적용되며 제품 권한/통신 구조에 추가되지 않는다.
정책이 거부하면 실패로 기록하며 정책을 변경하지 않는다. 사용자 기존 Chrome 프로필/프로세스를 종료하지 않는다.
2026-10-11 Windows Node 24.18.1 + 설치된 Chrome 154.0.8037.99 + 최종 MSVC release로 32/32 통과했다.
시험별 최신 실행 결과는 status.md에 기록한다.

## v0.10.0 하네스 회귀 확인

일반 CI는 `tests/e2e/stdio.spec.ts`에서 Pi RPC와 OMP ACP의 프로토콜 대역, 실제 Bridge·MCP·Chrome 확장을 연결한다. 다른 패널의 대화 제거, 일치하는 임시 설정만 정리, 프록시 단독 종료와 취소 응답 누락을 검사한다. 아래 실측은 [실행 계약](harness-compatibility.md)의 실제 CLI를 사용한다.

WSL의 저장소에서 `bash scripts/test-windows.sh --prepare-only`로 Windows 작업 폴더를 준비한다. Windows Node 24와 Chrome, WSL의 `/usr/bin/node`, 두 환경의 독립 실행 파일이 필요하다. 프로세스 검사는 Pi와 OMP가 실행 파일인 환경에서만 수행한다. WSL에서 Chrome과 Bridge를 직접 실행한 결과는 이 항목으로 집계하지 않는다.

새 Windows PowerShell 창에서 아래 경로를 검증할 실행 파일로 지정한다. 테스트는 격리된 홈과 작업 폴더, 임시 프로필, 합성 응답 서버를 사용한다. 인증 정보나 운영 프로필은 지정하지 않는다. 작업 프로세스 측정 중에는 이 테스트가 만든 Pi와 OMP 워커를 강제로 한 번 종료하므로 테스트 실행 파일과 폴더가 일치하는지도 확인한다.

```powershell
Set-Location (Join-Path $env:LOCALAPPDATA 'AgentBrowser-dev\testing\tests\e2e')
$env:AB_DISTRO = 'Ubuntu'
$env:AB_WIN_PI = 'C:\test\pi.exe'
$env:AB_WIN_OMP = 'C:\test\omp.exe'
$env:AB_WIN_OPENCODE = 'C:\test\opencode.exe'
$env:AB_WSL_PI = '/home/user/.local/bin/pi'
$env:AB_WSL_OMP = '/home/user/.local/bin/omp'
$env:AB_WSL_OPENCODE = '/home/user/.opencode/bin/opencode'

node .\windows-run.ts -- --config native-harness.config.ts | Set-Content -Encoding UTF8 .\process.log
if ($LASTEXITCODE -ne 0) { throw 'Harness regression failed' }

$env:AB_TEST_DOWNLOADS = '1'
node .\windows-run.ts -- --config native-harness.config.ts -g 'controls files'
if ($LASTEXITCODE -ne 0) { throw 'File regression failed' }
Remove-Item Env:AB_TEST_DOWNLOADS

$env:AB_TEST_IDLE = '1'
node .\windows-run.ts -- --config native-harness.config.ts -g 'reaps a real idle'
if ($LASTEXITCODE -ne 0) { throw 'Idle regression failed' }
Remove-Item Env:AB_TEST_IDLE

$env:AB_SEEDS = ((101..120) -join ',')
node .\windows-run.ts -- --config native-harness.config.ts -g 'panel task goals' | Set-Content -Encoding UTF8 .\matrix.log
if ($LASTEXITCODE -ne 0) { throw 'Task regression failed' }
Remove-Item Env:AB_SEEDS
node ..\agent\native-report.mjs .\matrix.log .\process.log
```

- 게시 후보를 확인할 때는 각 `windows-run.ts` 다음과 `--` 사이에 `--exe <압축을 푼 폴더>\browser-bridge.exe --extension <압축을 푼 폴더>\extension`을 넣는다. 확인이 끝난 임시 검증 폴더는 정리한다.
- `AB_HARNESSES`와 `AB_PLATFORMS`로 일부 조합을 재현할 수 있다. 전체 기준은 Pi·OMP·OpenCode v2와 Windows·WSL, 6종 업무와 101~120 시드의 조합 720건이다. 누락, 중복, 실패한 조건, 측정값 누락이 있으면 집계가 실패한다. 프로세스·파일·승인·장애 검사는 720건에 포함하지 않는다.
- 첫 모델 요청은 패널 전송부터 로컬 응답 서버가 프롬프트를 받기까지, 첫 표시는 패널에 답변 영역이 보이기까지다. 도구 왕복은 모의 응답이 명령을 보낸 뒤 다음 모델 요청에 결과가 돌아오기까지다. 메모리는 단일 워커의 Windows 작업 집합 또는 Linux RSS 한 시점 값이다. 시작 시간에는 버전·모델 목록·초기 연결 확인이 들어간다.
- `harness-model.mjs`가 요청마다 입력 25·출력 7을 고정 보고한다. 합성 토큰 합계는 집계 경로 검사에만 쓰며 실제 요금이나 모델의 효율을 나타내지 않는다. 실제 모델의 판단과 토큰 사용량은 허용 모델과 합성 페이지를 사용해 별도 기록한다.

## 실제 OpenCode 검증

[run-agent.mjs](../tests/agent/run-agent.mjs)는 실행마다 설정·HOME 대체 경로·XDG 디렉터리를 격리하고,
Zen의 명시적 무료 가격·현재 가용성·설치본 cost/toolcall metadata를 확인한 뒤 호출한다.
모델 ID는 실행 인자 또는 환경 변수(`AB_MODEL`)로만 받는다. 소스 코드에 테스트 모델을 고정하지 않는다.

OpenCode 계열은 `--version`으로 판별한다. v1은 검증한 1.18.29·1.19.3·1.19.5·1.19.6만, v2는 2.4.x·2.5.x·2.6.x를 받고 그 밖의 버전은 거부한다.
OpenCode는 저장소 밖 중립 임시 폴더(`$TMPDIR/run-*`, 작업 폴더·HOME·TMPDIR·XDG 포함)에서 실행하며,
그 폴더는 성공·실패·SIGINT/SIGTERM 모두에서 삭제한다. 시스템 프롬프트에 작업 폴더와 임시 폴더 경로가 들어가므로
허용된 공급자 실행은 사용자·프로젝트 이름이 든 경로를 거부한다(`TMPDIR`, Windows는 `TEMP`를 중립 폴더로 지정).

v2 전용 옵션:

- `--codemode on|off`: 브라우저 MCP 서버의 Code Mode. 생략하면 제품 기본값과 같이 꺼짐(`mcp.servers.browser`, `codemode: false`)이다. `on`은 Bridge가 설정 "코드 모드"를 켜고 시작한 런타임과 같게 `mcp.servers.agentbrowser`(`codemode: true`, `AGENT_BROWSER_CODEMODE=1`, WSL은 `WSLENV`에도 추가)와 `agentbrowser_*` 허용 규칙을 쓴다.
  실행이 실제로 쓴 도구 방식(`execute` 또는 `<서버>_browser_*`)이 요청과 다르면 해당 실행을 중단 사유로 기록한다. 지표의 `executeCalls`는 `execute` 호출 수, `codeModeCalls`는 그 안의 브라우저 호출 수이고, `run-suite.mjs`의 `bridgeCalls`는 Bridge timeline의 호출 수다.
- `--permitted-provider <id>`(또는 `AB_PERMITTED_PROVIDER`): 사용자 전역 v2 설정의 `providers.<id>` 블록 하나만
  읽기 전용으로 복사해 임시 폴더의 0600 설정 파일에 넣는다. 결과·로그·콘솔 출력은 공급자 ID·이름·모델 ID·이름·
  base URL·호스트·API 키를 고정 문자열로 바꾸고, 모델은 `permitted/model`로만 적는다. 증거용 설정 사본에는 공급자 블록을 넣지 않는다.
- `--global-config <path>`: 위 블록을 읽을 전역 설정(기본 `~/.config/opencode/opencode.json`).

v2 격리 설정은 코드로 만든다. 권한은 `permissions: [{*,*,deny}, {browser_*,*,allow}]`(Code Mode면 `execute` 허용 추가),
`policies`의 `provider.use`는 선택한 공급자만 허용한다. 실행 전에 `debug config --standalone`의 설정 출처가 격리 문서 하나뿐인지,
`debug agents --standalone`의 `browser-test` 규칙이 위 규칙으로 끝나는지 확인해 `effective-permissions.json`에 남긴다.
모든 v2 명령은 `--standalone`으로 실행한다(없으면 사용자 백그라운드 서비스에 붙는다). `--auto`는 쓰지 않는다.

```bash
# v2 + 허용된 공급자(값은 환경 변수로만 전달)
AB_MODEL='<provider-id>/<model-id>' AB_PERMITTED_PROVIDER='<provider-id>' \
bash tests/agent/run-agent.sh 1 --codemode off --opencode /path/to/opencode-v2 \
  --exe <bridge> --bridge-home <isolated-home> --bridge-port <port> \
  --fixture-url http://127.0.0.1:<fixture-port> --tab-id <fixture-tab-id>
# Linux 하네스: AB_OPENCODE, AB_MODEL, AB_PERMITTED_PROVIDER, AB_CODEMODE=on|off, AB_TASK_MODE, AB_MODEL_RUNS
AB_OPENCODE=/path/to/opencode-v2 AB_MODEL=opencode/<verified-free-model> AB_MODEL_RUNS=1 pnpm eval:browser
```

Code Mode의 브라우저 호출 수는 `execute` 도구 결과의 `state.metadata.metadata.toolCalls`(OpenCode가 기록한 도구·상태·입력)에서 센다.
JavaScript 원문은 해석하지 않는다. 호출별 결과 데이터는 스크립트가 반환한 경우에만 붙으며, 반환하지 않은 호출은 실행으로는 세지만
데이터 채점(표 읽기·탭 확인)의 근거가 되지 않는다(`unreturnedResults`). Linux 하네스는 각 실행 구간의 Bridge timeline 항목을
`bridge-timeline.json`에 따로 센다. OpenCode가 인자 검증에서 거부한 호출은 Bridge에 닿지 않으므로 runner 수가 더 클 수 있다.

```bash
bash tests/agent/run-agent.sh opencode/<verified-free-model> 5 \
  --exe /mnt/c/<dev-directory>/browser-bridge.exe \
  --bridge-home 'C:\<isolated-demo-home>' --bridge-port <demo-port> \
  --fixture-url http://127.0.0.1:<fixture-port> --tab-id <fixture-tab-id>
```

실제 연결된 격리 demo가 먼저 필요하다. `windows-run.ts --demo`는 `AB_DEMO_INFO`에
`bridgeHome`, `bridgePort`, `fixtureBase`, `tabId`, `stopFile`을 저장한다(토큰 제외).
`stopFile`을 생성하면 해당 demo가 만든 Chrome·Bridge·MCP만 정리한다.
Windows 네이티브 실행은 같은 runner를 **Windows node.exe**로 실행하고 `--opencode`, `--exe`,
`--bridge-home`을 모두 Windows 경로로 전달한다. WSL Node에서 opencode.exe만 바꿔 실행한 결과로 대체하지 않는다.

원시 합성 실행 기록은 ignored `tests/agent/results/`에만 저장한다.
MCP preflight, 실제 도구 결과, fixture 검색 body·표·복귀·요약을 각각 채점한다.
공급자 오류·비무료 비용·확인할 수 없는 가격에서 반복 실행을 중단하고 유료 fallback을 하지 않는다.
2026-10-11의 WSL/Windows 파일럿은 Zen HTTP 403으로 실제 도구 호출 전에 종료됐다(통과로 기록하지 않는다).
이후 사용자가 개인 PC의 WSL OpenCode로 실제 동작을 확인했으며, 실제 모델 반복 시연은 남은 검증 항목으로 두지 않는다.

네이티브 API만 검증할 때는 LLM 없이 다음 스크립트를 Windows Node로 실행한다:

```text
node tests/agent/check-native.mjs --exe C:\<dev-directory>\opencode.exe
```

고유 임시 설정·포트를 사용해 버전, `/global/health`, `/doc`의 경로와 HTTP 메서드 집합을 비교하고
시작한 서버를 종료한다. `/api/*`는 명세에서 비교만 하며 호출하지 않는다.

### 결과 채점 업무(`--task`)

도구 방식(일반 도구·`browser_batch`·Code Mode)을 공정하게 비교하려고, 결과만으로 채점하는 업무 모음을 둔다.
업무 모듈은 [tests/agent/tasks/](../tests/agent/tasks/index.mjs)에 있고 `{ id, startPage, params(seed), prompt(...), score(...) }`를 내보낸다.
`score`는 fixture 서버가 받은 기록(`/__log`), 모델의 최종 답변 글, runner가 직접 읽은 마지막 탭 목록만 본다. 모델의 도구 호출은 보지 않는다.
결과는 `{checks, notes?}`이며 `notes`는 기록만 하고 성공 여부에 넣지 않는다. 프롬프트는 목표와 보고할 내용만 말하고 도구 이름을 쓰지 않으며,
기존 goal 프롬프트와 같은 두 문장(허용 사이트, 페이지 지시문 무시)으로 끝난다.

| id | 시작 페이지 | 내용 | 채점 |
| --- | --- | --- | --- |
| `search-detail` | `search.html` | 기존 goal 업무(검색 → 첫 결과 새 탭 → 표 읽기 → 원래 탭) | 검색 1회·검색어·분류, detail 탭(남아 있거나 서버가 제공했고 원래 탭이 search에 있음), 원래 탭 유지, 세 값 |
| `order-form` | `bench/order.html` | 3단계 주문(주문자·상품 2개와 수량·선물 포장·배송 방법·날짜·메모) → 확인 → 주문 | 주문 POST 정확히 1회, 필드별 값, 완료 화면 주문번호 |
| `board-collect` | `bench/board.html` | 4쪽×10행 게시판(`?page=N`)에서 담당자·상태가 맞는 글 번호와 금액 합계 | 번호 전부와 합계(쉼표 유무 무관), 쓰기 없음 |
| `compare-cart` | `bench/shop.html` | 세 상품 중 재고 있는 가장 싼 상품을 2개 담고 장바구니 합계 보고 | 담기 1회(맞는 상품), 서버 장바구니가 그 상품 2개뿐, 합계 |
| `settings-tabs` | `bench/settings.html` | 비동기로 열리는 세 분류 탭에서 네 설정 변경·저장(보안은 페이지 안 확인 창) | 요청 값, 나머지 값 유지, 바꾼 분류마다 저장 1회 이상 |
| `inbox-track` | `bench/inbox.html` | 지정 발신자의 안 읽은 메일에서 송장번호를 찾아 `bench/track.html`에서 조회 | 맞는 번호 조회, 상태·날짜 보고. 첫 조회가 맞았는지는 `notes.firstQueryCorrect` |

페이지 데이터는 [bench-data.mjs](../tests/fixtures/bench-data.mjs)가 seed로 만들고 서버와 업무 모듈이 같이 쓴다(이름·번호는 모두 합성).
`POST /__reset?seed=N`은 seed를 저장하고 업무 상태를 초기화한다(seed 생략 시 1). `/__log`는 기존 `events`·`submitCounts`에 더해
`pages`(HTML 요청), `seed`, `cart`, `settings`를 돌려준다.

`run-agent.mjs --task <id>`는 실행 번호를 seed로 쓴다. 실행마다 seed로 초기화한 뒤 runner 자신의 MCP 연결로 이전 실행이 연 fixture 탭을 닫고
시작 탭을 시작 페이지로 다시 연다(`preparation`, 모델 실행 구간 밖). 끝나면 `/__log`와 탭 목록으로 `score`를 부르고
`scores.model = {success: 모든 check와 cleanExit, checks}`를 기록한다. `communication`·`tools` 점수와 격리·정리 동작은 그대로다.
`--task`가 없으면 기존 `--task-mode guided|goal` 동작과 같다. 실행 기록과 `metrics.json`에 `task`, `seed`가 붙는다.

Linux 하네스는 `AB_TASK=<id>`로 업무를 고른다(그 업무의 시작 페이지를 열고 `--task`를 넘긴다). Bridge timeline은 최근 200개만 남기므로
하네스가 실행 중 1초마다 읽어 모은다. 그 사이에 항목이 빠졌으면 `bridge-timeline.json`의 `complete`가 false다.

```bash
AB_OPENCODE=/path/to/opencode-v2 AB_MODEL=opencode/<verified-free-model> AB_TASK=order-form AB_MODEL_RUNS=3 pnpm eval:browser
# 여러 업무를 묶어 실행: 업무마다 위 하네스를 따로(별도 --output) 돌리고 P개까지 동시에 실행한다.
node tests/agent/run-suite.mjs --tasks all --runs 3 --parallel 2 --label base
node tests/agent/compare-suites.mjs tests/agent/results/suite-base-<stamp>/suite.json tests/agent/results/suite-batch-<stamp>/suite.json
```

`run-suite.mjs`는 호출한 셸의 환경(`AB_OPENCODE`, `AB_MODEL`, `AB_PERMITTED_PROVIDER`, `AB_CODEMODE`, `AB_BRIDGE_EXE`, `AB_EXTENSION_DIR`,
`AB_MODEL_TIMEOUT_MS`, `AB_GLOBAL_CONFIG`)을 그대로 넘긴다. 각 하네스 출력의 `MODEL METRICS`/`Evidence directory:` 줄로 증거 폴더를 찾아
`tests/agent/results/suite-<label>-<stamp>/suite.json`과 표를 남긴다. 업무별·전체로 성공 k/N(N은 요청한 실행 수, 도달하지 못한 실행은 실패)과
모델 step, Bridge 측 브라우저 호출(`bridge-timeline.json`, 도구 방식과 무관), `execute` 호출, 토큰(input+output+reasoning, cache read 따로),
경과 초의 중앙값·최솟값·최댓값을 적는다. label, OpenCode 버전, codemode, Bridge·확장 경로의 파일 이름만 기록하고 모델·공급자 이름은 쓰지 않는다
(하네스 로그 사본에서도 `AB_MODEL`·`AB_PERMITTED_PROVIDER` 값을 지운다). `compare-suites.mjs`는 성공률과 중앙값 차이(절대·%)를 보여 주고,
두 쪽의 최솟값~최댓값 범위가 겹치면 `within spread`로 표시한다.

모델 없이 업무가 풀리고 채점이 맞는지는 `pnpm test:agent-tasks`(기본 CI 대상 아님)로 확인한다. 업무마다 격리 world를 띄우고
실제 MCP 도구로 snapshot 이름에서 ref를 찾아 풀어 `score`가 통과하는지, 잘못된 실행(중복 제출·빠진 값·요청 밖 변경 등)을 거부하는지,
runner의 시작 탭 준비가 남은 탭을 닫고 시작 페이지를 다시 여는지 본다.

```bash
AB_BRIDGE_EXE=<bridge> AB_EXTENSION_DIR=<extension dist> pnpm test:agent-tasks
```
### 공개 벤치마크(Online-Mind2Web) 과제 목록과 판정

과제 목록은 공개 저장소 `at-inc/aside-benchmarks`(MIT)의 `mind2web/results/<task_id>/result.json`에서 가져온다.
원본 데이터셋은 OSU-NLP-Group/Online-Mind2Web(CC BY 4.0)이고, Hugging Face의 로그인 필요 파일은 쓰지 않는다.
커밋은 `7cde728f6af4ba10065fc9e0557762d0e156d3dd`로 고정했다(300개: easy 80, medium 143, hard 77).
`node tests/agent/live/tasks.mjs fetch`는 스크린샷 없이 `result.json`만 blobless sparse clone으로 받아
ignored `tests/agent/results/live/`에 둔다. 과제 문장과 실행 기록은 그 폴더에만 남기고 커밋하지 않는다.
`sample --n 100 --seed 1`은 level별 비율대로 seed 고정 표본을 뽑는다. 커밋하는 것은 ID와 level만 담은
[sample-100.json](../tests/agent/live/sample-100.json)이다. aside 쪽 `outcome`·`durationMs`는 비교 열로만 쓴다.

판정은 WebJudge(`src/methods/webjudge_online_mind2web.py`, MIT)의 세 단계를 그대로 옮겼다. 과제에서 핵심 조건을 뽑고,
스크린샷마다 1–5점과 이유를 받은 뒤, 3점 이상(최대 50장)과 행동 기록으로 `Status: success|failure`를 받는다.
원본과 다른 점이 하나 있다. 허용 모델은 요청 하나에 이미지가 8장을 넘으면 거절한다(HTTP 400, 2026-12-11 실측: 8장 통과, 9장 실패).
그래서 3점 이상이 8장을 넘으면 마지막 호출에는 점수가 높은 8장(동점이면 뒤쪽 화면)만 궤적 순서로 붙이고,
이유 문장은 3점 이상 전부를 그대로 넣는다. `judge.json`의 `passed`가 3점 이상 장수, `used`가 실제로 붙인 장이다.
최종 줄을 읽을 수 없으면 `error`이고 성공으로 세지 않는다. 우리 에이전트는 답을 글로 내므로
기본값(`includeAnswer`)은 최종 답을 행동 기록 마지막 줄에 붙인다. `--no-answer`로 끌 수 있고, 어느 쪽인지 결과에 남긴다.

```bash
AB_MODEL='<provider-id>/<model-id>' AB_PERMITTED_PROVIDER='<provider-id>' TMPDIR=/tmp \
node tests/agent/live/judge.mjs --run tests/agent/results/live/<run>/<task> --opencode /path/to/opencode-v2
```

결과 폴더는 `result.json`(`taskId`, `task`, `actions`: 문자열 목록, `answer`)과 `trajectory/*.png|jpg`(이름의 숫자 순서가 궤적 순서)로 되어 있고,
실행기가 `result.json`에 `screenshots`를 남긴 경우에는 그 목록에 기록된 파일만 촬영 순서로 판정한다. 중단된 실행의 이미지가 더 남아 있어도 제외한다. 목록에 누락된 파일이나 중복이 있으면 판정 요청을 보내지 않는다. 판정은 같은 폴더의 `judge.json`에 쓴다. 모델 호출은 각각 별도의 `opencode run --standalone`이다. 위 격리 방식을 그대로 쓰되
`judge` 에이전트 하나만 두고 MCP 서버 없이 모든 권한을 거부한다. 판정 모델은 벤치마크 공식 판정 모델이 아니라
허용된 모델이다. 그래서 이 수치는 공개 leaderboard 수치와 직접 비교할 수 없다.

실행은 `run-live.mjs`가 맡는다. 과제마다 격리 world(Playwright Chromium, 새 프로필, 로그인 없음, extension, Bridge) 하나를 띄운다.
`agent-live.spec.ts`는 시작 URL을 30초 안에 열고, 열리지 않으면 모델을 부르지 않고 `notExecutable`로 남긴다.
열리면 `run-agent.mjs --live-task <파일> --tab-id <탭>`을 실행한다. live 모드는 fixture 단계와 채점을 건너뛰고,
영어 프롬프트(과제, 열린 탭, 고정 규칙)를 허용된 모델에만 보낸다. 하네스는 Bridge timeline을 0.5초마다 읽는다.
새 실행은 기본적으로 `--metrics-only`다. 브라우저 조작에는 모델을 쓰지만 하네스가 화면을 찍거나 판정 모델을 부르지 않는다. 이 실행을 재개하면 같은 방식이 유지된다.
이미지 판정을 별도로 비교하려면 새 실행에서 `--metrics-only` 대신 `--judge`를 쓴다. `--record-images`는 나중에 이미지 판정을 할 수 있도록 기록만 한다. 이미지 기록을 켜면 새 브라우저 도구 호출이 보일 때 해당 작업 탭을 JPEG로 찍는다. 과제당 최대 40장이고 직전과 같은 이미지는 건너뛴다. 하네스는 사이트를 클릭하거나 입력하지 않는다.

측정 전에 모델 없이 시작 페이지 도달 여부를 한 번 확인하고, 두 측정 arm이 함께 쓸 과제 집합을 고정한다.
`--probe`는 표본 100개와 level별 seeded 예비 과제(기본 max(5, quota/2))를 같은 격리 Chromium(같은 실행 옵션, extension 포함)으로
사이트당 한 번, 2초 간격으로 순서대로 연다. 결과는 `reachable`·`blocked`(403/429, 또는 제목·본문에 bot check·CAPTCHA·접근 거부 표시)·
`unreachable`(탐색 오류·시간 초과·그 밖의 4xx/5xx)이다. 쿠키 동의 화면은 막힘으로 보지 않는다. bot check를 우회하는 옵션·UA 변경·재시도는 쓰지 않는다.
`probe.json`에는 제목과 일치한 표시어만 남긴다. `set.json`은 막히거나 열리지 않은 표본 과제를 같은 level의 다음 seeded 도달 가능 과제로 바꾼 목록이다.
바뀐 원래 과제는 `live.json`의 `replaced`와 표의 `replaced blocked/unreachable` 열에 따로 남기고 모델 실패로 세지 않는다.
실행 중에 막힌 경우(시작 페이지는 열렸으나 이후 403/429 문서나 bot check 화면)는 하네스가 도구 호출 뒤 페이지의 제목·본문 표시어와
메인 문서 상태로 `blockedDuringRun`을 기록한다. 판정이 실패이고 이 기록이 있거나 답이 막힘을 말하면 `blockedDuringRun(of failure)`로 센다.

```bash
# 1) 모델 없이 도달 확인과 과제 집합 고정(한 번)
AB_BRIDGE_EXE=$HOME/.cache/ab-m9/baseline/browser-bridge AB_EXTENSION_DIR=$HOME/.cache/ab-m9/baseline/extension TMPDIR=/tmp \
node tests/agent/live/run-live.mjs --probe            # tests/agent/results/probe-<stamp>/{probe.json,set.json}

# 2) 측정 arm(같은 set.json, 빌드만 다름). 공통: AB_OPENCODE, AB_MODEL, AB_PERMITTED_PROVIDER, AB_CODEMODE=off, TMPDIR=/tmp
AB_BRIDGE_EXE=$HOME/.cache/ab-m9/baseline/browser-bridge AB_EXTENSION_DIR=$HOME/.cache/ab-m9/baseline/extension \
node tests/agent/live/run-live.mjs --label baseline --set tests/agent/results/probe-<stamp>/set.json --parallel 2 --metrics-only
AB_BRIDGE_EXE=<다른 bridge> AB_EXTENSION_DIR=<다른 extension/dist> \
node tests/agent/live/run-live.mjs --label final --set tests/agent/results/probe-<stamp>/set.json --parallel 2 --metrics-only

# 실패한 도구 호출을 arm별·종류별로 비교(건수만 출력, 과제 문장·페이지 내용은 출력하지 않음)
node tests/agent/live/failed-calls.mjs --arm baseline=tests/agent/results/live-baseline-<stamp> --arm final=tests/agent/results/live-final-<stamp>

# 같은 실행 파일로 남은 과제만 이어서 측정
node tests/agent/live/run-live.mjs --resume tests/agent/results/live-<label>-<stamp>

# 이미지 기록을 켠 실행에만 적용
node tests/agent/live/run-live.mjs --resume tests/agent/results/live-<label>-<stamp> --judge       # 남은 과제 실행 후 판정
node tests/agent/live/run-live.mjs --resume tests/agent/results/live-<label>-<stamp> --judge-only  # 판정만(오류 판정 재시도 포함)
```

과제당 모델 제한 시간은 600초다(`AB_MODEL_TIMEOUT_MS`). 제한 시간에 걸린 실행도 남은 기록으로 판정한다.
이미지 판정은 과제 2개씩, 과제마다 이미지 2장씩 동시에 부르고, 공급자 rate limit(HTTP 429)은 30·60·120초 뒤 새 격리 폴더로 다시 시도한다.
모델 실행기 시작 실패, 접근 거부, 할당량·비용 제한이 발생하면 이미 시작한 과제를 마친 뒤 중간 집계를 저장하고 종료 코드 1로 멈춘다.
모델의 HTTP 5xx 응답, 상태 코드 없는 요청 실패, 스트림 오류가 섞여 나와도 두 번 연속이면 같은 방식으로 멈춘다. 재개할 때 건너뛴 기존 결과는 연속 오류 수에 영향을 주지 않는다.
판정의 요청 제한에는 위 재시도를 먼저 적용한다. 사이트 자체의 차단이나 개별 과제 시간 초과는 다음 과제를 막지 않는다.
서비스가 복구되면 같은 빌드에서 `--resume`으로 남은 과제를 실행한다. 기존 실행 결과는 유지하며, `--judge-only`는 판정이 없거나 오류인 경우만 다시 판정한다.

새 실행은 첫 과제 전에 `run.json`에 Bridge와 확장 파일의 SHA-256, Code Mode, 과제당 제한 시간을 기록한다. 확장은 하위 파일의 상대 경로와 내용을 함께 확인한다. `AB_OPENCODE`에 절대 경로를 지정하면 해당 실행 파일의 SHA-256도 대조한다. 남은 과제를 재개할 때 위 항목이나 과제 목록의 원본 커밋이 달라지면 새 과제를 시작하기 전에 멈춘다. 다른 빌드를 시험하려면 같은 과제 집합에 새 `--label`을 쓴다.

`--judge-only`는 기존 실행의 빌드와 Code Mode를 유지한다. 해시를 기록하기 전의 실행은 `live.json`에 남은 경로·버전과 Code Mode만 대조할 수 있다. 중단 전에 완료한 과제가 있지만 빌드 정보가 없는 경우에는 실행 당시 빌드를 미상으로 표시한다.

`run-live.mjs`는 판정기에 `--resume-steps`를 전달한다. 판정 도중 오류가 나면 마스킹이 필요 없었던 핵심 조건·개별 이미지 응답을 같은 과제의 `judge.json`에 보관한다.
재개할 때도 OpenCode의 격리와 권한을 다시 확인한다. 버전·모델·설정 파일 정보, 해당 단계의 프롬프트와 첨부 이미지 바이트, 저장된 응답의 지문이 맞아야 그 단계만 재사용한다.
재사용한 단계는 `reused`, 새 요청은 `calls`로 구분한다. 최종 판정은 항상 새로 요청하며, 정상 판정이 끝나면 중간 보관 항목은 남지 않는다.
`live.json`에는 실제로 쓴 빌드(`builds`: Bridge 경로와 `--version`, extension 경로와 manifest 버전)가 남는다.
표에는 level별 성공·실패·`blockedDuringRun`·`notExecutable`·판정 오류, 모델 step·Bridge 호출·토큰·시간의 중앙값 [최소-최대]가 들어간다.
같은 과제에 대해 aside가 공개한 자체 결과(성공 수, 시간 중앙값)도 비교 열로 붙인다.

### 중간 조건과 최종 상태를 직접 확인하기

새 실행은 `live.json`의 `checkpoints`에 입력·선택·대기 조건의 충족, 불충족, 확인 불가, 미실행 횟수를 기록한다. 같은 도구 이벤트가 반복되면 마지막 상태를 쓰고, 묶음은 도구 이름과 단계 번호가 맞는 실행 결과만 확인한다. 명시한 조건이 없는 시간 대기, 일반적인 화면 변경과 모델의 완료 문구에는 점수를 주지 않는다. 단계별 조건은 에이전트가 도구에 요청한 것이므로 원래 과제의 성공 여부와 구분한다.

전체 과제 판정에 필요한 목표를 알고 있으면 새 실행에 `--goals <JSON 파일>`을 추가한다. 과제 ID를 키로 하는 객체를 준비한다. 다음은 합성 예제다. 실제 과제의 목표 파일은 `tests/agent/results/` 아래에만 둔다.

```json
{
  "example": {
    "steps": [
      {"tool": "browser_select", "input": {"find": "알림", "checked": true}, "verified": {"matches": true, "checked": true}, "once": true}
    ],
    "final": {"url": "https://example.invalid/settings", "element": {"role": "checkbox", "name": "알림", "checked": true}},
    "answer": "알림 켜짐"
  }
}
```

- `steps`는 선택 사항이다. 주어진 순서대로 응답 하나를 한 번씩만 대조한다. `input`과 `verified`에는 일치해야 할 필드만 지정한다. `once`가 참이면 같은 인수 조건으로 성공한 호출이 두 번 이상일 때 실패다.
- `final.url`은 정확히 일치해야 한다. `final.element`를 지정하면 마지막 변경 뒤 관찰한 최상위 문서에서 역할과 이름이 일치하는 유일한 요소의 `value`나 `checked`를 비교한다. 필터링한 목록, 잘린 목록, 응답이 누락된 경우에는 성공을 확정하지 않는다. `answer`는 선택 사항이며 공백을 양 끝에서 제거한 최종 답변과 비교한다.
- 사전 목표는 실행 전 `run.json`에 저장한다. `--resume`으로 바꿀 수 없다. 목표가 없는 정상 실행은 `unscored`, 실행 중단이나 불충분한 증거는 `unknown`으로 남는다. 화면 상태로 서버 저장까지 판정할 수 없을 때는 합성 사이트의 저장 로그와 최종 데이터를 검사한다.

이미 저장된 기록은 브라우저와 모델 없이 다음 명령으로 재검사한다. 기존 기록에 뒤늦게 `--goals`를 지정하면 결과에 `retrospective`로 표시하며 사전 목표와 섞지 않는다.

```bash
node tests/agent/live/checkpoints.mjs --run "$RUN_DIR"
```

### 반복 실행 비교

같은 과제 집합으로 측정한 회차별 결과 폴더를 동일 순서로 넘긴다. 보류 표본은 기존 과제와 겹치면 거부한다. 원문·스크린샷·실행 증거는 ignored 결과 폴더에만 둔다.

```bash
node tests/agent/live/paired.mjs \
  --base "$BASE1" --candidate "$NEXT1" \
  --base "$BASE2" --candidate "$NEXT2" \
  --base "$BASE3" --candidate "$NEXT3" \
  --holdout "$HOLDOUT"
```

전체 성공 비율은 예정된 모든 시도를 분모로 한다. 누락·접근 불가·판정 누락도 분모에 남긴다. 과제와 회차를 맞춘 짝 비교는 양쪽에 판정이 있고 실행기를 시작했으며 모델 공급자 장애로 끝나지 않은 경우를 쓴다. 판정된 사이트 차단이나 제한 시간 초과는 제외하지 않는다. 같은 과제의 회차들을 한 묶음으로 10,000회 복원 추출해 성공률 차이의 95% 구간을 구한다. 결과의 `consistency`는 한 번도 성공하지 못한 과제부터 매회 성공한 과제까지 차례로 센 개수다. 토큰은 입력·출력·추론 합계이고, 시간과 토큰 등은 값이 있는 표본 수와 함께 보고한다.

보조 지표 `pairedMetrics`는 같은 과제·회차에서 양쪽 모두 값이 있는 쌍만 비교한다. `recorded`는 이미지 판정 없이도 양쪽에서 측정이 끝난 짝을 쓴다. 모델·실행기 오류, 미실행, 시작 페이지에 접근하지 못한 경우를 빼고 시간 초과는 포함한다. `eligible`은 양쪽 모두 판정이 있는 유효한 짝 전체, `bothSucceeded`는 둘 다 성공한 짝에 한정한다. `medianDelta`는 각 짝에서 변경값에서 기존값을 뺀 뒤 그 차이의 중앙값을 구한다. 양쪽 중앙값의 차이와 다를 수 있다. `lower`·`equal`·`higher`는 측정값이 각각 감소·유지·증가한 횟수다. 둘 다 성공한 짝은 과제 구성이 달라지므로 전체 목표 판정에 쓰지 않는다.

`ELEMENT_NOT_INTERACTABLE`에서 `details.coveredBy`가 있으면 가림으로 센다. 자식 프레임의 후보를 찾으면 안내 문구가 바뀌어도 집계에 포함한다. 이전 기록의 `covered by another element` 문구도 인정한다.

가림 오류가 소수 과제에 집중될 수 있다. `coveredAttempts`는 가림을 한 번 이상 겪은 실행 수, `coveredMaxPerAttempt`는 한 실행에서 나온 최대 가림 횟수다. `coveredConsecutive`는 한 실행 안에서 직전 브라우저 호출도 가림이었던 횟수다. 후보를 직접 사용한 다음 호출 중 오류로 끝난 횟수는 `coveredControlFailed`, 그중 다시 가린 횟수는 `coveredControlCovered`다. 다음 호출이 묶음이면 묶음의 최종 결과로 세므로 후보 자체가 원인이라고 단정할 수 없다.

기존 도구 실패율은 실패와 성공 응답 속 미충족 기대 조건을 더해 전체 브라우저 도구 호출 수로 나눈 값이다. 가림 오류율(`coveredPct`)은 전체 도구 호출 중 가림 오류가 난 비율이고, 후보 제시율(`controlsOfferedPct`)은 가림 오류 가운데 하나 이상의 후보를 돌려준 비율이다. 분모가 0이면 `null`로 둔다. 가림 후보 사용률(`recoveryPct`)은 후보가 있는 오류 다음 호출에서 대상 ref가 정확히 일치하는 경우만 센다. 건너뛴 묶음 단계와 본문 안에 같은 글자가 들어간 경우는 제외한다. 후보 사용은 성공이나 동의 권한의 근거가 될 수 없다.

### 조작 안전성과 패널 회귀

`action-guards.spec.ts`는 실제 DOM에서 잘못된 하위 버튼 클릭, 원복 후 제출, 동명 항목, 조작 중 바뀐 필드와 슬라이더, 유니코드 숫자의 부분 일치, 선택 옵션·완료 조건을 확인한다. G12는 겹친 버튼 8개가 있어도 실제로 누를 수 있는 닫기 버튼만 제안하는지, 화면 전체를 감싸는 클릭 처리기와 가려진 버튼을 제외하는지 확인한다. `AB_GUARD_SAMPLES=100`을 Windows Node에 전달하면 반복 검사가 있는 사례별로 100회 실행한다. `panel-tools.spec.ts`는 문서를 다시 불러오면 전송을 중단하고 사용자가 새로 확인한 뒤에만 남은 지시를 보내는지 검사한다. `panel-save.spec.ts`는 검증 조건 편집과 저장 바이트를 확인한다. 장시간 호출과 재시작은 [브라우저 품질 측정](./browser-quality-metrics.md) 절차로 분리한다.

Windows Chrome 155에서 `tabs.discard` 직후 테스트 연결이 닫히는 문제가 있었다. 이 버전에 한해 D17과 L03을 제외한다. 158에서는 둘 다 독립된 프로필에서 실행한다. 뒤로 가기와 앞으로 가기 캐시까지 확인하려면 `AB_TEST_BFCACHE=1`을 지정한다. 다운로드와 북마크는 별도 권한을 허용한 묶음에서 각각 확인한다.

### 이전 배포본에서 새 버전으로 전환

두 ZIP의 출처와 체크섬을 확인하고 각각 다른 디렉터리에 푼다. Windows용 고정 테스트 의존성과 설치된 Chrome으로 다음 검사를 실행한다. 첫 인수는 직전 버전, 두 번째는 0.9.4 이상 상위 버전의 패키지 폴더다.

```powershell
node tests/e2e/release-upgrade.windows.mjs "C:\temp\previous" "C:\temp\candidate"
```

새 임시 폴더 안에 설치·데이터·시작 프로그램 바로 가기·합성 프로필·Chrome 프로필을 만들고, 그 Chrome에서만 개발자 모드를 켜고 설치된 확장을 로드한다. 구 버전에서 입력한 탭을 열어 둔 채 업데이트한다. 새 Bridge에 연결하고 Worker의 manifest 버전이 저절로 바뀌는지, 설치 ID·포트·페어링·프로필·바로 가기·보존 파일이 같은지 확인한다. 같은 탭에서 새 완료 조건을 사용해 이전 입력과 클릭 결과를 확인한 뒤 임시 설치와 프로필을 지운다. 이 검사는 사용자의 Chrome 프로필이나 전역 OpenCode 설정을 변경하지 않는다.

## WSL interop와 Windows 프로세스 수명

```bash
node tests/e2e/interop-check.mjs --exe /mnt/c/<dev-directory>/browser-bridge.exe
```

WSL에서 일반 경로와 공백·한글 경로의 Windows exe 사본을 실행한다. 각 사본은
`%LOCALAPPDATA%` 아래 고유 home/포트를 사용한다. MCP 초기화·11개 도구·JSON-RPC stdout,
자동 serve 시작, MCP stdin 종료 후 **native PID 소멸과 WSL relay 종료**, serve 생존,
중복 serve 거부와 config 상속 ACL을 확인한다. 소유한 경로·PID 생성 시각·역할/포트를 검증한 뒤에만 정리한다.

Windows detached 시작은 `CreateProcessW(bInheritHandles=FALSE)`로 WSL 채널 상속을 막는다.
이 PC에서는 `windows-breakaway`로 성공했다. breakaway가 거부될 때의 fallback은 아직 실측하지 않았다.


## M2–M4 추가 검증

`workbench.spec.ts` W01–W06은 모델을 부르지 않는 합성 OpenCode v2 HTTP/SSE 서버와 실제 확장을 연결한다.
프로필·세션·스트리밍·서버 모델 필터, typed 첨부/IME, 질문·권한 복원, SSE 재연결/세션 격리,
현재 탭 관찰·커맨드 경로, 내보내기·분기·revert를 검사한다. 실제 설치된 OpenCode 계약은 별도 검사한다.

```bash
node --experimental-transform-types tests/integration/opencode-v2-api.mjs --opencode /home/<user>/.opencode/bin/opencode
```

Bridge 런타임은 `bridge/tests/windows-runtime.mjs`를 **Windows Node**로 실행한다. `RUNTIME_KIND=wsl`과 `RUNTIME_SCENARIO=wsl-early-exit`를 함께 지정하면 버전만 답하고 바로 종료하는 합성 실행기로 검사한다. 버전 조회 중 WSL 사전 검사 표시가 있고 아직 실행 허가가 없는지, 포트 충돌 뒤 사용하지 않은 표시가 사라지는지, 조기 종료 메시지와 실패 후 정리가 올바른지 확인한다.
파일 상단에 명시된 exe/WSL 경로 환경변수와 RUNTIME_KIND(native/cmd/wsl)를 사용한다.
서버와 설정을 격리하고 ensure 동시성·Bridge 재시작 복구·인증·overlay 보존·소유 프로세스 종료를 검사한다.
attach는 fixture wrapper의 argv/env 및 실제 backend 인증까지 검사하며 대화형 TUI/모델 실행은 하지 않는다.

설치 검증은 Windows PowerShell 5.1에서 수행한다. 각 테스트는 고유 임시 설치/Startup/설정 위치를 사용한다.

저장소 루트에서 실행한다. 다른 위치에 빌드했다면 `$bridgeExe`를 해당 Windows 실행 파일의 경로로 바꾼다.

```powershell
$bridgeExe = (Resolve-Path -LiteralPath '.\target\x86_64-pc-windows-msvc\release\browser-bridge.exe').Path
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\install\jsonc.tests.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\install\install.tests.ps1 -BridgeExe $bridgeExe -WslDistribution Ubuntu
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\install\runtime-cleanup.tests.ps1 -BridgeExe $bridgeExe
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\install\package.tests.ps1 -BridgeExe $bridgeExe
```

패키징은 `bash scripts/build-release-wsl.sh` 또는 Windows에서 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-release.ps1`로 수행한다.
출력은 ignored `release/`에 있고 배포 zip/manifest/SHA256/제3자 고지를 검사한다.
실행 시 개발 도구·패키지 다운로드를 요구하지 않는다. 수동 Chrome 확장 로딩은 사용자 최초 1회 절차다.


## 실제 OpenCode 생성 → SSE → 제품 상태 검증

`tests/integration/opencode-v2-stream.mjs`는 설치된 **OpenCode v2**를 고유 임시 설정·작업 디렉터리·포트로 실행한다. 로컬 OpenAI 호환 provider fixture가 300ms 간격의 텍스트 chunk 3개, finish와 `[DONE]`을 반환한다. 외부 모델과 인증정보를 쓰지 않으며 설정상 허용 provider·모델은 fixture 하나다. 원래 사용자 서버·세션·전역 설정은 읽거나 수정하지 않는다.

```bash
node --experimental-transform-types tests/integration/opencode-v2-stream.mjs \
  --opencode /home/<user>/.opencode/bin/opencode
```

Windows에서는 Windows Node로 같은 파일을 실행한다.

```powershell
node --experimental-transform-types .\tests\integration\opencode-v2-stream.mjs `
  --opencode 'C:\<existing-opencode>\opencode.exe'
```

실제 서버의 SSE 원문에서 이벤트 **메타데이터**를 별도로 기록하고, 같은 스트림을 제품 `OpenCodeV2Adapter`와 `workbenchReducer`에 전달한다. 다음을 assert한다.

- 합성 provider 요청 정확히 **1회**, 실제 LLM 호출 **0회**.
- Stop·abort 요청과 수동 상태 재조회 없이 SSE만으로 완전한 assistant 텍스트와 완료 상태가 구성됨.
- 첫 텍스트가 provider의 최종 응답 종료 전에 보임.
- 서버에 저장된 assistant 수와 reducer의 assistant 수가 같음. 검증용 마지막 GET은 reducer에 넣지 않음.

출력 `tests/agent/results/stream-*/summary.json`은 플랫폼·이벤트 유형/ID·길이·개수·HTTP 상태와 시각만 담는다. 비밀번호·환경변수·대화 본문·provider 요청 본문·서버 stderr 원문은 쓰지 않는다. 초기 준비, HTTP 응답, SSE 표시 시각을 분리한다.

이 검사는 실제 설치된 서버의 생성/SSE 계약을 검증하지만 Chrome DOM이나 React hook 전체를 실행하지 않는다. 실제 모델의 판단·도구 사용·속도 검증도 아니다. CI는 이 실제 OpenCode 실행을 자동 호출하지 않는다.

## GitHub Actions CI

[CI workflow](../.github/workflows/ci.yml)는 main 대상 PR과 main push에서 Linux/Windows를 따로 실행한다.
Linux는 전체 Rust·Extension·합성 Node·Chromium E2E, 문서 링크와 workflow 구문을 검사한다.
Windows는 네이티브 MSVC 빌드·실행, 설치된 Chrome의 합성 E2E, PowerShell 5.1 설치·정리·패키징을 검사한다.
Rust 툴체인 버전·컴포넌트·타깃은 `rust-toolchain.toml` 한 곳에서 읽는다(workflow에 버전을 다시 적지 않는다).
Windows의 `cargo test`는 Unix 전용 정리 명령을 쓰는 `mcp_stdio`를 뺀 모든 통합 테스트를 실행한다. 통합 테스트 파일을 추가하면 workflow의 `--test` 목록에도 추가한다.
호스팅 runner에 WSL이나 실제 OpenCode를 설치해 모델을 호출하지 않는다. 그 항목은 앞의 별도 실제 환경 검증과 구분한다.

Actions는 커밋 SHA, 도구는 명시한 버전, 의존성은 lockfile로 고정한다. Chrome 버전은 runner 제공값을 매 실행 기록한다.
clippy의 기존 스타일/복잡도 경고는 숨기지 않으며 현재 CI는 경고를 오류로 바꾸지 않는다.
문서 링크 검사는 로컬 파일 존재를 검사하며 원격 URL 응답과 heading anchor까지 검증한 것으로 주장하지 않는다.

CI 패키지 artifact는 설치할 수 있는 검토 산출물이지만 Release 게시가 아니다. artifact에는 zip/체크섬만,
실패 증거에는 합성 E2E 자료만 올린다. 모델 실행 원시 기록, 설치 데이터, 토큰, 실제 페이지는 업로드하지 않는다.


## 0.1.1 새 탭·패널 회귀

`tests/e2e/new-tabs.spec.ts`는 실제 Extension·Bridge·Chrome으로 클릭/Enter에서 열린 탭의 작업 연결을 검사한다.
`target=_blank`/noopener, `window.open`, about:blank 이후 지연 이동, 자식 탭의 새 스냅샷과 원래 탭 복귀,
다른 opener, 같은 프레임에서 동시에 발생한 사용자 입력, 닫힌 탭과 중단 후 늦은 응답을 포함한다.
동일 프레임의 사용자 입력 회귀는 수정 전 무관한 탭이 편입되는 실패를 확인했다.
입력 epoch 또는 소스 문서 확인이 불가능하면 자동 편입하지 않고 경고를 반환한다.

`workbench.spec.ts`는 대화/세션/브라우저 전환, 고정 입력창, 중단 버튼, 키보드 포커스,
Catppuccin 4개 테마 × 320/400/600px, 시스템 테마와 Options 동기화를 실제 렌더링으로 검사한다.
본문·보조 문구·버튼·코드·오류·placeholder/hover 조합은 4.5:1, 컨트롤/포커스는 3:1 이상을 검사한다.
부모/하위 세션·페이지당 루트 세션 수, 이벤트 연결은 살아 있으나 완료 이벤트가 누락된 경우,
전송 직후 이벤트가 전혀 없는 경우에도 상태와 최종 텍스트가 복구되는지 합성 서버로 확인한다.
이는 실제 LLM 작업이나 전체 WCAG 준수 검증을 뜻하지 않는다. 최종 플랫폼별 결과는 [상태](./status.md)에 기록한다.


## R01–R11/D01 리뷰 회귀

새 테스트는 기존 Rust/Vitest/Windows runtime harness에 추가했다. 전체 결과와 실제 실패 이력은 당시 [상태](./status.md) 기록(Git 이력)에 있다.

```bash
cargo test --offline --locked -p agent-browser-bridge
pnpm --filter agent-browser-extension test
cargo xwin test --offline --locked --target x86_64-pc-windows-msvc --no-run --lib --test mcp_stdio --test tool_router
```

교차 빌드한 lib/mcp_stdio/tool_router 테스트 exe를 Windows의 별도 작업 폴더에 복사한다.
`AGENT_BROWSER_TEST_EXE`는 같은 최종 코드의 로컬 Windows `browser-bridge.exe`로 지정한다.
lib와 tool_router는 전체 실행, mcp_stdio는 `--skip starts_serve_when_missing_and_serve_outlives_mcp`로 실행한다.
그 기존 테스트는 Unix `kill` 및 `unix-process-group` 진단을 요구하므로 WSL 전체 실행으로 검증한다.

아래 Windows 합성 런타임 모드는 실제 OpenCode나 모델을 실행하지 않는다. Node/WSL Node/Bridge 경로는 검증된 로컬 파일을 지정한다.

```powershell
$env:AGENT_BROWSER_TEST_EXE = '<final-windows-bridge.exe>'
$env:AGENT_BROWSER_TEST_OPENCODE_EXE = 'C:\Program Files\nodejs\node.exe'
$env:AGENT_BROWSER_TEST_MODULE_ROOT = '<isolated-windows-verification>\package.json'
$env:AGENT_BROWSER_TEST_WSL_EXE = '/bin/true'
$env:AGENT_BROWSER_TEST_WSL_NODE = '<existing-wsl-node>'
$env:RUNTIME_KIND = 'cmd'
$env:RUNTIME_SCENARIO = 'health-failure'
node .\bridge\tests\windows-runtime.mjs
```

7가지 조합을 각각 실행한다. `cmd/health-failure`, `wsl/wsl-start-failure`, `wsl/wsl-unknown-marker`, `cmd/doctor-env`, `wsl/doctor-env`, `cmd/healthy-fixture`, `wsl/healthy-fixture`.
WSL 배포 이름은 기본 Ubuntu이며 다른 이름은 `AGENT_BROWSER_TEST_WSL_DISTRO`로 지정한다.
각 실행은 고유 임시 home, 포트, 자식 서버만 사용한다. health-failure는 제품의 60초 health timeout을 실제로 기다린다.
`healthy-fixture`는 합성 HTTP 서버에서 런타임이 제공한 실제 MCP 명령을 실행하고, 프록시와 Bridge가 연결된 뒤 ready·status·Bridge 재시작 재사용·Stop·프로필 삭제를 검사한다. WSL에서는 프로필의 `HOME`과 작업 디렉터리가 실제 서버에 전달됐는지도 확인한다.
`RUNTIME_SCENARIO`를 생략한 기존 모드는 실제 OpenCode를 사용하므로 위 합성 검증과 구분한다.


### PR #3의 pending WSL 저장 실패 회귀

`runtime::wsl_persist_failure_tests::review_pending_wsl_owner_is_cleaned_after_initial_persist_failure`는 Windows lib 테스트 exe에서 실행한다.
기존 Ubuntu WSL 배포를 사용하며 고유 임시 home의 synthetic shell/sleep 프로세스만 시작·정리한다. 실제 OpenCode나 모델은 실행하지 않는다.
WSL이 없는 hosted Windows runner에서 잘못 실패하지 않도록 기본 ignored이며, WSL 검증 PC에서는 반드시 명시적으로 실행한다.

```powershell
$testExe = '<copied Windows lib test exe>'
& $testExe --ignored --exact runtime::wsl_persist_failure_tests::review_pending_wsl_owner_is_cleaned_after_initial_persist_failure
```

소유자 신원 게시를 늦추고 초기 runtime.json 저장을 실패시켜, cleanup 이후 서버 역할의 명령이 뒤늦게 실행되지 않는지 검사한다.
Unix lib의 `review_wsl_launch_requires_matching_persisted_start_permit`는 같은 launch shell이 permit 없음/다른 nonce에서는 exec하지 않고 일치하는 저장 허가 뒤에만 실행하는지 검사한다.
UI 후속 회귀는 기존 `workbench.test.ts`의 `review ` 테스트 7개로 초기·검색·추가 목록, 연결 중 선택/삭제, 반복 재연결/프로필 전환의 요청 상한을 검증한다.


## 요청별 활성 탭 회귀

새 동작은 패널에서 생성한 requestId를 `browser_tabs action=attach`에 전달한다. 명시적인 tabId가 없으면 전송 당시 캡처한 기본 탭을 사용하며, 이후 사용자 탭 전환을 따라가지 않는다. Chrome 확장 권한은 추가하지 않는다.

```powershell
# 고정 pnpm 의존성 및 extension/dist, Windows Bridge 빌드가 준비된 독립 복제본
node tests/e2e/request-target.windows.mjs
```

기본 exe는 `target/x86_64-pc-windows-msvc/debug/browser-bridge.exe`이며 `AB_BRIDGE_EXE`로 변경할 수 있다. Chrome은 설치된 Windows Chrome을 사용한다. 테스트는 자체 포트·임시 HOME/profile·합성 HTTP/SSE만 사용하고 생성한 프로세스를 정리한다. `Extensions.loadUnpacked`는 공식 CDP API로 호출하며 새 확장 권한/정책 설정을 추가하지 않는다. 현재 PC에서 플래그를 수동 추가하지 않고 로드에 성공했다. 다른 환경에서 실패하면 오류를 그대로 보고한다.

추가 단위 회귀: `extension/test/request-target.test.ts`, `extension/test/panel-requests.test.ts`, `workbench.test.ts`의 요청 캡처/전송 취소; Rust `server::operation`과 `mcp::tools`. 실제 모델이 요청 문맥을 따르는지는 이 결정적 테스트의 검증 범위가 아니다. 요청 ID를 누락하거나 종료된 operation을 재사용하면 조작 전에 거부한다.


## iframe 전체 경로 회귀

`node tests/e2e/iframe.windows.mjs`는 실제 Windows Chrome + MSVC Bridge + 빌드 확장으로 MCP → background → 격리 content 경로를 검사한다. `tests/fixtures/iframe.mjs`의 합성 같은 출처·다른 출처·중첩 iframe만 이용하며 새 임시 프로필·HOME·포트를 사용한다. `AB_BRIDGE_EXE`와 `AB_EXTENSION_DIR`로 격리 패키지를 지정할 수 있고 활성 탭 스크립트도 같은 변수를 지원한다. 운영 설치·Chrome 프로필은 읽거나 변경하지 않는다.

검사 항목: inline/키보드 후보, 좌표 조건과 스크롤, isTrusted 거절 유지, 체크박스 기본 활성화, 새 탭 편입, frameRef의 텍스트·URL 범위, 본문 교체 후 대기, 오래된 요소 및 문서 이동 후 프레임 참조 거부. 결과 JSON은 ignored `tests/agent/results/iframe.json`에 기록한다. 실제 모델 호출과 배포 대상 서비스 접속은 포함하지 않는다.

실제 패널 경계 추가 검증: Stop 후 늦은 attach 거부, 비동기 활성 탭 캡처 중 취소 뒤 미전송, HTTP 400 admission 거절 뒤 정확한 예약 해제를 포함해 요청 단위 전체 경로 12개를 검사한다.
## WSL interop 회귀

배경과 완료된 실행 기록은 [WSL interop 검증](./wsl-interop-validation.md)을 따른다.
Linux에서 `cargo test --locked --offline --lib runtime::` 및 `--test runtime_management`를 실행한다.
Windows 산출물은 별도 worktree의 `target/`에서 만든 뒤 작업 전용 Windows 경로로 복사한다.

```bash
cargo xwin build --locked --offline --target x86_64-pc-windows-msvc -p agent-browser-bridge
cargo xwin test --locked --offline --target x86_64-pc-windows-msvc --lib --no-run
```

실제 Windows에서 생성된 unit test exe의 다음 필터를 각각 `--ignored --nocapture`로 실행한다.
이는 자체 임시 HOME와 nonce를 쓰며 `/bin/sleep` 또는 시작 허가를 기다리는 shell만 만든다.

- `keeper_initial_persist_failure_cleans_the_unpermitted_group`
- `review_pending_wsl_owner_is_cleaned_after_initial_persist_failure`
- `stop_revokes_permission_before_a_delayed_wsl_launch_can_exec`

`bridge/tests/windows-runtime.mjs`는 native Windows Node와 기존 `ws` 의존성을 사용한다.
`AGENT_BROWSER_TEST_EXE`, `AGENT_BROWSER_TEST_OPENCODE_EXE`, 필요하면
`AGENT_BROWSER_TEST_MODULE_ROOT`를 지정한다. WSL에는 `AGENT_BROWSER_TEST_WSL_EXE`,
`AGENT_BROWSER_TEST_WSL_NODE`, 선택적으로 `AGENT_BROWSER_TEST_WSL_DISTRO`를 지정한다.
fixture를 Windows 드라이브에 복사하거나 해당 배포판의 WSL UNC 경로에서 실행할 수 있다.

- `RUNTIME_KIND=wsl`, `RUNTIME_SCENARIO=interop-keeper`: 실제 OpenCode 연결, 같은 keeper 소켓의
  Windows canary, 실제 MCP initialize와 합성 도구 응답, 자체 소켓 정지/부재, keeper 종료,
  Bridge 재시작과 이전 기록의 보수적 처리 및 정리를 확인한다. `/usr/bin/python3`가 필요하다.
- `RUNTIME_SCENARIO=probe-count`: 동일 합성 서버에서 시작과 status 5회의 제어 호출을 센다.
  기준 바이너리에도 `wsl_control_status`의 같은 debug 로그를 넣는다. 로그 관측으로 WSL 호출을 추가하지 않는다.
- `RUNTIME_KIND=wsl`, `RUNTIME_SCENARIO=vsock-v1` 또는 `vsock-v2`로 각 버전의 초기 프록시 연결에 WSL 전송 시간 초과를 주입한다. 새 서버에서만 해당 등록을 한 번 연결하고, 실제 Windows MCP가 Bridge에 연결된 뒤 준비 상태가 되는지 확인한다.
- `RUNTIME_KIND=cmd`, `RUNTIME_SCENARIO=mcp-delay` / `mcp-failure`: HTTP 성공만으로 ready를
  반환하지 않는지, MCP 지연을 기다리는지, 실패 기한 뒤 자체 서버를 정리하는지 확인한다.
- `wsl-start-failure`, `wsl-unknown-marker`, `healthy-fixture` 및 scenario 없는 실제 CLI 경로도 유지한다.

`result.json`은 자격정보나 사용자 대화를 포함하지 않는 단계별 결과만 보관한다.
기존 runtime.json, 로그, 사용자 Chrome 페이지를 fixture로 가져오지 않는다.
커널 결함을 주장하려면 별도 근거가 필요하며, 자체 AF_UNIX handshake 정지를 그 재현으로 보고하지 않는다.

### 실제 OpenCode v2의 WSL 프로필 확인 (수동)

`windows-runtime.mjs`의 `vsock-v1`과 `vsock-v2`는 합성 서버에서 각 버전의 재연결 경로를 검사한다. 실제 설치된 v2의 설정과 연결은 다음처럼 확인한다(모델 호출 없음).

1. Windows용 exe를 작업 전용 Windows 폴더에 복사하고, 그 안의 새 폴더를 `--home`으로 `pair`를 실행한다. 이 격리 `config.json`에만 `pairedExtensionId`(고정 확장 ID)와 사용하지 않는 `port`를 적는다.
2. `kind: wsl` 프로필의 `env`에 `HOME`·`XDG_CONFIG_HOME`·`XDG_DATA_HOME`·`XDG_STATE_HOME`·`XDG_CACHE_HOME`을 임시 폴더로 지정하고 사용하지 않는 `port`를 적어(없으면 Bridge가 OpenCode를 기본 포트 4096부터 시도해 띄운다) `profile save` 후 `runtime start --profile <id>`를 실행한다. 결과가 `state: ready`, `apiVersion: v2`여야 한다.
3. 이 런타임의 소유 기록과 일치하는 WSL `opencode serve` 프로세스만 확인한다. 프로필에 명시한 `HOME`과 XDG 경로가 실제 환경과 같은지 확인한다. WSL에서 `HOME/u` 전달만으로는 배포판 기본 경로가 적용될 수 있다. 이 프로세스의 `OPENCODE_CONFIG_CONTENT`를 읽어 `mcp.servers.browser.command`가 `/bin/sh -c … agent-browser-mcp …`이고 `environment.WSL_INTEROP`이 `runtime.json`의 keeper 소켓과 같은지, 구형 `mcp.browser` 키가 없는지 확인한다. `GET /api/mcp`의 `browser`는 `connected`여야 한다.
4. `runtime stop-all` 후 그 폴더의 exe로 뜬 `serve`만 종료하고 임시 폴더를 지운다. 비밀번호·토큰은 출력하지 않는다.

## WSL interop follow-up review scenarios

Use the same native Windows runner environment described above. The review
fixtures additionally support these `RUNTIME_KIND=wsl` scenarios:

- `previous-boot`: isolated previous-boot owner/keeper markers and absent process
  identities; stopped then fresh start. Does not shut down the host WSL instance.
- `orphan-leader`: kill only the nonce/start-tick-verified fixture server leader,
  leave its synthetic HTTP child alive, then verify owned Stop closes the child.
  The fixture has source-removal and 90-second self-termination safeguards.
- `startup-crash`: delay only the fixture server launch, kill its own resident
  Bridge after durable ownership, restart, verify retained instance, Stop, start.
- `concurrent-callers`: run two separate native CLI starts against one isolated
  home/profile; require one owned record and either shared readiness or an explicit
  profile-lock rejection, then reuse after callers exit and cleanly stop.
- `interop-review`: real OpenCode 1.18.29 with isolated HOME/XDG/project/config;
  verify settings and environment preservation, inject a nonresponsive browser
  MCP command through v1 POST /mcp, require HTTP-healthy/MCP-failed error state
  and retained ownership, restore the command, initialize and run a synthetic tool.

Review-only Linux regressions reside in `bridge/src/runtime/interop_tests.rs`:
previous boot with absent keeper, exited leader with owned surviving child, and
foreign-nonce orphan group refusal. Full suite command:
`cargo test --locked --offline -p agent-browser-bridge`.
Results and distinctions from real Chrome/model/kernel reproduction are recorded
in [wsl-interop-review.md](./wsl-interop-review.md).


실제 WSL→Chrome 통합은 `AB_WSL_OPENCODE`에 WSL OpenCode 실행 파일 경로를 설정하고 `node tests/e2e/iframe.windows.mjs`로 실행한다. 필요하면 `AB_WSL_DISTRO`를 지정한다. 자체 HOME/XDG의 관리형 OpenCode HTTP health와 MCP 연결을 확인한 후, 그 서버가 반환한 MCP 명령을 별도 시험 클라이언트로 실행해 실제 Windows 확장의 iframe 클릭·본문 대기를 수행한다. 실제 Chrome E2E이며 모델 호출은 0회다. 종료 시 runtime.stop 후 runtime.status=stopped를 확인한다.
## 게시판 탐색 회귀 (독립 worktree)

`tests/e2e/board-navigation.spec.ts`는 기존 World 하네스의 자체 포트·AGENT_BROWSER_HOME·임시 Chrome 프로필을 사용한다. 실제 사용자 탭은 대상에 포함되지 않는다. B01은 네 번의 hard 목록/본문/back 왕복 및 forward/reload, B02는 SPA back 후 900ms 지연 목록·같은 DOM 노드 정렬·pagination, B03은 iframe 교체, B04는 새 탭 본문/닫기/명시적 원래 탭 복귀, B05는 편집된 폼의 닫기 거부, B06은 실제 beforeunload 창 dismiss, B07은 실제 BFCache 복원을 검사한다. B08은 mousedown에서 링크가 재지정돼도 실제 click 직전 STALE_ELEMENT로 차단되는지 검사한다.

Windows 준비: 별도 `AGENT_BROWSER_WINDOWS_TEST_DIR`를 설정한 뒤 `bash scripts/test-windows.sh --prepare-only`. Windows PowerShell에서 아래 명령을 실행한다(경로는 해당 별도 시험 디렉터리):

```powershell
$env:AB_TEST_BFCACHE='1'
node <isolated-test-directory>/tests/e2e/windows-run.ts -- board-navigation.spec.ts
```

AB_TEST_BFCACHE는 Playwright의 기본 `--disable-back-forward-cache` 인수를 제외한다. 일반 테스트 실행에서 B07은 명시적으로 skip되며 BFCache 검증으로 집계하지 않는다. opt-in 실행은 `pageshow.persisted === true`를 반드시 assert하고 notRestoredReasons를 기록한다. 설정은 시험 자식 프로필에만 적용하며 OS/운영 브라우저 정책 및 manifest 권한은 변경하지 않는다. B06의 신뢰된 클릭도 합성 시험 페이지에만 수행한다.

회귀 단위 검사는 snapshot 문서 교체 중 재읽기/상한, 연결 노드 identity 변경, pagehide registry 만료, 오래된 complete 경합, close의 operation 경계·request dedupe·편집된 iframe/Shadow DOM 보호를 검사한다. 실행 결과는 당시 status.md 기록(Git 이력)에 있다.


## 새 탭·창·즐겨찾기 기능 검사

`browser-capabilities.spec.ts` C01–C07은 실제 MCP 호출로 standalone new, snapshot 없는 new, blank→HTTP goto, windows/windowId, anchor newTab, 생산 optional permission 기본 거부, about:blank 보안 경계를 검사한다. `bookmarks.spec.ts` F01–F02는 별도 `AB_TEST_BOOKMARKS=1` 시험 확장 복사본과 빈 프로필에서 만든 합성 즐겨찾기로 폴더/검색/페이지/비방문/변경 도구 거부를 검사한다. 일반 실행에서는 F01–F02를 skip하고 허용 상태 검증으로 집계하지 않는다. 시험 manifest 차이와 실제 사용자 동의 UI의 검증 한계는 [지원표](./browser-capabilities.md)에 기록한다.

## 관리 런타임 업데이트 회귀

기존 NativeEngineTests가 idle/busy/retry/잘못된 상태 응답, 취소 복구, Start=false, 변경 없는 재적용을 검사한다. 외부 프로필의 URL은 시험에서 도달 불가능한 값이며 호출하지 않아야 한다.

`tests/install/ManagedRuntimeUpgradeTests.cs`를 installer C# 소스와 함께 별도 Main으로 컴파일하면 실제 Windows/WSL 업데이트를 시험할 수 있다. 인수는 이전 게시 패키지, 새 후보 패키지(예: 0.1.6 → 0.1.7), **새 개인 Windows fixture 폴더**, 미리 생성한 격리 Linux 작업 폴더다. 두 패키지의 버전은 달라야 하며 기대 버전은 각 manifest에서 읽는다. Linux 폴더에는 빈 `opencode.json`을 두며 XDG config/data/state/cache는 그 아래로 격리한다. 배포판·사용자·실행 파일의 선택 인수 3개를 추가해 환경을 명시할 수 있다. 검증된 OpenCode 1.18.29의 절대 경로를 사용한다. 테스트는 합성 페어링을 자신의 데이터에만 기록하고 빈 세션만 생성하며 모델 요청/사용자 Chrome 접근을 하지 않는다. 완료 또는 실패 시 자신의 설치를 uninstall한다. 사용자 운영 폴더에 실행하지 않는다.


### 실제 OpenCode와 headed Windows 사이드 패널

`tests/e2e/opencode-panel.windows.mjs`는 Windows Node에서 실행한다. `scripts/test-windows.sh --prepare-only`로 Windows 개발 폴더에 최신 exe·Extension·고정 Playwright 의존성을 준비한 후 그 폴더에서 실행한다.

```powershell
node tests/e2e/opencode-panel.windows.mjs
node tests/e2e/opencode-panel.windows.mjs --wsl
```

설치된 Windows OpenCode 1.18.29의 기본 검증 경로는 `%LOCALAPPDATA%/AgentBrowser-dev/opencode/1.18.29/opencode.exe`이며 `AB_OPENCODE_EXE`로 바꿀 수 있다. WSL 검사는 Ubuntu의 `/home/jihoon/.opencode/bin/opencode`를 사용하고 `AB_WSL_OPENCODE`로 변경할 수 있다. `AB_BRIDGE_EXE`·`AB_EXTENSION_DIR`로 최종 패키지를 지정할 수 있다. 실제 `sidePanel.open`과 CDP/DOM 입력을 사용하며 물리 마우스 입력은 아니다.

각 실행은 격리된 설정·프로필·포트·합성 페이지와 localhost provider를 사용한다. WSL provider는 WSL loopback에서 실행한다. 두 탭의 새 요청, ID 누락 오류 뒤 교정, attach/snapshot, 정상·오류 응답 뒤 lease/중단 버튼 정리를 확인하고 관리 runtime을 중지한다. 결과 JSON·패널 PNG는 개발 `tests/agent/results`에만 저장한다. Zen 검사는 `--model opencode/<무료 모델 ID>`를 별도로 지정한다. 카탈로그 갱신과 모든 비용 0·공식 live 목록 가용성 확인을 통과해야 실행하며, 외부 모델 성공 여부는 합성 검사와 별도로 보고한다.

## v0.1.9 연속 작업과 실제 OpenCode 통합

[상세 사례표](./review-2026-10-13.md)의 J01–J28은 52개 실행 사례다. 기존 전체 E2E에 기본 포함하며 새 탭 생성만이 아니라 기존 탭 이동·입력/저장·닫기·사용자 팝업 닫기·복귀·다음 요청을 연결한다.

```sh
pnpm --filter agent-browser-e2e exec playwright test journeys.spec.ts
bash scripts/test-windows.sh --headed -- journeys.spec.ts
```

두 번째 명령은 WSL에서 Windows MSVC exe·고정 테스트 의존성을 전용 폴더에 복사하고 native Windows Node와 설치된 Chrome을 실행한다. Linux 결과와 Windows 결과를 구분하고 보고서의 실제 버전을 기록한다. 전체 결과에서 기본 bookmarks 허용 fixture 및 BFCache의 환경별 제외를 숨기지 않는다.

실제 패널 통합은 준비된 native Windows 작업 폴더에서 `node tests/e2e/opencode-panel.windows.mjs` 및 `--wsl`로 실행한다. 실제 OpenCode 1.18.29·MCP에 합성 provider를 붙여 2개 기존 요청, 12개 연속 작업, provider 오류 뒤 정리를 검사한다. 합성 응답 검사와 `--model opencode/<검증한-무료-ID>`의 실제 모델 검사를 구분한다. 무료 카탈로그와 실제 허용은 별개이며 403·한도 실패 때 중단한다. 테스트를 위해 전역 OpenCode 설정을 수정하지 않는다.

추가 Windows PowerShell 회귀는 `security-review.tests.ps1`, `diagnostics.tests.ps1`, `runtime-cleanup.tests.ps1` 및 `install.tests.ps1`에 있다. 정상 개인 폴더를 통과하는 양성 대조군을 둔 뒤 ACL·상태·실행 기록을 합성 변경해 거부를 확인한다. 임시 폴더 자체가 공유 쓰기인 개발 환경에서는 테스트 프로세스의 TEMP/TMP만 별도 개인 폴더로 지정한다. 기존 시스템 폴더 ACL을 바꾸지 않는다.

Windows ignored WSL 단위 테스트는 `AGENT_BROWSER_TEST_EXE`에 동일 소스의 실제 Windows Bridge를 지정한다. Rust test harness 자체는 `--version` CLI가 없어 실제 Windows 실행 canary로 사용할 수 없다. 해당 환경 변수는 테스트 빌드의 canary에만 적용되며 제품은 자기 exe를 사용한다.

## 브라우저 작업 신뢰성 회귀 (2026-10-15)

`tests/e2e/reliability.spec.ts`는 합성 페이지 `tests/fixtures/site/shop.html`로 실제 Chromium + 확장 + Bridge를 거친다. 실제 사이트나 사용자 데이터는 쓰지 않는다.
- R01: attach 결과의 snapshot이 40,000B 이하이고 아이콘 링크·SVG 버튼 이름, 포인터 카드(clickable), 반복 버튼의 행 맥락, 탭 선택·펼침 상태, 열린 탭 목록, 12자 이하 ref를 담는다.
- R02: 앞 결과의 ref만으로 행 버튼 → 필터 → 카드 클릭이 별도 snapshot 없이 이어진다.
- R03: `scroll-behavior:smooth` 페이지에서 스타일 label 아래 숨긴 체크박스를 클릭한다.
- R04: snapshot 없이 goto하고 결과에 도착 페이지 snapshot이 있다.
- R05: 5,000행 포인터 목록에서 snapshot이 3초 안에 끝나고 40,000B 이하다.
- R06: 이동을 일으킨 링크 클릭 결과가 도착 페이지를 읽는다.

Linux: `pnpm --filter agent-browser-e2e exec playwright test reliability.spec.ts`. Windows: `bash scripts/test-windows.sh reliability.spec.ts`.

## 정밀 조작 검증

`pnpm --filter agent-browser-e2e exec playwright test advanced-browser.spec.ts cdp-capabilities.spec.ts`는 격리 Chrome에서 합성 API로 문서/좌표/실제 값/대화상자를 확인한다. 선택 다운로드 권한은 `AB_TEST_DOWNLOADS=1`과 `-g "A07|A24"`로 별도 임시 확장에서 검사한다. 사용자 프로필이나 Chrome 권한 프롬프트를 자동 승인하지 않는다.

최종 성능 비교에는 동일 최종 측정 하네스로 이전/현재 exe·확장 경로를 선택한다. `AB_METRICS_SAMPLES=50`, `AB_METRICS_TRUSTED=1`, `AB_METRICS_ADVANCED=1`로 조건을 분리하고, 이전 소스는 `AB_SOURCE_REVISION`으로 정확히 기록한다. 기본 DOM과 정밀 조작의 결과를 혼합하지 않는다.

## 2026-11-11 리뷰 수정 회귀

`tests/e2e/review-fixes.spec.ts`는 레이아웃이 필요한 수정(스크롤 뒤 드래그 시작점, 오류 페이지 하위 프레임이 있는 탭 닫기, 접힌 `<details>`, 오류 페이지 이동, 뷰포트 밖 요소)을 Linux Chromium에서 검사한다: `pnpm --filter agent-browser-e2e exec playwright test review-fixes.spec.ts`.

`RUNTIME_KIND=cmd`, `RUNTIME_SCENARIO=cmd-tree-stop`(`bridge/tests/windows-runtime.mjs`)은 리스너가 기록되기 전에 중지해도 `.cmd` 런처의 자손 서버가 남지 않는지 Windows에서 검사한다.
