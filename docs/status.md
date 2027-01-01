# 상태

v0.2.0 이전의 작업·검증 기록은 Git 이력(`git log -p -- docs/status.md`)과 각 Release·PR 본문에 있다. 이 문서는 현재 배포, 최근 변경, 미해결 조사만 유지한다.

## v0.15.1 — 막힌 Bridge 포트 안내, 게시 및 이 PC 운영 배포 완료 (2027-01-01)

이 PC에 v0.15.0을 배포하기 전, 운영 설치의 복사본으로 예행하다가 찾은 문제를 고쳤다. 복사본에 준 4391번이 Windows가 예약한 묶음(4341–4440)에 들어 있었고, Bridge는 아무 기록 없이 끝났다. 바뀐 동작은 [변경 기록](../CHANGELOG.md)에, 사용자가 할 일은 [문제 해결](troubleshooting.md#windows가-bridge-포트를-막음)에 있다. 포트를 자동으로 바꾸지는 않는다. 확장에 저장한 주소와 MCP 등록이 포트를 담고 있어 사용자가 고른 뒤 옮긴다. 개발과 게시 전 검사는 시험 전용 폴더에서만 했다.

### 게시 및 검증

- [PR #115](https://github.com/jihoon22-lee/agent-browser/pull/115)의 [최종 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/53065753299), [PR #116](https://github.com/jihoon22-lee/agent-browser/pull/116)의 [최종 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/53075309966), 병합 후 [main 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/53077769776)에서 Linux·Windows 작업이 각각 13개 모두 통과했다. PR #116의 커밋 `c2c8f1d`와 병합 커밋 `8d6a2bd`의 Git 트리가 같다. 한국 시각 2027-01-01 12:09:49에 병합 커밋에 연결된 주석 태그 [v0.15.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.15.1)을 최신 릴리스로 게시했다.
- main CI의 `agent-browser-0.15.1-windows-x64.zip`(6,227,183B)과 `SHA256SUMS`(103B)를 게시했다. ZIP의 SHA-256은 `5f2ded869cae4ede903384afdde1eb6d0496a38dc24e95e5c93e407d3fe163b0`이고 체크섬 파일의 SHA-256은 `4c01d3a2411a616d6695657b9f982e0d699de0419117969fd3490574df362795`다. GitHub CLI와 로그인하지 않은 공개 다운로드 링크로 각각 받은 두 파일이 CI 원본과 바이트 단위로 일치했고 GitHub의 해시와도 일치했다. 패키지 매니페스트 72개 파일과 로컬 빌드의 확장 48개 파일에서 불일치가 없었다.
- v0.15.0과 파일 구성은 같고 12개 파일의 내용이 바뀌었다. 실행 파일 2개, 스크립트 4개(`setup.ps1`·`installer-common.ps1`·`diagnose.ps1`·`start-bridge.cmd`), 문서 3개, 패키지 목록 2개와 확장 매니페스트다. 확장 매니페스트에서 달라진 항목은 버전 하나다. 제3자 고지는 191개 패키지다. 설치기와 Bridge에 Authenticode 서명은 없다.
- 실제 Windows에서 공식 v0.15.0을 시험 전용 폴더에 설치하고 게시 파일로 업데이트했다. 설치 ID·포트·토큰·설정·바로 가기·사용자 파일이 그대로였고 진단, `start-bridge.cmd`로 다시 시작, 제거까지 통과했다. 막힌 포트에서 되돌리고 다른 포트로 이어 가는 과정은 게시 파일 그대로 4번, 실행 파일을 Windows가 처음 보는 것으로 바꿔 4번 실행했다. 8번 모두 되돌린 뒤와 제거한 뒤에 남은 파일이 없었다.
- main 검사의 Windows에서 Rust 551건, 설치 엔진 86건, 설치 마법사 38건, PowerShell 설치 33건이 통과했다. 막힌 포트 검사는 모두 그 환경에서 실제로 막힌 포트로 실행됐고 건너뛴 것은 없다. 확장 단위 2,345건, Linux Chromium 432건(9건 건너뜀), Windows Chrome 436건(5건 건너뜀)도 통과했다.
- 병합한 작업 브랜치를 로컬과 원격에서 삭제했다. Windows의 시험 전용 설치와 로컬 임시 패키지·시험 산출물을 정리했다.

### 이 PC 운영 배포 (2027-01-01)

- 운영 설치(`C:\Users\USER\AppData\Local\AgentBrowser`)를 v0.15.0에서 v0.15.1로 올렸다. GitHub에서 다시 받은 게시 ZIP의 SHA-256과 매니페스트 72개 파일을 대조하고 별도 폴더에 풀어 사용했다. 시작하기 직전에 연결된 확장, 진행 중인 세션, 기록된 관리 런타임이 모두 없었고 소유 파일 75개는 설치한 그대로였다.
- 먼저 운영 설치의 복사본에서 같은 설치기를 실행했다. 복사본의 설치 ID·경로·포트를 바꾸고 v0.15.0 Bridge를 켜 둔 채 업데이트하자, 설치기가 이전 Bridge를 멈추고 새 Bridge를 띄웠다. 토큰·페어링·프로필은 그대로였고 보관하거나 건너뛴 항목은 없었다. 복사본을 `uninstall.ps1 -RemoveData`로 제거하자 프로세스와 설치 등록이 남지 않았고, 운영 설치의 105개 파일은 처음과 해시가 같았다.
- 한국 시각 12:50에 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir C:\Users\USER\AppData\Local\AgentBrowser`로 업데이트했다. 소유 파일 75개의 해시가 모두 맞았다. 설치 ID, 포트 4317, 토큰(해시 비교), 페어링된 확장 ID, `data\config.json`, `data\runtime.json`, 자동 시작 바로 가기는 그대로다. 데이터 폴더에서 바뀐 파일은 `serve.pid`, `serve.log`와 설치기의 프로세스 기록뿐이다. 보관하거나 건너뛴 항목은 없고, 더 쓰지 않는 `app\0.14.0-678be57ae68e`는 설치기가 지웠다.
- 새 Bridge(PID 75476)가 4317에서 듣는다. `status`는 `serverVersion: 0.15.1`, `doctor --json`은 `ok: true`에 오류 0건이다. 경고 4건(`extension`, `opencode`, `mcp`, `model`)은 업데이트 전과 같다. 업데이트 전후 모두 연결된 Chrome 확장이 없었다.

### 원인과 재현

- Hyper-V·WSL·Docker를 쓰는 Windows는 동적 포트 범위에서 100개씩 묶어 예약하고, 이 묶음은 재부팅할 때 바뀔 수 있다. 예약된 번호는 쓰는 프로그램이 없어도 열리지 않는다(오류 10013). 이 PC의 동적 범위는 1024–15000이라 기본 포트 4317도 그 안에 있다.
- 게시된 v0.15.0을 예약된 3865번으로 실행해 재현했다. 설치 마법사의 시작 단계는 16.2초 뒤 다른 프로그램을 확인하라고 안내했다. `start`는 이유 없이 실패했고 `serve.log`에는 아무것도 남지 않았다. `doctor`는 꺼진 Bridge와 구분하지 못했다.
- 고친 뒤 같은 포트에서 마법사의 시작 단계는 4.4초, `start`는 4.7초 만에 막힌 포트를 이유로 들었다. `serve`는 0.1초 안에 끝나면서 이유를 `serve.log`에 남겼고, `doctor`는 `port_refused`로 답했다.
- 검사를 쓰다가 설치 마법사의 **Chrome 확장 추가** 화면에서 실패 안내가 두 줄 뒤로 잘리고, 안내가 누르라고 한 **뒤로** 버튼이 그 화면에 없는 것도 찾아 고쳤다.
- 업데이트 검사에서는 `start-bridge.cmd`가 시작에 실패해도 종료 코드 0을 돌려주는 것을 찾았다. 화면에 이유를 보여 준 뒤 실행하는 `pause`가 코드를 덮었다. 이제 `diagnose.cmd`처럼 스크립트의 코드를 그대로 돌려준다.

### 게시 전 배포본 검사에서 찾은 것

- main CI가 만든 배포본으로 v0.15.0에서 업데이트해 보다가, 첫 수정이 새로 만든 문제를 찾아 게시를 멈췄다. 막힌 포트로 업데이트하면 `setup.ps1`은 이유를 알렸지만 새 실행 파일을 지우지 못하고 복구 폴더와 함께 남겼다. 이어서 안내대로 `-Port`를 붙여 다시 실행하면 `An unowned file blocks installation`으로 멈췄다.
- 막힌 포트에서 바로 돌아오게 바꾼 `start`가 자기가 띄운 `serve`보다 먼저 끝난 것이 원인이다. Windows는 실행 중인 파일을 지우지 못하게 한다. 실제 Windows에서 재 보니 `start` 직후 실행 파일을 지울 수 없는 시간이 8번 모두 있었다(58–138ms). v0.15.0은 10초를 기다렸기 때문에 이 문제가 없었다. 설치 마법사는 띄운 프로세스를 모두 끝낸 뒤 되돌리므로 해당하지 않는다.
- 이제 `start`는 `serve`가 끝난 것을 확인하고 돌아온다. 같은 측정에서 8번 모두 첫 시도에 지워졌다. 되돌리기도 잠깐 사용 중인 파일을 모두 합해 최대 10초 기다린다.
- 기록 없이 남은 파일이 이번에 설치할 내용과 똑같으면 `setup.ps1`과 설치 마법사가 이어서 쓴다. 내용이 다르면 지금처럼 멈추고 그 파일을 건드리지 않는다. 이 규칙이 없어서 v0.15.0도 중간에 끊긴 설치나 업데이트를 다시 실행하면 막혔다.

### 실제 Windows에서 확인한 것

- PowerShell 5.1에서 로컬로 만든 v0.15.1 패키지를 예약된 포트로 설치했다. `setup.ps1`이 이유를 알리고 되돌리는 것, `-NoStart`로 설치한 뒤 `start-bridge.cmd`와 `diagnose.cmd`가 이유를 보여 주는 것, `-Port`로 다른 포트로 옮긴 뒤의 진단, `uninstall.ps1 -RemoveData` 제거까지 확인했다.
- 다시 만든 패키지로, v0.15.0을 막힌 포트에서 업데이트한 뒤 다른 포트로 이어서 업데이트하는 과정을 8번 실행했다. 4번은 다른 설치 검사와 동시에, 4번은 Windows가 처음 보는 실행 파일로 했다. 8번 모두 되돌린 뒤 남은 파일이 없었고 다음 업데이트와 제거까지 끝났다. 막히지 않은 포트에서의 업데이트는 설치 ID·포트·토큰·설정·사용자 파일을 그대로 두었다.
- `serve_port_conflict` 9건과 설치 마법사의 관련 검사 2건을 실제 Windows 프로세스로 실행했다. 모두 3865번으로 실행됐고 건너뛴 것은 없다. 실행 파일을 바로 지울 수 있는지 보는 검사는 다른 검사가 도는 동안 20번 되풀이해 모두 통과했다.
- 시작 실패 안내를 두 화면에서 10·12.5·15·20pt로 찍은 8장을 직접 봤다. 이유와 해결 방법이 모두 보이고 잘림과 겹침이 없다. 모니터의 시스템 배율 설정은 바꾸지 않았다.

### 빌드와 회귀 검사

- Rust 단위 406건과 통합 191건이 통과했다. 자식 프로세스 도우미 1건은 개별 실행에서 제외한다. 포맷, Clippy 경고 0건, `node scripts/ci-checks.mjs`, MSVC release 빌드가 통과했다. 먼저 쓴 검사는 고치기 전 코드에서 실패했다.
- [PR #115](https://github.com/jihoon22-lee/agent-browser/pull/115)의 [첫 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/53060743972)에서 꺼진 Bridge와 막힌 포트를 구분하는 검사가 실패했다. GitHub의 Windows에서는 예약 목록의 첫 번호가 Windows 웹 서비스가 쓰는 80번이었고, `doctor`는 다른 프로그램이 쓰고 있다고 맞게 답했다. 아무도 응답하지 않는 포트만 고르게 검사를 고치고, 어느 포트로 실행했는지 로그에 남기게 했다.

## v0.15.0 — 화면 정리, 덜 멈추기, 기능 잇기, 게시 및 이 PC 운영 배포 완료 (2027-01-01)

`main` `42878b7`와 v0.14.1 게시본을 기준으로 진행했다. 범위와 사용자 결정은 [요구사항 원장](handoff.md)의 2026-12-31 합의에, 바뀐 동작은 [변경 기록](../CHANGELOG.md)에 있다. 합성 페이지·응답, 별도 브라우저 프로필과 시험 전용 폴더를 사용했다. 실제 계정·결제·외부 제출과 실모델 평가는 포함하지 않는다. 전역 하네스 설정은 변경하지 않았고, 운영 설치는 게시한 뒤에 업데이트했다.

### 게시 및 검증

- [PR #112](https://github.com/jihoon22-lee/agent-browser/pull/112)의 [최종 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/52970516355)와 병합 후 [main 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/52975186770)에서 Linux·Windows 작업이 각각 13개 모두 통과했다. PR의 마지막 커밋 `98a9b13`과 병합 커밋 `eb54102`의 Git 트리가 같다. 한국 시각 2026-12-31 23:08:54에 병합 커밋에 연결된 주석 태그 [v0.15.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.15.0)을 최신 릴리스로 게시했다.
- main CI의 `agent-browser-0.15.0-windows-x64.zip`(6,223,831B)과 `SHA256SUMS`(103B)를 게시했다. ZIP의 SHA-256은 `bc6790a75b088378a48c65fc53e2097cc6abbb33bbcc047e465400d2d1f93155`이고 체크섬 파일의 SHA-256은 `7bac079c2496a364f74c749a8e728454d9281d8d925d958235580965196c6681`이다. GitHub CLI와 로그인하지 않은 공개 다운로드 링크로 각각 받은 두 파일이 CI 원본과 바이트 단위로 일치했고 GitHub의 해시와도 일치했다. 패키지 매니페스트 72개 파일과 로컬 빌드의 확장 48개 파일에서 불일치가 없었다. 확장 매니페스트에서 v0.14.1과 달라진 항목은 버전 하나다. 제3자 고지는 191개 패키지다. 설치기와 Bridge에 Authenticode 서명은 없다.
- 실제 Windows에서 공식 v0.14.1 ZIP과 v0.14.0 ZIP을 각각 시험 전용 폴더에 설치하고 플레이북 2개, 예약 2개, 페이지 감시, 사이트 메모, 4행 중 2행을 처리한 표 작업, 로그인을 기다리는 실행과 설정을 만들었다. 게시 ZIP으로 업데이트하자 확장이 저절로 새로고침됐고 설치 ID·포트·페어링·바로 가기·사용자 파일이 그대로였다. 두 경우 모두 새 버전이 읽은 항목은 이전 버전이 답한 내용과 같았다. 실행하던 페이지가 없어진 표 작업만 실행 중에서 멈춤으로 바뀌었다. 로그인 카드에서 이어가기, 남은 2행, 예약 실행, 이전 버전이 보관한 플레이북으로 되돌리기까지 마쳤다. **제출·삭제 클릭 전 확인**은 **제출·삭제도**로, 신뢰 입력과 고급 브라우저 기능은 **정밀 조작**으로 이어졌다. 진단과 제거도 통과했다.
- 이 PC의 Windows Chrome 159.0.8154.113에서 기본 검사를 두 묶음으로 실행했다. 첫 묶음은 216건이 통과하고 8건을 건너뛰었다. 둘째 묶음은 214건이 통과하고 1건을 건너뛰었으며 J06이 실패했다. 검사를 고친 뒤 J06·T05와 탭 닫기 사례를 세 번씩 되풀이해 96건이 통과했다. 두 묶음은 표 작업의 멈춤 표시를 고치기 전 빌드로 실행했다. 고친 빌드로는 표·예약·대화 연계 33건을 다시 통과했고, 전체는 위의 GitHub 검사로 확인했다.
- 병합한 작업 브랜치를 로컬과 원격에서 삭제했다. Windows의 시험 전용 설치·프로필과 로컬 임시 패키지·시험 산출물을 정리했다.
- 게시 뒤 Dependabot의 [PR #114](https://github.com/jihoon22-lee/agent-browser/pull/114)를 병합했다. 테스트에서만 쓰는 `ws`를 8.23.0에서 8.23.4로 올린 변경이고 배포물에는 들어가지 않는다. 릴리스 커밋 위에서 [같은 13개 작업](https://github.com/jihoon22-lee/agent-browser/actions/runs/52975352775)이 모두 통과했다.

### 이 PC 운영 배포 (2027-01-01)

- 운영 설치(`C:\Users\USER\AppData\Local\AgentBrowser`)를 v0.14.0에서 v0.15.0으로 올렸다. GitHub에서 다시 받은 게시 ZIP의 SHA-256과 매니페스트 72개 파일을 대조하고 별도 폴더에 풀어 사용했다. 시작하기 직전에 연결된 확장, 진행 중인 세션, 기록된 관리 런타임이 모두 없었고 소유 파일 64개는 설치한 그대로였다.
- 먼저 운영 설치의 복사본에서 같은 설치기를 실행했다. 복사본의 설치 ID·경로·포트를 바꾸고 v0.14.0 Bridge를 켜 둔 채 업데이트하자, 설치기가 이전 Bridge를 멈추고 새 Bridge를 띄웠다. 토큰·페어링·프로필은 그대로였고 보관하거나 건너뛴 항목은 없었다. 복사본을 `uninstall.ps1 -RemoveData`로 제거한 뒤 운영 설치의 94개 파일은 처음과 해시가 같았다.
- 한국 시각 08:31에 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir C:\Users\USER\AppData\Local\AgentBrowser`로 업데이트했다. 소유 파일 75개의 해시가 모두 맞았다. 설치 ID, 포트 4317, 토큰(해시 비교), 페어링된 확장 ID, `data\config.json`, `data\runtime.json`, 자동 시작 바로 가기는 그대로다. 보관하거나 건너뛴 항목은 없고, 더 쓰지 않는 `app\0.13.0-43175ed036a8`은 설치기가 지웠다.
- 새 Bridge(PID 76556)가 4317에서 듣는다. `status`는 `serverVersion: 0.15.0`, `doctor --json`은 `ok: true`에 오류 0건, OpenCode 2.6.7 `verified`다. 경고 4건(`extension`, `opencode`, `mcp`, `model`)은 업데이트 전과 같다. 업데이트 전후 모두 연결된 Chrome 확장이 없어, 확장이 저절로 새로고침되는 것은 이 PC에서 관찰하지 않았다.

### 실제 Windows에서 확인한 것

- Windows Chrome 159.0.8154.113에서 MSVC x64 release Bridge로 사이드 패널(400px 밝은 테마, 320px 어두운 테마)과 설정 여섯 묶음을 열어 화면으로 확인했다. 옮긴 기능을 [사용 안내의 표](user-guide.md#화면-구성)대로 하나씩 눌러 찾았고, 메뉴와 안내 글이 잘리지 않았으며 콘솔 오류는 없었다.
- 공식 배포 파일의 Pi 1.10.0·OMP 19.8.0·OpenCode 2.6.3을 GitHub 해시와 대조해 임시 폴더에 두고 `native-harness.config.ts` 17건을 모두 통과했다. 응답은 로컬 합성 서버가 냈다. 탭 연결과 입력, 실행 중 이름 변경, 승인·거절·기록, 취소 뒤 늦은 승인 거절, 네 대화의 탭 소유권, 질문·권한 전달, 워커가 죽은 뒤의 복구, 모델·추론 선택을 확인했다. 하네스를 WSL에서 실행하는 조합은 Windows에서 WSL을 부르는 연결이 `Wsl/Service/0x8007274c`로 자주 끊겨 이번에는 확인하지 못했다.

### 빌드와 회귀 검사

- Rust 단위 405건과 통합 186건이 통과했다. 자식 프로세스 도우미 1건은 개별 실행에서 제외한다. 포맷과 Clippy 경고 0건, MSVC release 빌드가 통과했다. 플레이북과 표 실행은 가짜 확장을 붙인 새 테스트 24건으로 검사한다. 먼저 쓴 15건은 바꾸기 전 엔진에서 모두 실패했다.
- Vitest 150개 파일 2,345건, 자동화 커버리지 대상 19개 파일 551건, 대형 표 검사 3건, Node 195건, Python 패키지 검사 4건이 통과했다. 초기 JS는 625,784B, 전체는 1,339,259B다(한도 630,000B·1,340,000B).
- Linux Chromium 156.0.8078.4에서 기본 432건과 다운로드 3건이 통과했다. GitHub의 Windows Chrome 159.0.8154.59에서는 기본 436건, 다운로드 3건, 북마크 2건이 통과했다. Windows 설치 엔진 85건과 설치 마법사 37건, PowerShell 설치·업데이트·제거와 패키지 검사도 통과했다([검사 기록](https://github.com/jihoon22-lee/agent-browser/actions/runs/52970516355)).
- 패널이 보내는 요청을 0.25초씩 늦춘 채 패널·자동화 121건을 Linux에서 한 번 더 실행해, 저장이 끝나기 전에 결과를 읽는 검사가 더 없는지 확인했다. 120건이 통과했다. 남은 H08에서는 표 작업 페이지가 닫히며 보내는 멈춤 신호가 지연에 묻혔고, 신호를 보내지 못한 채 사라진 페이지의 작업이 실행 중으로 남는 문제를 여기서 찾아 고쳤다.

### 검사하면서 고친 문제

- 기다리는 예약이 있을 때 Chrome 연결 확인이 세 번에 한 번꼴로 빠졌다. 네 번 이어지면 차례를 기다리던 예약을 놓친 예약으로 처리할 수 있어, 매 주기에 확인하게 했다.
- 페이지가 연 새 탭이 다른 사이트의 로그인 화면이면 저장된 비밀번호를 입력할 수 있었다. 이제 플레이북의 사이트나 그 탭을 연 페이지의 사이트에서만 입력하고, 아니면 사용자에게 넘긴다. 멈춘 실행이 이어가려고 남긴 페이지 값이 목록과 알림에 실리던 것도 뺐다.
- Windows에서 `\\localhost\C$` 같은 공유 경로로 Bridge 자신의 설정 파일을 표로 열 수 있었다. 공유로 돌아 들어와도 같은 폴더면 열지 않는다. 다른 네트워크 폴더는 그대로 열린다.
- 새 질문 창 파일이 두 패키지 스크립트의 허용 목록에 없어 릴리스 패키지를 만들지 못했다. 목록에 넣고, Linux에서 확장을 빌드한 직후 빠진 파일을 알리는 검사를 더했다.
- 표 작업은 확인할 행이 생기지 않는 한 그 페이지가 닫히며 보내는 신호로만 멈춤이 됐다. Chrome이 강제로 꺼지거나 행과 행 사이에 Bridge가 다시 시작돼 신호가 오지 않으면, 실행하는 페이지가 없는데도 목록에 실행 중으로 남았다. 이제 10초 넘게 다음 행을 요청하는 페이지가 없으면 멈춤으로 알리고, 잠들었던 탭이 돌아오면 그대로 이어진다. 저장된 작업은 바꾸지 않는다.
- Windows에서만 실패한 검사 다섯 가지(B10·F4·J06·T05·K02)는 제품이 아니라 검사가 기다리지 않은 탓이었다. T05는 v0.14.0과 v0.14.1에서도 GitHub의 Windows 검사 여섯 번 중 세 번을 15초 주기의 정리에 기대어 통과했다. 이 PC에서는 사이드 패널이 0.36초에 걸쳐 닫히고 열림·닫힘 이벤트가 60번 모두 왔다. 실패한 GitHub 실행은 패널을 여닫는 데 0.2초만 썼다. 그 환경에 닫히는 애니메이션이 없어 열림 이벤트보다 먼저 닫혔을 가능성이 크지만 직접 확인하지는 못했다. 열림 이벤트를 기다린 뒤 닫게 하자 1.3초에 통과했다.

## v0.14.1 — 승인 절차와 오탐 개선, 게시 완료 (2026-12-29)

승인된 작업은 `main` `7d6042c`와 v0.14.0 게시본을 기준으로 진행했다. 합성 페이지·응답, 별도 브라우저 프로필과 임시 설치 경로를 사용했다. 실제 계정, 결제, 외부 제출과 실모델 평가는 포함하지 않는다. 운영 설치와 전역 하네스 설정은 변경하지 않았다.

### 게시 및 검증

- [PR #111](https://github.com/jihoon22-lee/agent-browser/pull/111)의 [최종 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/52464477569)와 병합 후 [main 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/52466574626)에서 Linux·Windows 작업이 각각 13개 모두 통과했다. PR의 마지막 커밋 `df66e5f`와 병합 커밋 `084cc70`의 Git 트리가 같다. 한국 시각 2026-12-29 16:14:18에 병합 커밋에 연결된 주석 태그 [v0.14.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.14.1)을 최신 릴리스로 게시했다.
- main CI의 `agent-browser-0.14.1-windows-x64.zip`(6,043,318B)과 `SHA256SUMS`(103B)를 게시했다. ZIP의 SHA-256은 `98dfda0a83401d3c6196c2f0ea3f2ad49a4468673f9c88b00dafb2bf8536b619`이고 체크섬 파일의 SHA-256은 `096c4e7b59bdf3e59eb2e1b750f6eba14e4c2cfd6d990dfcf42cf297631acc51`이다. GitHub CLI와 로그인하지 않은 공개 다운로드 링크로 각각 받은 두 파일이 CI 원본과 바이트 단위로 일치했고 GitHub의 해시와도 일치했다. 패키지 매니페스트 61개 파일과 로컬 빌드의 확장 37개 파일에서 불일치가 없었다. 제3자 고지는 191개 패키지다. 설치기와 Bridge에 Authenticode 서명은 없다.
- 실제 Windows에서 PowerShell 5.1로 같은 ZIP을 풀고 파일별 체크섬과 Bridge 버전을 대조했다. 첫 업데이트 검사는 격리된 v0.14.0 설치를 준비하던 중 명령 실행 시간이 초과됐다. 같은 배포 파일로 다시 실행해 기존 설치 진단, 자동 시작 충돌, 페어링, 업데이트, 설치 ID와 타사 바로 가기 보존, 재시작·진단·제거를 모두 확인했다.
- main CI에서 Linux Chromium 기본 403건과 다운로드 3건, Windows Chrome 기본 407건과 다운로드 3건·북마크 2건이 통과했다. Windows 설치 엔진 85건과 설치 마법사 37건도 통과했다.
- 게시 ZIP의 Bridge와 확장으로 Windows Chrome의 주요 시나리오 25건을 다시 통과했다. 중복 재개·문서 교체·인증 후 재개·임시 탭 정리와 일반 클릭 승인을 각 100회 반복했으며 오동작은 없었다.
- 게시 ZIP으로 실제 하네스의 요청 처리 중 이름 변경을 추가 검사했다. Windows의 OpenCode·Pi·OMP와 WSL의 OMP가 첫 시도에 통과했다. WSL의 Pi는 세 번째 시도에 통과했다. WSL의 OpenCode 2.6.7은 첫 네 번의 시작에 실패했고, 같은 해시의 Bridge를 짧은 시험 경로에 복사한 다섯 번째 시도에서 통과했다. 원래 경로에서 추가로 두 번 실행했을 때는 WSL 사전 검사에서 멈췄다. 이름 변경에 도달한 여섯 조합에서는 실행 인스턴스와 요청이 유지됐고 이어서 탭 읽기와 입력까지 완료했다.
- 병합한 작업 브랜치를 로컬과 원격에서 삭제했다. Windows의 시험 전용 설치·프로필과 로컬 임시 패키지·시험 산출물을 정리했다. 이 PC의 운영 설치는 그대로 유지했다.

### 확인과 인계

- Linux Chromium 156.0.8078.4와 Windows Chrome 159.0.8154.113에서 [승인·재개 시나리오](testing.md)를 실행했다. Windows Node 24.18.1이 MSVC x64 release Bridge를 실제 Windows 프로세스로 시작했다.
- 인증 안내문, 숨긴 인증 폼, 결제 내역과 페이지 이동에서 확인 요청이 없었다. 활성 로그인·OTP·CAPTCHA에서는 직접 처리 전 실행을 멈췄다. 결제·송금·주문 확정으로 분류한 동작은 일반 제출·삭제 확인을 꺼도 한 번씩 확인했다. 일반 제출·삭제 확인은 기본 꺼짐을 유지한다.
- Windows에서 중복 재개, 승인 뒤 문서 교체, OTP 처리 후 배치 재개, 빈 편집창 임시 탭 정리를 각각 100회 실행했다. 이중 제출, 이전 문서 승인 적용, 동일 배치의 일반 제출 재승인과 잔여 임시 탭이 각각 0건이었다. 일반 클릭 확인 U03에서도 승인 100회에 의도하지 않은 실행이 없었다. 직접 편집한 후 내용을 지운 탭은 보호했다.
- OpenCode v2 합성 서버의 동시 대화 세 개에서 확인 요청 하나를 소유 대화 또는 공통 알림 한 곳에 표시하고 다른 대화의 권한 요청은 유지했다. 프로필 이름을 바꿀 때 OpenCode 이벤트 스트림을 다시 연결하지 않았고 Pi·OMP 프로토콜 대역의 인스턴스와 요청 ID도 유지했다. 요청은 모두 완료됐다.

### 빌드와 회귀 검사

- `cargo test --offline --locked --workspace`에서 단위 370건과 통합 177건이 통과했다. 자식 프로세스 도우미 1건은 개별 실행에서 제외한다. `cargo fmt --all -- --check`, `cargo clippy --offline --locked --workspace --all-targets -- -D warnings`와 `cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc -p agent-browser-bridge`가 통과했다. 첫 Rust 회귀에서 같은 밀리초에 백업한 플레이북의 순서가 뒤바뀌는 문제를 찾아 수정 버전 순으로 정렬했다. 최근 3개 버전과 순차 복구를 검증했다.
- Extension 빌드, E2E 타입 검사, Biome 린트 335개 파일이 통과했다. Vitest 144개 파일 1,902건, 자동화 12개 파일 176건(라인 98.51%, 분기 83.42%), 대형 표 스트레스 검사 3건이 통과했다. 로컬에서 인증 응답을 기다리는 고정 시간 안에 처리가 끝나지 않은 사례는 해당 파일과 전체를 다시 실행해 통과했다. 초기 JS 615,334B, 전체 1,269,199B다.
- Node 195건, Python 패키지 검사 4건과 `node scripts/ci-checks.mjs`가 통과했다. Windows PowerShell 5.1과 WSL에서 각각 만든 후보 ZIP의 매니페스트 61개 파일, 로컬 확장 37개 파일, 제3자 고지 191개 패키지를 대조했다. 확장 매니페스트에서 v0.14.0과 달라진 항목은 버전 하나다.
- Linux Chromium의 첫 전체 실행에서 402건이 통과했고 20만 셀 표 검사 R24b가 응답 제한 10초를 넘겼다. 이 검사는 같은 시간 제한의 단독 실행과 두 번째 전체 실행에서 통과했다. 두 번째 전체 실행에서 401건이 통과했다. D02에서는 탭 이름에 표시되는 작업 수를, J23에서는 팝업 닫힘을 처리한 뒤 Bridge가 선택한 탭을 확인하도록 검사를 고쳤다. 관련 5개 사례를 Linux에서 세 차례씩, Windows에서 한 차례씩 모두 통과했다. 별도 활성화한 다운로드 3건, 북마크 2건, 뒤로 가기 캐시 4건을 포함해 결과 파일에서 서로 다른 412개 시나리오의 통과를 확인했다.
- Windows 대상 검사 25건은 첫 실행과 최종 빌드에서 모두 통과했다. 중간 재실행 두 번은 WSL 연결이 끊겨 통과 횟수에 포함하지 않았다.
- Windows PowerShell 5.1에서 JSONC, 진단, 설치·업데이트·롤백·제거, 런타임 정리, 패키지 허용 목록·체크섬·재현성, Pi·OMP 등록과 보존을 검사했다. 공식 v0.14.0 ZIP에서 설치한 별도 경로에 v0.14.1 후보로 업데이트해 설치 ID·타사 바로 가기 보존, 재시작·진단·제거를 확인했다. 관리 경로에서 설치·재설치·시작·제거를 통과했다. 실제 Windows에서 설치 경로 선택과 고급 설정 화면을 10·12.5·15·20pt로 캡처해 한글·버튼·스크롤 표시를 직접 확인했다. WSL 설정 보존과 프로필 발견 검사는 첫 실행에서 시간 초과가 발생해 별도 실행으로 통과를 확인했다.
- Windows 설치 엔진 85건과 설치 마법사 36건이 통과했다. 로컬 시험 폴더가 깊어 세 검사에서 .NET의 경로 길이 제한에 걸렸다. 제품 설치 조건은 바꾸지 않고 짧은 임시 시험 경로에서 전체를 다시 실행했다. 화면은 실제 Windows의 설치 창에서 글꼴 크기를 바꿔 확인했으며 모니터의 시스템 배율 설정은 변경하지 않았다.

### 동시 대화와 하네스

- 네 대화가 있는 상태에서 확장 워커를 재시작하자 연결 중이던 Pi·OMP 패널이 다른 패널에서 마지막으로 연 OpenCode 프로필로 전환되고 최종 응답이 나타나지 않았다. 두 실패 테스트로 재현했다. 복구할 때 패널의 프로필·작업 폴더·세션을 우선하고 연결 중 선택을 덮어쓰지 않도록 수정했다. Windows에서 별도의 세 패널과 네 대화로 원래 프로필, 작업 탭과 최종 응답이 유지됨을 확인했다.
- OMP 19.8.11과 실제 Bridge를 연결했을 때 모델에 개별 도구 이름이 보이지 않았다. 같은 합성 MCP 서버에서 도구를 하나와 14개로 바꿔 재현했다. [OMP의 기본 그룹화](https://github.com/can1357/oh-my-pi/blob/v19.8.11/docs/mcp-config.md#large-servers-as-namespaces)를 AgentBrowser의 임시 설정에서만 끄고 19.8.0과 19.8.11의 합성 모델 요청에서 `mcp__agentbrowser_browser_tabs`를 확인했다. 기존 승인 정책과 전역 설정은 그대로다.
- Windows Chrome에서 `native-harness.config.ts`의 탭·이름 변경, 거절·승인·기록, 취소 후 늦은 승인 거절, 네 대화의 탭 소유권, 질문·권한 전달 10개 사례를 실행했다. Windows의 OpenCode 2.6.3, Pi 1.10.0, OMP 19.8.0에서 10건 모두 통과했다. 이름 변경 전후 대화 ID와 요청 ID, OpenCode 시험용 실행 기록의 실행 ID, Pi·OMP의 워커 인스턴스가 같았다.
- Ubuntu의 OpenCode 2.6.7, Pi 1.11.0, OMP 19.8.11에서도 같은 10건을 통과했다. 최신 Bridge로 6건은 첫 실행에, 4건은 재실행에 통과했다. Windows에서 실행한 Bridge와 Chrome을 사용하고 하네스만 WSL에서 실행했다. OpenCode 2.6.3과 OMP 19.8.0의 탭 읽기·입력도 별도 확인했다. WSL의 Windows 실행 파일 호출, 버전 확인, 합성 서버 준비, OpenCode의 MCP 연결이 간헐적으로 실패했다. OpenCode의 새 세션 버튼이 활성화되기 전에 검사 제한 시간이 끝난 경우도 있었다. 합성 시험에서만 버튼 준비를 명시적으로 기다리고 실패한 사례를 격리해 다시 실행했다. Windows에서 Ubuntu 호출과 Ubuntu에서 같은 Windows Bridge의 버전 확인을 번갈아 총 12회 실행해 통과했다. 제품의 시간 제한과 호스트의 WSL 설정은 바꾸지 않았다.
- WSL 연동은 실행마다 결과가 달랐다. 위 10건을 별도로 연속 실행했을 때 4건이 통과했고 6건은 실행 준비, 버전 검사, 하네스나 합성 서버와의 연결 중에 실패했다. 이때 Windows에서 Ubuntu의 `/bin/echo` 호출은 6회 중 5회, Ubuntu에서 Windows Bridge의 `--version` 호출은 6회 중 1회 성공했다. Windows `cmd.exe`와 v0.14.0·v0.14.1 Bridge를 번갈아 호출했을 때 세 명령 모두 4회 중 3회 성공했다. main 패키지로 추가 확인한 Ubuntu 호출은 6회 중 6회, Windows Bridge 버전 호출은 6회 중 4회 성공했다. 같은 게시용 실행 파일을 원래 시험 경로와 짧은 경로에서 번갈아 호출한 결과는 각각 6회 중 5회, 6회 중 4회 성공이었다. 두 경로 모두 연결 오류가 나타났고 원인은 확정하지 못했다.

[PR #111](https://github.com/jihoon22-lee/agent-browser/pull/111)의 첫 실행에서 V2-14가 다른 대화에서 실행 중인 요청도 하나의 객체에 들어 있다고 가정해 실패했다. 해당 대화의 요청만 대조하도록 고친 뒤 [재검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/52454568399)에서 13개 작업을 통과했다. 패널 복구를 수정한 [중간 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/52460125152)도 13개 작업을 통과했다.

## v0.14.0 — 게시 및 이 PC 운영 배포 완료 (2026-12-28)

[PR #110](https://github.com/jihoon22-lee/agent-browser/pull/110)을 [main a9efad7](https://github.com/jihoon22-lee/agent-browser/commit/a9efad7033bf6a11474b04c6d213a09e99571302)에 스쿼시 병합했다. [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/52184779170)와 [main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/52186772372) 모두 첫 시도에 Linux·Windows 13개 작업을 전량 통과했고, PR 검증 트리(`a2c7655`)와 병합 트리(`a9efad7`)가 0바이트 차이로 일치했다. 이 커밋에 주석 태그 `v0.14.0`을 붙여 한국 시각 2026-12-28 08:31:49(`2026-12-27T23:31:49Z`)에 [최신 릴리스](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.14.0)로 게시했다.

- main CI의 Windows 패키지에서 `agent-browser-0.14.0-windows-x64.zip`(6,004,557B — v0.13.0 6,078,239B 대비 -73,682B)과 `SHA256SUMS`(103B)를 게시했다. ZIP SHA-256은 `6322ca6eea58b0e16aa62cb5ec67142f858fbdb28a22c7f1f352c3dcfe5d9491`, `SHA256SUMS` digest는 `63008972508807ecd3e046b05e642be4ea56b4fad5c22e42c6200ffdc60b10a9`이다. 두 실행 파일에는 Authenticode 서명이 없다. `gh release download v0.14.0`으로 재다운로드한 두 파일이 main CI 원본과 바이트 단위로 일치함을 확인했고, Windows PowerShell 5.1 `Expand-Archive`로 해제한 매니페스트 61개 파일(불일치 0건)·확장 37개 파일(로컬 빌드와 불일치 0건)·제3자 고지 191건(`@a2ui/*` 0건 · `zod` 0건)·확장 권한(v0.13.0과 동일)을 대조했다.
- 기존 운영 Windows 설치(`C:\Users\USER\AppData\Local\AgentBrowser`, v0.13.0)가 유휴 상태(연결된 Chrome·실행 중인 OpenCode·MCP 없음)임을 확인한 뒤, 한국 시각 2026-12-28 08:35에 재다운로드한 공식 게시본의 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir C:\Users\USER\AppData\Local\AgentBrowser -Quiet`로 업데이트했다. 설치 ID(`66f2e6619f4f426cbc521188a5dee9f0`), 포트(`4317`), `data\config.json`, `data\runtime.json`, `data\.agent-browser-data-owner.json`, 자동 시작 바로 가기(`AgentBrowser.lnk`)가 업데이트 전후 보존됐다.
- 설치된 소유 파일 64개(`app\0.14.0-678be57ae68e\browser-bridge.exe` 포함) 전체의 SHA-256 불일치는 0건이며, 실행 중인 Bridge(`PID 60680`, `browser-bridge 0.14.0`)·설치 상태·확장 파일(`0.14.0`)이 모두 일치한다. 운영 설치의 `browser-bridge.exe doctor --json` 결과는 `ok: true`, 오류 0건, `bridge` 항목 `Authenticated Bridge 0.14.0 · 127.0.0.1:4317`, `compatibility` 항목 OpenCode `2.6.7` `verified`, `panicLog.present: false`이며, Chrome·OpenCode 미연결 경고 4건(`extension`, `opencode`, `mcp`, `model`)은 업데이트 전후 동일했다. 첫 사후 진단 도중 발생한 실제 WSL2 vsock 간헐 지연에서도 `WSL_VSOCK_TRANSIENT` 자동 백오프 재시도가 정상 동작함을 확인했다.
- 병합한 `feat/v0.14.0-quality-and-polish` 브랜치를 로컬·원격에서 삭제하고, 임시 다운로드·압축 해제 폴더, Windows 시험 폴더(`AgentBrowser-dev\testing`), 임시 E2E 아티팩트·벤치마크 결과·`release/` 및 로컬 `target/` 산출물을 정리했다.

기준선은 `main` `ce2c3a9`와 v0.13.0 게시본이다. 계획 원장, [브라우저 지원 범위](browser-capabilities.md), [변경 기록](../CHANGELOG.md)을 함께 본다.

### 로컬 및 실제 Windows 검증 (2026-12-27~28)

- **Linux 단위·빌드·계약·린트:**
  - Rust: `cargo fmt --all -- --check`, `cargo clippy --offline --locked --workspace --all-targets -- -D warnings`, `cargo test --offline --locked --workspace`(단위 369건 + 통합 172건 = **541건 통과**, 자식 프로세스 보조 1건 제외), `cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc --bin browser-bridge` 통과.
  - Extension: `tsc --noEmit` + Vite + content 빌드, `check-extension-size.mjs`(`extension/dist` 총 **1,258 KB** [v0.13.0 1,760 KB 대비 -502 KB], 초기 JS 612 KB ≤ 630 KB, `chunks/a2ui-*.js` **0 KB**), `pnpm --filter agent-browser-e2e check`, Biome 린트 330파일(0오류), Vitest **142파일 1,791건**, `test:automation` **10파일 81건**(V8 커버리지 라인 **98.64%** · 분기 **82.27%** · 함수 **93.55%**), `test:stress` 3건, Vite 없는 직접 TS 로드 3건 통과.
  - 제3자 고지: `node scripts/generate-third-party-notices.mjs` **191패키지**(v0.13.0 214건 대비 -23건, `@a2ui/*` 0건 · `zod` 0건 — GitHub Dependabot Zod 알림 2건 해소).
  - Node·Python·문서·워크플로: `ci-checks.test.mjs`·`compat-probe.test.mjs`·`upstream-compat-report.test.mjs` 17건, 합성 Node 회귀 **180건**(신규 `workplace-bench/tasks.test.mjs` 포함), `package_release_test.py` 4건, `ci-checks.mjs`(로컬 Markdown 40파일 · 패키지 문서 7건/22목록 · `docs/compatibility.md` 드리프트 0건), `actionlint` 1.7.12(0오류), `git diff --check` 통과.
- **Linux Chromium Playwright E2E:** 전체 394건 중 활성 **385건 통과**(9건 선택 권한 스킵) + 선택 다운로드 권한(`A07|A24|P01`) 3건 통과 = **총 388건 통과**(`W21`/`W21b` 자체 순수 React A2UI 대비·네이티브 `<dialog>` 모달·320/400/440px 오버플로 0, `self-heal-patch`, `soak-endurance` 포함) + `bench:browser` 통과.
- **실제 Windows x64 검증 (`browser-bridge.exe` release, Windows Chrome `159.0.8154.113`, Microsoft Edge `159.0.4402.55`):**
  - Windows Chrome E2E: `automation-v012.spec.ts`(`A120`), `browser-quality.spec.ts`(`Q01~Q13`), `self-heal-patch.spec.ts`, `soak-endurance.spec.ts` 전량 통과.
  - Windows Microsoft Edge E2E(`windows-run.ts --browser edge`): `browser-quality.spec.ts`(`Q01~Q13`), `self-heal-patch.spec.ts`, `soak-endurance.spec.ts` 전량 통과(실제 `msedge.exe` 로드·제어 확인).
  - **Windows Chrome 50표본×3세트 성능 벤치마크 (`AB_METRICS_SAMPLES=50`, `AB_METRICS_REQUIRE_QUALITY=1`, 모든 실제 상태 오라클 통과, 중앙 p95 기준):**
    - DOM 모드(3세트×50표본): `tabs` **3.3ms**(p50 1.8ms, 목표 ≤5ms), `fill` **10.7ms**, `snapshot-100` **9.9ms**, `snapshot-1000` **18.9ms**, `snapshot-5000` **44.0ms**(p50 36.7ms, v0.12.2 65.5ms 대비 **-32.8%**, 목표 ≤50ms), `query-miss-5000` **36.2ms**, `click-dom-change` **125.6ms**(p50 112.3ms), `click-no-change` **1034.2ms**(1,000ms 지연 이동 계약 유지).
    - 신뢰 입력 모드(3세트×50표본): `tabs` **2.8ms**(p50 1.8ms, v0.12.2 6.4ms 대비 **-56.3%**), `fill` **11.8ms**, `snapshot-100` **12.2ms**, `snapshot-1000` **20.8ms**, `snapshot-5000` **46.6ms**(p50 40.1ms), `query-miss-5000` **43.3ms**, `click-dom-change` **141.2ms**(p50 125.8ms), `click-no-change` **1048.9ms**.
    - 대형 DOM 관찰: 5,000행 생성 직후 즉시 읽기와 10,000행 프레임 안정화 후 전체·뷰포트·자동 증분 읽기는 Linux Chromium·Windows Chrome·Windows Edge 모두 100% 통과했다. 10,000행 `innerHTML` 직후 0ms 대기의 경우 확장 없는 Windows Chrome 159(`--headless=new`) 자체에서도 브라우저-렌더러 IPC 지연이 최대 ~11.1초 관측되며, `handlers.ts`가 최상위 전체 스냅샷에 Bridge `replyWithinMs`(14.5초) 예산을 활용해 Windows Chrome에서는 연속 통과했으나 Edge `--headless=new`에서는 브라우저 자체 첫 페인트 지연에 따라 `retry: "safe"` 시간 초과가 발생할 수 있다.
  - **Windows 장기 상주 내구성 계측 (`scripts/measure-endurance.ps1`, 격리 `browser-bridge.exe` 20초·5초 간격 3회):** `ok: true`, 초기/최종 RSS **9.64 MB**(증가 `0.00~0.01 MB`, private `2.38 MB`), 핸들 **133 유지**(증가 `0`), 유휴 CPU `0.00s`, `panic.log` 미생성.
  - **Windows PowerShell 5.1 & C# 설치기/GUI 회귀:** `scripts/build-release.ps1 -SkipBuild` ZIP 생성, `jsonc.tests.ps1`, `diagnostics.tests.ps1`, `security-review.tests.ps1`, `package.tests.ps1`(허용 목록·체크섬·재현 ZIP·`-File` 설치/재설치/제거), `harness-profiles.tests.ps1`, `NativeEngineTests` **85/85**(배포 경계 7건 포함), `SetupFlowTests` **36/36**, `ManagedPathTests` **3/3**, `SetupDisplayTests` **10·12.5·15·20pt `PrintWindow` PNG 육안 확인 완료**(설치 위치·확장 추가·실행 환경·고급 설정 한글 표시·잘림·겹침 없음), `NativeCoreTests` 통과.
  - **WSL→Windows `interop-check.mjs`:** `standard-path: PASS (windows-breakaway)` 및 `korean-space-path: PASS (windows-breakaway)` 통과.
- **격리된 허용 모델 실제 평가 (OpenCode v2.6.7, `codemode off`, 전역 설정 미변경 · 공급자/모델/원문 비노출):**
  - **로컬 실무 웹앱 20과제(`wp-01`~`wp-20`) × 3회:** **60/60 (100.0%)** 통과 — 중앙 4모델스텝, 3도구호출, 9,384토큰, 21.1초.
  - **로컬 기존 합성 6과제 × 3회:** **18/18 (100.0%)** 통과 — 중앙 7모델스텝, 6도구호출, 10,026토큰, 27.3초.
  - **Online-Mind2Web 100과제 × 1회 (고정 커밋 `7cde728f`, 도달성 프로브 부족분 0건, WebJudge 채점, `judgeError 0`·`notExecutable 0`):**
    - 전체 성공률 **70/100 (70.0%)** *(실행 중 HTTP 403 차단 4건 제외 시 **70/96 = 72.9%**)* — `easy` **21/27 (77.8%)**, `medium` **36/48 (75.0%)**, `hard` **13/25 (52.0%)**.
    - 중앙 소요 시간 **125.3초**(기준 에이전트 129.5초 대비 단축, `hard` **150.4초** vs 243.4초), 중앙 18모델스텝·17도구호출·62,839토큰.
    - 도구 호출 실패율 **12.56%**(307/2,445 호출), 첫 호출 성공률 **100/100**, 미충족 오탐(`unmetButOk`) **0건**, 가림 제어 후보 제시 42/58건(후보 클릭 실패 **0건**).
  - **Online-Mind2Web 경계 30과제 × 3회 (`easy` 5 · `medium` 11 · `hard` 14 — 1회차 비차단 실패 27건 + 최고난도 통과 3건, WebJudge 채점, `judgeError 0`):**
    - 회차별 성공: 1회차 `3/30`, 2회차 **11/30**(도구 실패율 14.22%, 1,118호출, 가림 후보 클릭 실패 0건), 3회차 **12/30**(도구 실패율 12.68%, 1,017호출, 가림 후보 클릭 실패 0건).
    - 3회 종합: **pass@3 13/30 (43.3%)**, 다수결(≥2/3) **10/30 (33.3%)**, 최고난도 통과 3건 전량 **3/3 일관 통과**, 100과제 환산 pass@3 **80/100**.
- **미검증·알려진 제한:** 물리 모니터의 Windows OS 배율(125%/150%) 실시간 전환, 실제 PC OS 절전/복귀, 로그아웃 후 재로그인, 사용자 운영 Chrome/Edge 프로필의 확장 수동 새로고침 및 실제 UI 조작, 실행 파일 Authenticode 서명 없음.

## v0.13.0 — 게시 및 이 PC 운영 배포 완료 (2026-12-26)

[PR #109](https://github.com/jihoon22-lee/agent-browser/pull/109)을 [main 231db2f](https://github.com/jihoon22-lee/agent-browser/commit/231db2fcb2b210126f5bc973a70048b3f65bb792)에 병합했다. 첫 PR 실행([51937407674](https://github.com/jihoon22-lee/agent-browser/actions/runs/51937407674))에서 Windows Chrome E2E 샤드 2의 `W11`(105개 하위 세션 트리)이 `OpenCodeV2Adapter.listChildren`의 `limit=100` 페이지네이션 누락으로 실패함을 확인하고, `cursor.next` 페이지네이션과 회귀 테스트를 보완해 최종 [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/51939514374)와 [main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/51941089714) 모두 13개 작업을 통과했다. PR 검증 트리(`6cefb16`)와 병합 트리(`231db2f`)가 0바이트 차이로 일치했다. 이 커밋에 주석 태그 `v0.13.0`을 붙여 한국 시각 2026-12-26 20:45:27에 [최신 릴리스](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.13.0)로 게시했다.

- main CI의 Windows 패키지에서 `agent-browser-0.13.0-windows-x64.zip`(6,078,239B)과 `SHA256SUMS`(103B)를 게시했다. ZIP SHA-256은 `39e3ecc8448a10b7619c707197d51559e5aebaa420207b0c6dd3737a81589abc`, `SHA256SUMS` digest는 `dde7e3c3ee5df24b3a199b3f5e385b6653194658db4f689b2ce88f86458e0904`이다. 두 실행 파일에는 Authenticode 서명이 없다. `gh release download v0.13.0`으로 재다운로드한 두 파일이 main CI 원본과 바이트 단위로 일치함을 확인했고, Windows PowerShell 5.1 `Expand-Archive`로 해제한 매니페스트 51개 파일(`docs/compatibility.md` 포함, 불일치 0건)·확장 27개 파일(로컬 빌드와 불일치 0건)·제3자 고지 214건·확장 권한(v0.12.2와 동일)을 대조했다.
- 기존 운영 Windows 설치(`C:\Users\USER\AppData\Local\AgentBrowser`, v0.12.2)가 유휴 상태(연결된 Chrome·실행 중인 OpenCode·MCP 프로세스 없음)임을 확인한 뒤, 한국 시각 2026-12-26 20:46:44~20:47:07에 재다운로드한 게시본의 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir $agentBrowserInstall -Quiet`로 업데이트했다. 설치 ID(`66f2e6619f4f426cbc521188a5dee9f0`), 포트(`4317`), `data\config.json`, `data\runtime.json`, `data\.agent-browser-data-owner.json`, 자동 시작 바로 가기(`AgentBrowser.lnk`) 해시가 업데이트 전후 비트 단위로 보존됐다.
- 설치된 소유 파일 54개(`app\0.13.0-43175ed036a8\browser-bridge.exe`·`docs\compatibility.md` 포함) 전체의 SHA-256 불일치는 0건이며, 실행 중인 Bridge(`PID 64820`)·설치 상태·확장 파일이 모두 `0.13.0`이다. 운영 설치의 `browser-bridge.exe doctor --json` 결과는 `ok: true`, 오류 0건이며 신규 `compatibility` 항목이 OpenCode `2.6.7`을 `verified`(`OpenCode 2.6.x 실측 검증 마이너 라인입니다.`)로 판정했다. Chrome·OpenCode 미연결 경고 4건(`extension`, `opencode`, `mcp`, `model`)은 업데이트 전후 동일했다.
- 병합한 `feat/v0.13.0-continuous-compat` 브랜치를 로컬·원격에서 삭제하고, 임시 다운로드·압축 해제 폴더, 임시 E2E 아티팩트 및 로컬 `target/` 산출물을 정리했다.

기준선은 `main` `943b7a9`와 v0.12.2 게시본이다. 계획 원장, [하네스 호환성 매트릭스](compatibility.md), [변경 기록](../CHANGELOG.md)을 함께 본다.

### 로컬 검증 (2026-12-26)

- **대표 업스트림 바이너리 16종 격리 실측 (`scripts/compat-probe.mjs`, LLM 호출 0회, SHA-256 검증):**
  - OpenCode `2.2.7`, `2.3.0`, `2.3.1`, `2.3.2`, `2.4.0`, `2.4.6`, `2.5.1`, `2.6.7`(로컬) — `/api/experimental/automation`은 `2.3.1`부터, `/api/experimental/session/{sessionID}/context/usage`는 `2.4.6`부터 도입됨을 실측 확인.
  - Pi `1.8.0`, `1.9.1`, `1.10.0`, `1.11.0`(로컬), `1.12.0` — 전 버전 `pi.registerMcpServer` 및 필수 RPC 통과(확장 API 34→36개).
  - OMP `19.8.0`, `19.8.11`(로컬), `19.8.14` — 전 버전 ACP v1(`protocolVersion=1`, `loadSession=true`, `configOptions`) 통과.
  - 16개 실측 결과 모두 `protocol/compatibility.json` 대비 차이 0건.
- **Linux 단위·빌드·계약·린트:**
  - Rust: `cargo test --offline --locked -p agent-browser-bridge` (단위 365건 + 통합 전체 통과), `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo build` 통과.
  - Extension: `tsc --noEmit` + Vite + content 빌드, `check-extension-size.mjs` (초기 JS 697,393B ≤ 750,000B), `pnpm --filter agent-browser-e2e check`, Biome 린트 318파일, Vitest 138파일 1,767건(`opencode-v2.test.ts` 페이지네이션 회귀 추가 포함), `test:automation`, `test:stress`, Vite 없는 직접 TS 로드 3건 통과.
  - Node·Python·문서·워크플로: `ci-checks.test.mjs`·`compat-probe.test.mjs`·`upstream-compat-report.test.mjs` 및 합성 회귀 합계 195건, `package_release_test.py` 4건, `ci-checks.mjs`(문서 링크 39파일, 패키지 문서 7건/22목록, `docs/compatibility.md` 드리프트 0건), `actionlint` 1.7.12(2개 워크플로 오류 0건), `git diff --check` 통과.
- **Linux Chromium Playwright E2E:** 전체 실행 392건 중 382건 통과·9건 선택 권한 스킵·`W11` `listChildren` 페이지네이션 수정 후 `W11` 5회 연속 통과(활성 383건 확인). T04(320px/440px 헤더 핏), T10(호환성 배지·드로어 320px/440px 핏), W07(12테마 WCAG AA 대비), W15(짧은 패널), W17(설정 진단) 포함.
- **실제 Windows x64 검증 (`cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc` 및 `windows-2022` CI):**
  - `scripts/build-release.ps1 -SkipBuild`로 `agent-browser-0.13.0-windows-x64.zip`(`docs/compatibility.md` 포함) 생성 및 `browser-bridge.exe --version`(`browser-bridge 0.13.0`) 확인.
  - Windows PowerShell 5.1 회귀 통과: `jsonc.tests.ps1`(소유 v1→v2 이전 포함), `diagnostics.tests.ps1`, `harness-profiles.tests.ps1`, `package.tests.ps1`(패키지 허용 목록·문서 링크·재현 ZIP·`-File` 설치/재설치/진단/제거).
  - Windows 네이티브 C# 설치기·GUI 회귀 통과: `NativeCoreTests`, `ManagedPathTests`(관리 경로·권한 변경 거부 폴더), `SetupDisplayTests`(10·12.5·15·20pt `PrintWindow` PNG 육안 확인 — 설치 위치·실행 환경·고급 설정 한글 표시·잘림·겹침 없음), `SetupFlowTests`(36/36).
  - WSL→Windows `interop-check.mjs`: 호스트 WSL2 `UtilAcceptVsock:273: accept4 failed 110` 간헐 타임아웃으로 두 차례 분할 실행해 `standard-path`와 `korean-space-path` 각각 `windows-breakaway` 통과.
  - Windows Chrome E2E(2샤드, `request-target`, `iframe`, `bookmarks`, `downloads`, `metrics`)는 PR CI(`51939514374`)와 main CI(`51941089714`)의 `windows-2022` 러너에서 전량 통과.
- **미검증:** 사용자 Chrome 운영 프로필에서의 확장 자동 새로고침 및 실제 UI 동작, 실제 LLM 모델 호출, 로그아웃 후 재로그인. 사용자 Chrome의 확장 버전이 `0.12.2`로 남아 있으면 개발자 모드가 켜진 `chrome://extensions`에서 새로고침한다.

## v0.12.2 — 게시 및 이 PC 운영 배포 완료 (2026-12-25)

[PR #108](https://github.com/jihoon22-lee/agent-browser/pull/108)을 [main be213fa](https://github.com/jihoon22-lee/agent-browser/commit/be213fa099c6afe4580962917800aec95024af96)에 병합했다. [PR CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/51695339613)와 [main CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/51697634052)가 모두 13개 작업을 통과했다. PR 검증 트리와 병합 트리가 일치했다. 두 Windows 빌드의 매니페스트 대상 50개 중 두 실행 파일만 해시가 달랐고 배포에는 main 산출물을 사용했다. 이 커밋에 주석 태그 `v0.12.2`를 붙여 한국 시각 2026-12-25 10:12:26에 [최신 릴리스](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.12.2)로 게시했다.

- main CI의 Windows 패키지에서 `agent-browser-0.12.2-windows-x64.zip`(6,009,355B)과 `SHA256SUMS`를 게시했다. ZIP SHA-256은 `abb5f5db94d457f486ee66d2080f8d6491689cda4b6780ccca4d6ac2dd343707`이다. GitHub 자산 두 개의 digest, 릴리스 본문·링크, 원격 태그와 대상 커밋을 대조했다. 재다운로드한 두 파일은 CI 원본과 같았다. Windows PowerShell 5.1로 해제한 51개 파일도 ZIP 원문과 일치했다. 확장 파일 27개가 로컬 빌드와 같았고 고지 대상은 214개였다.
- 게시본으로 격리된 v0.12.1 설치를 다시 업데이트해 Chrome 자동 재연결, 기존 탭 조작, 설정·데이터 보존, 진단과 제거를 확인했다. 사용자 설치에서 실행 중인 MCP 프로세스와 연결된 Chrome이 없고 관리 런타임과 Pi·OMP가 유휴 상태임을 재확인한 다음, 2026-12-25 10:15:08에 기존 Windows 설치를 게시본의 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir $agentBrowserInstall`로 업데이트했다. 설치 ID·경로·포트·페어링, 구성 및 소유 정보 파일 4개의 해시, 자동 시작 바로 가기의 해시·대상·인수·작업 폴더를 대조해 보존을 확인했다.
- 릴리스 매니페스트의 파일 50개와 설치 관리 파일 전체 53개의 SHA-256이 각각 기록과 일치했다. 실행 중인 Bridge·설치 상태·확장 파일이 모두 0.12.2다. `doctor --json` 및 `diagnose.ps1`에서 오류 0건, Chrome·실행 환경 미연결 경고 4건(`extension`, `mcp`, `model`, `opencode`)은 업데이트 전후 동일했다. 사용자의 Chrome이 연결되지 않아 운영 프로필에 실제 로드된 버전은 확인하지 않았다.
- 병합한 작업 브랜치를 로컬과 원격에서 삭제했다. Windows 시험 프로필·임시 설치·다운로드·압축 해제 파일, 임시 실행 경로를 사용하는 프로세스, 로컬 Rust 빌드와 E2E 임시 결과를 정리했다. 기존 개발 환경과 설치 관리자가 보존하는 데이터는 유지했다.

작업 기준은 main `cd8216b`와 v0.12.1 게시본이다. 계획과 판정 기준, [실측 결과와 미달 항목](review-0.12.2.md), [재현 절차](testing.md)를 함께 본다. 주요 변경은 [변경 기록](../CHANGELOG.md)에 정리했다.

### 로컬 검사

- WSL에서 pnpm 9, Node 24.18.0으로 확장 및 E2E 타입 검사, Vite 빌드, Biome 314파일과 `check-extension-size.mjs`를 통과했다. Vitest 136파일 1,768건과 대형 표 3건, 자동화 12모듈 지정 검사 74건 통과. 지정 검사의 V8 커버리지는 라인 98.98%, 분기 82.81%, 함수 94.16%다. CI의 Node 합성 회귀 181건, `ci-checks.test.mjs` 8건, `package_release_test.py` 4건, 로컬 및 패키지 문서 링크, actionlint 1.7.12, `git diff --check`도 확인했다.
- `cargo test --offline --locked -p agent-browser-bridge`는 532건 통과, 별도 자식 프로세스용 보조 함수 1건 제외. `cargo fmt --check`, `cargo clippy --offline --locked -p agent-browser-bridge --all-targets -- -D warnings`, `cargo xwin build --offline --locked -p agent-browser-bridge --release --target x86_64-pc-windows-msvc`를 통과했다.
- Linux Chromium 156.0.8078.4 첫 전체 검사 중 워커 종료 검사 R26이 기존 저장 키를 보고 실패했다. 진행 중인 명령이 분할 저장소에 정확히 한 건 있는지 검사하도록 고쳐 Linux와 실제 Windows에서 각각 3회 통과했다. Linux Chromium 전체를 다시 실행해 자동화 18건 포함 387건이 통과했다. 기본 실행에서 제외되는 다운로드 3건, 북마크 2건, 뒤로 가기 캐시 4건을 별도로 실행해 합계 396건이 통과했다.
- Windows Node 24.18.1 및 Chrome 159.0.8154.113에서 `automation-reliability.spec.ts`와 `automation-v012.spec.ts` 합계 18건을 통과했다. 마지막 클릭 중 경고창과 확인창이 열리면 실제 클릭과 완료 단계가 모두 0이고 배치 및 감사 기록이 결과 확인 필요가 되는지 검증했다. 합성 시험에서 앞선 예약 탭과 URL이 겹쳐 대상 탭을 잘못 찾던 문제도 수정했다.
- Windows에서 합성 배치 취소 1천 회, 실행 도중 재시작 100회, 1회 승인 100회, 5천 행 전체 실행, 연속 읽기 10만 회, 서비스 워커 복구 100회를 확인했다. 개발 빌드에서 같은 시각 예약 4건씩 100그룹이 통과했다. 후보 빌드 반복 중 한 그룹은 32초 안에 네 건의 완료를 모두 확인하지 못했다. 동일한 제한 시간으로 각 예약 ID·상태·실행 횟수·활성 여부를 대조하도록 보강해 100그룹 모두 다시 통과했다. main Windows 빌드로 4개 중 한 작업의 실제 단계 응답만 누락시키면 읽기는 복구 필요, 쓰기는 결과 확인 필요가 됐다. 각 시험에서 다른 세 건은 완료됐고 다음 주기에도 재실행되지 않았다. 응답을 누락한 쓰기는 합성 페이지에서 실제 클릭 1회였다.
- WSL에서 Windows 실행 파일을 호출하는 `interop-check.mjs` 첫 일반 경로 시험에서 확인용 Windows Node 호출이 실패했다. 시험 프로세스와 임시 폴더가 제거된 것을 확인하고 동일 조건으로 다시 실행해 일반 및 한글·공백 경로 모두 통과했다. PowerShell 5.1 `package.tests.ps1`의 ZIP 재현성, 허용 목록, 설치·반복 설치·진단·제거, `ManagedPathTests`의 관리 경로 및 권한 변경 제한 경로 회귀를 통과했다. 설치 화면과 고급 설정은 Windows에서 10·12.5·15·20pt 화면을 직접 확인했다. OS 배율을 바꾼 검사는 아니다.
- `release-upgrade.windows.mjs`로 격리된 v0.12.1 설치를 로컬 후보 ZIP으로 업데이트했다. 기존 탭 조작, 확장 자동 재연결, 페어링·설정·자동 시작 및 합성 사용자 파일 보존, 진단, 제거를 확인했다. 운영 PC 사전 진단은 0.12.1, 오류 0건, 연결 관련 경고 4건이다.

### 의존성

GitHub의 기존 업데이트 알림을 확인해 jsdom 30.1.2가 사용하는 테스트용 parse5를 8.0.1에서 8.1.1로, 해당 경로의 entities를 9.0.0으로 잠갔다. pnpm 9.15.9의 `--frozen-lockfile` 설치와 실제 jsdom 경로의 버전을 확인했다. 전후 로컬 ZIP의 매니페스트 대상 50개 중 `third-party-inventory.json`의 잠금 파일 해시만 달랐다. 확장 27개 파일, 실행 파일과 고지 대상 214개는 같았다.

병합 뒤 parse5 업데이트 알림이 해소됐다. Zod 관련 기존 알림 2건(패키지 선언과 잠금 파일)은 남는다. 현재 A2UI 버전과 확인한 `@a2ui/react` 0.17.3, `@a2ui/web_core` 0.19.1도 모두 `^3.25.76`을 요구한다. 4.6.6으로 강제 교체하지 않았다. [배열 입력 제한](../extension/src/sidepanel/a2ui/constants.ts)과 경계 테스트는 유지했다. 이 제한으로 의존성 알림이 해소됐다고 보지 않는다.

### 제한

- 초기 패널 크기와 5천 행 배치 처리 목표는 충족했다. 전체 확장 크기와 일부 조작 지연은 목표를 넘겼다. PR의 Windows 패키지 대조에서는 20개 중 19개 지표가 빨라졌고 18개가 목표를 충족했다. 신뢰 입력 탭 목록은 4.8 → 6.4ms, DOM 5천 행 읽기는 73.5 → 65.5ms로 각각 5ms, 60ms 목표를 넘었다. 1만 행 생성 직후에는 후보 빌드도 시간 초과될 수 있다. 확장이 없는 Chrome에서도 긴 프레임 지연이 관측됐다. zstd ZIP은 실제 Windows PowerShell 5.1에서 풀리지 않아 표준 DEFLATE ZIP을 유지했다.
- 실제 모델 호출·외부 웹 과제, 사용자 Chrome 프로필에서의 조작, 로그아웃 후 재로그인, 운영 데스크톱 알림 클릭은 검증하지 않았다. 이번 검사는 합성 데이터만 사용했다.

## v0.12.1 — 게시 및 이 PC 운영 배포 완료 (2026-12-24)

v0.12.0 출시 직후 상세 코드 리뷰에서 확인한 19건의 결함(녹화 전달·직렬화, 작업 점유 RAII 해제·단일 탭 배치, 예약 camelCase/시간대/윤년/실제 격리 프롬프트 실행, 런타임 HITL 감지, 감사 전역 마스킹·썸네일, 파일 경계·ZIP 폭탄 방어, MV3 감시·QA 루프·OpenCode v2 사이트 메모 정리)을 수정해 [PR #107](https://github.com/jihoon22-lee/agent-browser/pull/107)을 [main에 병합](https://github.com/jihoon22-lee/agent-browser/commit/691ecac98090cad2b546d6a536e5da0306d6a6ce)하고 `691ecac98090cad2b546d6a536e5da0306d6a6ce`에 주석 태그를 붙였다. [v0.12.1](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.12.1)을 한국 시각 2026-12-24 13:36:17에 최신 릴리스로 한 번 게시했다.

- [PR 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/51506056479)와 [main 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/51508225454)에서 Linux·Windows 13개 작업을 모두 통과했다. (Linux 단위/계약/린트, Linux Chromium E2E 3샤드, Windows Rust 단위/통합, Windows 릴리스 빌드/패키징, Windows Chrome E2E 2샤드, Windows PowerShell 5.1 설치/패키지 회귀, Windows 네이티브 설치기/GUI 회귀)
- main의 Windows 빌드에서 내려받은 ZIP과 `SHA256SUMS`를 게시했다. ZIP은 5,904,936바이트이며 SHA-256은 `b31f93ecee055eecccede2ecb42ce18e0c2853e5902dbea290d702845d2d98de`이다. 두 실행 파일에는 Authenticode 서명이 없다. `gh release download v0.12.1`으로 두 파일을 다시 받아 main CI 원본·GitHub 자산 해시(`sha256:b31f93...`)와 바이트 단위 일치를 확인했다. `package-manifest.json` 48개 파일(확장 25개 파일, 불일치 0건), 확장 권한(v0.12.0과 동일 — 필수 8건·선택 4건), 제3자 고지 214건(`cargo: calamine 0.40.0` 포함)을 검증했다.
- 로컬 검증: 확장 `tsc --noEmit` + Vite + content 빌드(`sidepanel.js` 300.67 kB, `canvas.js` 16.42 kB, 지연 청크 `a2ui-*.js` 539.40 kB, `content.js` 107.91 kB), Biome 린트 310파일, Vitest 133파일 1,721건 + 스트레스 3건 통과. Rust `cargo test --offline --locked -p agent-browser-bridge` 522건(보조 함수 1건 제외), `cargo fmt --check`, `cargo clippy --offline --locked -p agent-browser-bridge --all-targets -- -D warnings`, `cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc` 통과. Node 합성 회귀(`test:fixtures`·`test:live`·`test:metrics`), `tests/e2e` `tsc --noEmit` + `runtime.test.ts` 8건, `ci-checks.test.mjs` 8건, `package_release_test.py` 4건, 문서 링크 검사 통과. Linux Chromium E2E(`automation-v012.spec.ts` A120 — 실제 웹 클릭 녹화·연속 플레이북 재실행·camelCase 예약·2행 단일 탭 배치 포함, `workbench.spec.ts`, `workbench-v2.spec.ts`, `panel-tools.spec.ts` — 48건), WSL → Windows `browser-bridge.exe` `interop-check.mjs`(일반 경로·한글 공백 경로) 및 Windows Chrome E2E(`automation-v012.spec.ts` A120 + `panel-tools.spec.ts` T01~T09 — 10건) 통과.
- 이 PC의 실행 중인 작업과 연결된 Chrome이 모두 0건임을 확인한 뒤 한국 시각 2026-12-24 13:38:48에 기존 Windows 설치(`C:\Users\USER\AppData\Local\AgentBrowser`)를 검증된 게시본으로 업데이트했다. 설치 전후 설치 ID(`66f2e6619f4f426cbc521188a5dee9f0`), 포트(`4317`), 페어링 대상 확장 ID(`icgmjjcpnaenpfjfoggnaodeaidbnihl`), `config.json`, `data\config.json`, `data\runtime.json`, `data\.agent-browser-data-owner.json`, 자동 시작 바로 가기(`AgentBrowser.lnk`) 해시·대상·인수·작업 폴더가 모두 유지됐다. 설치된 47개 파일(`app\0.12.1-fea1191f65c6\browser-bridge.exe` 포함)의 SHA-256을 `package-manifest.json`과 대조해 불일치 0건을 확인했고, 실행 중인 `browser-bridge.exe` 버전(`0.12.1`, PID `66220`)을 확인했다.
- 운영 설치의 `diagnose.ps1 -Json` 결과는 `ok: true`, 버전 `0.12.1`, 오류 0건이다. 사용자 Chrome과 OpenCode가 연결되지 않은 상태의 경고 4건(`extension`, `opencode`, `mcp`, `model`)은 업데이트 전후 동일했다.
- 미검증 항목: 사용자 Chrome 운영 프로필에서의 실제 모델 호출(예약/감시 격리 프롬프트의 라이브 LLM 호출 포함), 라이브 웹사이트 탐색, 로그아웃 후 재로그인, 실제 운영 Chrome의 OS 데스크톱 알림 토스트 클릭 상호작용. 사용자 Chrome의 확장 버전이 `0.12.0`으로 남아 있으면 개발자 모드가 켜진 `chrome://extensions`에서 새로고침한다.
- 임시 다운로드·압축 해제 폴더와 스크립트를 모두 삭제했고, 임시 경로를 참조하는 Windows 프로세스가 0건임을 확인했다. 병합된 `feat/v0.12.1-review-fixes` 브랜치를 로컬과 원격에서 삭제하고 완료된 로컬 `target/` 빌드 산출물을 정리했다.

## v0.12.0 — 게시 및 이 PC 운영 배포 완료 (2026-12-24)

[PR #106](https://github.com/jihoon22-lee/agent-browser/pull/106)을 [main에 병합](https://github.com/jihoon22-lee/agent-browser/commit/43dfd106574bb35321a0f8206a9f5df2401b81df)하고 `43dfd106574bb35321a0f8206a9f5df2401b81df`에 주석 태그를 붙였다. [v0.12.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.12.0)을 한국 시각 2026-12-24 11:26:34에 최신 릴리스로 한 번 게시했다. 계획 원장은 단일 릴리스 계획이다.

- [PR 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/51485853425)와 [main 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/51488360179)에서 Linux·Windows 13개 작업을 모두 통과했다. (Linux 단위/계약/린트, Linux Chromium E2E 3샤드, Windows Rust 단위/통합, Windows 릴리스 빌드/패키징, Windows Chrome E2E 2샤드, Windows PowerShell 5.1 설치/패키지 회귀, Windows 네이티브 설치기/GUI 회귀)
- main의 Windows 빌드에서 내려받은 ZIP과 `SHA256SUMS`를 게시했다. ZIP은 5,782,213바이트이며 SHA-256은 `c2619dd23c3286ce855868f046ae03a0ca490d35b42a0d6a3ac29b1e589f49ba`이다. 두 실행 파일에는 Authenticode 서명이 없다. `gh release download v0.12.0`으로 두 파일을 다시 받아 main CI 원본·GitHub 자산 해시와 바이트 단위 일치를 확인했다. `package-manifest.json` 48개 파일(확장 25개 파일, `canvas.js`·`src/canvas/index.html`·`sidepanel.js` 포함, 불일치 0건), 확장 권한(필수 권한 불변, `optional_permissions`에 `notifications` 추가), 제3자 고지 214건(`cargo: calamine 0.40.0` 포함)을 검증했다.
- 로컬 검증: 확장 `tsc --noEmit` + Vite + content 빌드(`sidepanel.js` 295.77 kB, `canvas.js` 16.22 kB, 지연 청크 `a2ui-*.js` 539.40 kB, `content.js` 106.31 kB), Biome 린트 310파일, Vitest 133파일 1,719건 + 스트레스 3건 통과. Rust `cargo test --offline --locked -p agent-browser-bridge` 519건(보조 함수 1건 제외), `cargo fmt --check`, `cargo clippy --offline --locked -p agent-browser-bridge --all-targets -- -D warnings`, `cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc` 통과. Node 합성 회귀 180건, `ci-checks.test.mjs` 8건, `package_release_test.py` 4건, 문서 링크 검사 통과. Linux Chromium E2E(`automation-v012.spec.ts` A120, `workbench.spec.ts` W01~W24·W07/W15, `workbench-v2.spec.ts`, `panel-tools.spec.ts` T06 — 48건), WSL → Windows `browser-bridge.exe` `interop-check.mjs`(일반 경로·한글 공백 경로) 및 Windows Chrome E2E(`A120`, `T06`) 통과.
- 이 PC의 실행 중인 작업과 연결된 Chrome이 모두 0건임을 확인한 뒤 한국 시각 2026-12-24 11:28:39에 기존 Windows 설치(`C:\Users\USER\AppData\Local\AgentBrowser`)를 검증된 게시본으로 업데이트했다. 설치 전후 설치 ID(`66f2e6619f4f426cbc521188a5dee9f0`), 포트(`4317`), 페어링 대상 확장 ID, `config.json`, `data\config.json`, `data\runtime.json`, `data\.agent-browser-data-owner.json`, 자동 시작 바로 가기(`AgentBrowser.lnk`) 해시·대상·인수·작업 폴더가 모두 유지됐다. 설치된 47개 파일(`app\0.12.0-37d056466e0e\browser-bridge.exe` 포함)의 SHA-256을 `package-manifest.json`과 대조해 불일치 0건을 확인했고, 실행 중인 `browser-bridge.exe` 버전(`0.12.0`)을 확인했다.
- 운영 설치의 `diagnose.ps1 -Json` 결과는 `ok: true`, 버전 `0.12.0`, 오류 0건이다. 사용자 Chrome과 OpenCode가 연결되지 않은 상태의 경고 4건(`extension`, `opencode`, `mcp`, `model`)은 업데이트 전후 동일했다.
- 미검증 항목: 사용자 Chrome 운영 프로필에서의 실제 모델 호출, 라이브 웹사이트 탐색, 로그아웃 후 재로그인, 실제 운영 Chrome의 OS 데스크톱 알림 토스트 클릭 상호작용, v0.11.0 대비 Windows Chrome 조작 지연(p95) 재측정(이번 릴리스는 Bridge 자동화 저장소/스케줄러/배치와 확장 녹화·감시·4탭·캔버스 계층 추가 중심이며 기존 클릭·입력·스냅샷 조작 경로는 유지됨). 사용자 Chrome의 확장 버전이 `0.11.0`으로 남아 있으면 개발자 모드가 켜진 `chrome://extensions`에서 새로고침한다.
- 임시 다운로드·압축 해제 폴더와 스크립트를 모두 삭제했고, 임시 경로를 참조하는 Windows 프로세스가 0건임을 확인했다. 병합된 `feat/v0.12.0-workflows-automation` 브랜치를 로컬과 원격에서 삭제했다.

## v0.11.0 — 게시 및 이 PC 운영 배포 완료 (2026-12-22)

[PR #105](https://github.com/jihoon22-lee/agent-browser/pull/105)를 [main에 병합](https://github.com/jihoon22-lee/agent-browser/commit/6a98420f01a031d10facd3419306e320d0a55af9)하고 `6a98420f01a031d10facd3419306e320d0a55af9`에 주석 태그를 붙였다. [v0.11.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.11.0)을 한국 시각 2026-12-22 00:57:15에 최신 릴리스로 한 번 게시했다. 계획 원장은 단일 릴리스 계획이다.

- [PR 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50834342228)와 [main 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50836992194)에서 Linux·Windows 13개 작업을 모두 통과했다. (Linux 단위/계약/린트, Linux Chromium E2E 3샤드, Windows Rust 단위/통합, Windows 릴리스 빌드/패키징, Windows Chrome E2E 2샤드, Windows PowerShell 5.1 설치/패키지 회귀, Windows 네이티브 설치기/GUI 회귀)
- main의 Windows 빌드에서 내려받은 ZIP과 `SHA256SUMS`를 게시했다. ZIP은 4,800,636바이트이며 SHA-256은 `120f5f488d6b2d41be5921a2727f6d0f4b0167aa464deb2b1138d86e1bc9bb8e`이다. 두 실행 파일에는 Authenticode 서명이 없다. `gh release download v0.11.0`으로 두 파일을 다시 받아 main CI 원본·GitHub 자산 해시와 바이트 단위 일치를 확인했다. `package-manifest.json` 48개 파일(확장 25개 파일, `canvas.js`·`src/canvas/index.html` 포함, 불일치 0건), 확장 권한(`contextMenus` 추가), 제3자 고지 188건을 검증했다.
- 로컬 검증: 확장 `tsc --noEmit` + Vite + content 빌드(`sidepanel.js` 260.25 kB, `canvas.js` 2.48 kB, 지연 청크 `chunks/a2ui-*.js` 539.40 kB, `content.js` 100.15 kB), Biome 린트 294파일, Vitest 129파일 1,705건 + 스트레스 3건 통과. Rust `cargo test --offline --locked -p agent-browser-bridge`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo xwin build --offline --locked --release --target x86_64-pc-windows-msvc` 통과. Node 합성 회귀 180건, `ci-checks.test.mjs` 8건, `package_release_test.py` 4건, 문서 링크 검사 통과. Linux Chromium E2E(`workbench.spec.ts`, `workbench-v2.spec.ts` 38건, `panel-save.spec.ts`, `panel-tools.spec.ts`, `panel-picker.spec.ts`, `panel-projects.spec.ts`, `stdio.spec.ts`, `extension-lifecycle.spec.ts`) 및 WSL → Windows `browser-bridge.exe` `interop-check.mjs`(일반 경로·한글 공백 경로) 통과.
- 이 PC의 실행 중인 작업과 연결된 Chrome이 모두 0건임을 확인한 뒤 한국 시각 2026-12-22 00:57:59에 기존 Windows 설치(`C:\Users\USER\AppData\Local\AgentBrowser`)를 검증된 게시본으로 업데이트했다. 설치 전후 설치 ID(`66f2e6619f4f426cbc521188a5dee9f0`), 포트(`4317`), 페어링 대상 확장 ID, `config.json`, `data\config.json`, `data\runtime.json`, `data\.agent-browser-data-owner.json`, 자동 시작 바로 가기(`AgentBrowser.lnk`) 해시·대상·인수·작업 폴더가 모두 유지됐다. 설치된 47개 파일의 SHA-256을 `package-manifest.json`과 대조해 불일치 0건을 확인했고, 실행 중인 `browser-bridge.exe` 버전(`0.11.0`)을 확인했다.
- 운영 설치의 `diagnose.ps1 -Json` 결과는 `ok: true`, 버전 `0.11.0`, 오류 0건이다. 사용자 Chrome과 OpenCode가 연결되지 않은 상태의 경고 4건(`extension`, `opencode`, `mcp`, `model`)은 업데이트 전후 동일했다.
- 미검증 항목: 사용자 Chrome 운영 프로필에서의 실제 모델 호출, 라이브 웹사이트 탐색, 로그아웃 후 재로그인, v0.10.0 대비 Windows Chrome 조작 지연(p95) 재측정(이번 릴리스는 확장 사이드패널·캔버스·배경 UI 계층 중심 변경이며 `content.js`의 읽기 전용 강조 분기 외 조작 경로 변경은 없음). 사용자 Chrome의 확장 버전이 `0.10.0`으로 남아 있으면 개발자 모드가 켜진 `chrome://extensions`에서 새로고침한다.
- 임시 다운로드·압축 해제 폴더를 모두 삭제했고, 임시 경로를 참조하는 Windows 프로세스가 0건임을 확인했다. 병합된 `feat/v0.11.0-rich-ui-workflows` 브랜치를 로컬과 원격에서 삭제했다.

## v0.10.0 — 게시 및 이 PC 운영 배포 완료 (2026-12-21)

[PR #104](https://github.com/jihoon22-lee/agent-browser/pull/104)를 [main에 병합](https://github.com/jihoon22-lee/agent-browser/commit/be0695cb493ce5d87bffda39d6cbd27d65a7136f)하고 `be0695cb493ce5d87bffda39d6cbd27d65a7136f`에 주석 태그를 붙였다. [v0.10.0](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.10.0)을 한국 시각 2026-12-21 13:13:23에 최신 릴리스로 한 번 게시했다.

- PowerShell 실행 환경을 바로잡은 [수정본 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50721122762)와 검증 기록을 반영한 [최종 PR 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50722651451)에서 각각 13개 작업을 통과했다. [main 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50724184368)도 13건 통과. PR과 병합 커밋의 파일이 일치한다. main의 Windows 빌드에서 `gh run download`로 받은 ZIP과 `SHA256SUMS`를 게시했다.
- ZIP은 4,765,445바이트이며 SHA-256은 `391467725e348e7d3b874d13925763378296dbc24541823eed6314e859390b82`이다. 두 실행 파일에는 Authenticode 서명이 없다. `gh release download v0.10.0`으로 두 파일을 다시 받아 main CI 원본·GitHub 자산 해시와 대조했다. 매니페스트 41개 파일과 확장 파일 18개, 문서·잠금 파일 및 제3자 고지 188건을 검증했다. 게시 본문, 문서 링크와 태그가 가리키는 커밋도 대조했다.
- 게시 전후 격리한 Windows Chrome 159.0.8154.108에서 `release-upgrade.windows.mjs`로 v0.9.5 → v0.10.0 업데이트를 각각 검증했다. 확장 자동 갱신, 기존 탭·입력값·설정 유지와 진단을 확인했다. 게시한 ZIP을 다시 풀어 Windows와 WSL에서 실제 세 하네스와 로컬 합성 응답 서버를 연결했다. 패널의 원래 탭 확인·읽기·한글 입력 6건을 통과했다.
- main ZIP의 첫 하네스 실행은 33건 중 29건 통과했다. WSL에서 Pi·OMP 버전 확인 2건과 OpenCode 실행 전 검사 1건이 실패했고 혼합 작업의 시험용 서버 응답 1건을 해석하지 못했다. OpenCode의 오류 코드는 `WSL_PROBE_TIMEOUT`이었다. 같은 시각 WSL 소켓 지연 로그가 있었으나 평상시에도 나온 메시지여서 단일 원인으로 단정하지 않았다. 호스트 설정 변경 없이 `wsl.exe --distribution Ubuntu --exec /bin/echo WSL_OK` 직접 실행 12건, 같은 ZIP의 실패한 4건을 따로 확인한 후 새 시험 폴더에서 통합 33건과 파일·입력 등 6건을 연속으로 통과했다.
- 이 PC의 실행 중인 작업과 연결된 Chrome이 모두 0건임을 재확인하고 한국 시각 2026-12-21 13:15:33에 기존 Windows 설치를 게시본으로 업데이트했다. 설치 전후 설치 ID·포트·페어링 설정·런타임 설정·데이터 소유 기록·자동 시작 대상 및 인수와 작업 폴더가 유지됐다. 바로 가기의 파일 해시도 유지됐다. 설치된 41개 파일을 대조했고, 별도 조회로 실행 중인 Bridge 버전·리스너·페어링과 수정된 설치 파일 0건을 확인했다.
- 운영 설치의 `doctor --json` 오류는 0건이다. 사용자 Chrome과 OpenCode가 연결되지 않은 상태로 확장·OpenCode·MCP·모델 경고 4건은 전후 동일했다. 이 프로필의 실제 대화, 모델 호출과 로그아웃 후 재로그인은 확인하지 않았다. 사용자 Chrome의 확장 버전이 이전 버전이면 개발자 모드가 켜진 `chrome://extensions`에서 새로고침한다.
- 시험 폴더를 사용하는 Windows 프로세스와 설치 등록이 모두 0건임을 확인했다. Windows·WSL의 임시 설치, 격리 프로필, 합성 시험 결과·로그, 내려받은 검증용 파일과 이번 실행의 임시 잠금 파일을 제거했다. 병합된 작업 브랜치를 로컬과 원격에서 삭제했다.

### 개발 및 호환성 검증

단일 릴리스 계획. v0.9.5 게시 ZIP과 Pi 1.10.0·OMP 19.8.0·OpenCode 2.6.3의 공식 Windows x64 파일을 각 GitHub Release 자산 SHA-256과 대조했다.

- 격리한 Windows 네이티브와 WSL에서 실제 Pi와 OMP에 로컬 합성 응답·시험용 stdio MCP 서버를 연결했다. Pi는 세션 확장 등록과 직접 노출로 `mcp__agentbrowser__browser_tabs`를 호출했다. 도구 인수와 progressToken만 왔고 OpenCode 세션 정보는 없었다.
- OMP는 기본 설정에서 시험 도구가 명령 목록에만 있었다. 실행별 설정으로 `tools.commands`와 내장 브라우저를 끄니 `mcp__agentbrowser_browser_tabs`가 모델의 직접 호출 목록에 표시되고 도구 응답이 전달됐다. 두 환경에서 별도 `--session-dir`로 만든 대화는 ACP close 후 load가 실패했다. 기본 저장 위치에서는 생성·닫기·재개가 성공했다. 이 단계에서는 합성 프로토콜을 확인했다. 실제 Chrome 검증은 아래에 기록했다.
- 기존 프로필의 하네스 기본값과 다른 하네스로 설정이 넘어가는 경우를 검사하는 Rust 테스트 두 건이 수정 전 실패했다. Linux에서 프로필 테스트 6건이 수정 후 통과했다.

- v0.9.5 배포본과 Windows Chrome 159.0.8154.108에서 DOM·신뢰 입력 각 50표본씩 3세트의 기준선을 확보했다. 6세트의 실제 상태 검사 78건이 통과했다.
- Windows용 초기 통합 빌드에서 OpenCode 2.6.3·Pi 1.10.0·OMP 19.8.0을 각각 Windows 네이티브와 WSL로 실행했다. 로컬 모의 응답으로 패널 → 실제 하네스 → MCP → 실제 Windows Bridge → Chrome 탭·스냅샷·한글 입력 6건과 시드 101의 기존 6개 합성 과제 36건이 통과했다.
- Pi·OMP × Windows·WSL 4개 조합에서 제출·삭제 확인을 켜고 거절, 승인, 대상 교체, 이미 사용한 답변을 검증했다. 승인한 클릭만 1회 실행됐다. 이름 변경 후 하네스를 중지하고 이전 연결로 관리할 수 없는지, 다시 연결해 대화·도구 이력을 읽을 수 있는지, 목록에서 제거되는지 확인했다.
- Linux Rust에서 만료된 실행 ID, 관리 RPC 허용 범위와 도구별 제한을 포함한 연결 검사 7건, 대화와 모델 응답 변환 3건, 계약 검사 6건을 통과했다. 확장은 실행 환경·패널·요청 등 97건, 승인 분리와 좌표 입력 제한 수정 후 직접 영향 검사 76건을 통과했다. 각 집합에는 중복 검사가 있다.

- 다른 Bridge 인스턴스가 실행 중인 Pi·OMP 프로필을 바꾸지 못하고 마지막 요청이 끝날 때까지 설치가 대기해야 하는 조건을 Linux에서 검증했다. Rust의 하네스 검사 5건 통과.
- Windows 설치 마법사의 초기 흐름 36건이 통과했다. 실제 Windows에서 글꼴 10·12.5·15·20pt의 설치·고급 설정·실행 환경 화면을 생성하고 각 배율의 고급 설정과 실행 환경 한글 표시를 육안으로 확인했다. 20pt에서는 세로로 스크롤한다. 물리적 모니터의 배율을 바꾼 검사는 아니다.
- PowerShell 5.1에서 설치·재등록 시 OpenCode가 중복되는 문제, 사용 중 설치·제거와 버전 확인만으로 연결됐다고 안내하는 문제를 회귀 검사로 재현했다. 수정 후 GUI 직접 영향 3건, 진단·Windows 프로필 등록·실제 Ubuntu의 Pi 자동 탐색/명시 경로·중복 등록·활성 작업 보호·제거와 데이터 보존 검사 통과. WSL 탐색 스크립트 Node 검사 2건 통과.

- v0.10.0 첫 로컬 패키지로 실제 3개 하네스 × Windows/WSL × 6종 × 시드 102·103의 72건을 통과했다. 별도 검사에서 패널을 닫고 브라우저 작업을 중단하면 Pi 승인이 대기 상태에 남는 것을 재현했다. Bridge가 요청 소유권을 한 번만 소비하고, 취소를 하네스에 직접 전달하며, 프롬프트와 취소가 같은 파이프에서 순서대로 전달되도록 수정했다.
- Linux 작업 게이트 검사 51건과 두 번째 로컬 패키지의 Windows Chrome에서 패널 종료 후 대기 중단과 늦은 승인 거부 4조합이 통과했다. Windows와 WSL 각각 Pi 1·같은 OMP 프로세스 2·OpenCode v2 1 대화를 동시에 열고 5번째 차단, 타 대화 작업 ID와 탭 거부, 일시 중지·직접 인계·재관찰, 서비스 워커 재시작과 탭별 정확한 입력, 개별·전체 중단을 확인했다.

- Windows Chrome의 격리 확장 설정에서 OpenCode·Pi·OMP의 Windows/WSL 실행 파일 여섯 개를 직접 찾고 경로 선택과 자동 저장 방지를 확인했다. 확장 설정, 승인 카드와 다른 프로필까지 보이는 동시 진행 목록을 실제 Chrome에서 육안으로 확인했다. 권한 정책 문구 오류를 수정했다. 실행 환경을 건너 대화로 이동하고 되돌아온 후 4건의 작업을 계속했다. 관련 확장 테스트 233건 통과.
- 다운로드 권한을 켠 격리 확장에서 세 하네스 × Windows/WSL 각각 패널 첨부 PNG의 업로드·다른 파일 거부·프레임 입력·신뢰 입력·영역 캡처·다운로드 귀속 전 차단과 선택 후 완료·PDF 파일 헤더 및 바이트 수를 확인했다. OpenCode의 거부 결과가 도구 오류 안에 감싸진 경우도 검증 도구가 읽도록 수정했다.
- 실제 두 OS 실행 방식에서 Pi의 시험 확장 질문과 OMP의 ask 폼·ACP 명령 권한 거절/1회 허용, 다른 세션 답변 거부를 검증했다. Pi 기본 모델 설정을 유지한 채 세션 모델과 추론 단계를 선택했다. OMP 계획/기본 모드를 전환한 뒤 선택 모델이 받은 합성 요청과 스트리밍 중간/최종 표시를 확인했다. 지원하지 않는 모델로 만든 빈 대화가 남던 문제를 고치고 네 조합에서 재검증했다.
- Pi와 OMP 각각 Windows·WSL에서 실제 입력 후 시험 전용 워커를 비정상 종료하면 재개 시 중단 표시가 사라졌다. 대화별 최근 100개 요청 ID와 완료 여부만 보관하도록 수정한 후 네 조합 모두 재개 시 중단 표시와 입력 1회를 확인했다. OpenCode는 이 검사에서 메모리와 입력 동작만 확인했다.

- 최초 도구 탐색에서는 Pi MCP 인수에 실제 모델이 없었지만 RPC의 assistant 종료 이벤트에 실제 모델, 도구 호출 ID와 인수가 함께 있었다. 승인 화면 육안 검토에서 발견한 Pi의 불필요한 에이전트 선택, 미지원 명령 안내와 OMP 좌표 입력 안내를 수정했다. 이미지 지원 Pi 모델의 실제 진행 중인 호출과 일치해야만 좌표 입력을 허용했다. Windows·WSL의 Pi에서 PNG가 합성 모델 요청에 도착하고 캔버스 클릭 1회, 같은 캡처 재사용 시 0회를 확인했다. 모델·호출·좌표 불일치 등 Rust 포인터 검사 4건, 확장 근거 검사 9건, 안내·옵션·클라이언트 검사 46건 통과. OMP ACP에는 같은 호출 단위 모델 증거가 없어 좌표 조작은 미지원이다.

### 대화와 실제 모델 검증

- Pi·OMP의 요청을 저장할 때 실행 인스턴스 ID가 빠지던 문제를 수정했다. 확장 검사 80건과 Linux Chromium에서 실제 MCP를 연결한 프로토콜 대역 2건 통과. 매우 큰 도구 결과가 쌓일 때 화면에서 마지막 대화까지 사라지던 문제는 오래된 문답과 현재 응답의 표시 크기를 별도로 제한해 수정했다. Rust 관련 검사 11건이 통과했다.
- 프로필에 남은 임시 설정은 고유한 파일명·형식·원본 내용이 일치하는 일반 파일만 정리한다. 편집한 파일 보존, MCP만 종료된 경우 재연결, OMP가 취소에 답하지 않으면 해당 대화만 닫고 다시 불러오기 전까지 재사용 금지를 확인했다. 대역과 실제 Bridge·Chromium을 연결한 7건이 통과했다.
- 최초 20시드 검증에서 Windows 3개 하네스와 WSL OpenCode는 각 120건 통과, WSL Pi와 OMP는 다음 문답으로 전환하지 못해 중단했다. Pi 별도 재실행은 120건 모두 통과했다. 유한 대기와 오류 기록을 추가한 OMP 재현에서 다른 패널이 대화를 제거했는데도 기존 선택이 남는 것을 확인했다. 실행 중인 워커 목록과 영구 대화 색인의 변경을 분리한 후 두 하네스에서 다른 패널의 제거 → 선택 해제 → 새 입력창을 확인했다. 확장 패널 관련 214건 통과.
- Windows 네이티브와 WSL Pi에서 실제 15분 유휴를 기다렸다. 닫은 패널의 워커와 MCP가 두 환경 모두 930초 시점에 정리되고 이전 응답과 MCP 연결이 복구됐다. 관측 간격은 30초다.
- OpenCode Zen 무료 모델에 대한 한 번의 합성 요청은 HTTP 429로 종료했다. 별도로 허용된 기존 모델을 격리해 Pi·OMP·OpenCode v2 각 Windows·WSL 조합에서 실제 모델의 도구 선택을 검사했다. 시험 어댑터가 합성 과제와 두 도구의 명세·필요한 합성 결과만 전달했고, 각 하네스는 모델이 선택한 읽기와 입력을 실제 MCP로 수행했다. 임의 코드를 읽어 이름 칸에 정확히 한 번 입력한 6건 통과. 실제 모델의 자유 탐색이나 공개 웹사이트 성능은 측정하지 않았다.
- Windows OpenCode 1.18.29, Linux 1.18.29와 2.5.1은 공식 릴리스의 자산 해시와 대조했다. 초기 후보의 Windows Chrome 실제 사이드 패널에서 OpenCode v1.18.29의 Windows·WSL 각각 탭 여정 12건을 합성 응답으로 통과했다. WSL 2.5.1로 탭·입력과 파일·프레임·캡처 회귀 2건 통과.
- 설치기에서 선택한 WSL CLI의 버전을 확인하는 수동 검사에 OpenCode 1.18.29 하드코딩이 남아 있었다. 기대 버전을 인수로 지정해 OpenCode 2.6.3, Pi 1.10.0, OMP 19.8.0 후보를 선택하기 전에는 실행하지 않고 선택한 뒤 확인하는 검사가 통과했다. 별도 격리 설치에서 v0.9.5의 실행 중인 WSL OpenCode 1.18.29를 새 후보로 업데이트하고 세션, 프로필과 페어링, 새 Bridge의 MCP 연결을 확인했다.
- 여러 Windows 검사를 동시에 실행하던 중 WSL interop의 연결 실패와 실행기 종료가 발생했다. 이때의 부분 결과는 전체 통과로 집계하지 않았다. 실행 파일 탐색에 15초가 걸릴 수 있는데 확장은 10초만 기다리던 문제와 최초 MCP 연결이 누락된 경우를 따로 재현했다. 읽기 전용 탐색과 최초 MCP 연결을 각각 한 번 더 시도한다. 프롬프트와 브라우저 조작은 재전송하지 않는다. 수정 후 확장 검사 56건과 최초 MCP 연결 누락 시험 2건 통과.
- 첫 Windows 후보의 설치 엔진 검사 85건(배포 경계 7건 포함), 마법사 36건, 관리 폴더 3건 통과. Windows에서 설치 첫 화면, 고급 설정과 실행 환경 설정의 한글과 버튼 배치를 다시 확인했다. 10·12.5·15·20pt 네 조건의 배치 검사가 통과했다. 관리 경로 설치·실행·재설치·제거와 설정·디렉터리 권한 보존을 확인했다. PowerShell에서도 Windows Pi·OMP와 Ubuntu Pi 탐색·등록·활성 작업 차단·제거를 확인했다.
- 이전 유휴 시험은 패널을 닫은 경우다. 추가로 Windows와 WSL의 Pi에서 패널을 연 채로 930초 후 워커와 MCP가 정리됐을 때 같은 대화가 계속 선택돼 있었다. 이어서 새 요청을 보내고 이전과 새 문답 한 쌍씩을 확인했다. 실제 Windows Chrome에서 Pi·OMP의 제출·삭제 승인 카드와 여러 프로필에서 실행한 대화 4개가 표시된 목록도 다시 확인했다.
- Linux에서 고정한 actionlint 1.7.12, Node 회귀 180건, 문서 검사용 테스트와 로컬·배포물 내부 링크, Python 패키지 검사 4건, TypeScript와 직접 import 검사 통과. Chrome 확장 설명에서 누락된 Pi와 OMP 이름을 보완하고 매니페스트 검사 2건 통과.
- Linux의 실제 OpenCode 1.18.29, 2.5.1과 2.6.3을 각각 새 작업 폴더와 임시 설정으로 실행했다. `node --experimental-transform-types tests/integration/opencode-v1-api.mjs --opencode <실행 파일>`과 v2용 `opencode-v2-api.mjs`에서 모델 호출 없이 각각 14·10·10개 항목 통과.
- 설명을 갱신한 Windows 로컬 ZIP에서 매니페스트에 실린 41개 파일과 실제 구성, 확장 18개 파일, 잠금 파일과 제3자 고지 188건의 일치를 확인했다. 20시드 검증에 쓴 후보와 압축을 풀어 비교하니 확장의 설명 문구와 그 파일의 체크섬만 다르고 두 실행 파일, 확장 실행 코드, 권한은 동일했다.

### Windows Chrome 20시드 검증

제품 코드 `8a570de`의 Windows release 빌드와 Chrome 159.0.8154.108에서 [하네스 검증 절차](testing.md)의 `panel task goals` 6개 조합을 한 실행에서 통과했다. 마지막 확장 설명 수정본 `2eb1d73`과 실행 코드가 일치한다. `node tests/agent/native-report.mjs` 집계와 별도의 전체 과제·시드 조합 대조가 일치했다.

- Windows·WSL의 Pi 1.10.0, OMP 19.8.0, OpenCode 2.6.3에 대해 각 6종 업무 × 시드 101~120을 실행했다. 720건 전부 통과했고 3,960개 채점 조건이 참이었다. 합성 주문 1회, 다른 게시글과 설정의 보존, 정확한 상세 페이지와 원본 탭 유지 등 각 과제의 최종 상태를 검사했다. 입력 거부와 취소 뒤 동작은 별도 시험으로 확인했다.
- 조합마다 도구 호출 2,038회와 최종 응답을 포함한 2,158단계였다. 합계 도구 12,228회, 12,948단계다. 도구 결과를 받아 다음 행동을 고른 것은 정해진 풀이기다. 모의 서버가 고정 보고한 토큰은 조합마다 입력 53,950·출력 15,106이다. 실제 모델이 판단한 별도 6건의 보고량은 합계 입력 15,894·출력 1,859였다.
- 시작은 `samples working`의 연결 1회, 메모리는 한 대화 실행 중의 Windows 작업 집합 또는 WSL RSS 1회다. Pi는 대화 단위, OMP는 프로필 단위 프로세스다. 첫 요청은 패널 전송부터 모의 서버의 첫 요청 수신, 첫 표시는 패널 응답 영역의 표시, 도구 왕복은 명령 전달부터 다음 모델 요청에서 결과 수신까지 측정했다. 시간 단위는 ms, 두 수치는 각각 p50과 p95다.

| 실행 환경 | 과제 | 시작 | 첫 요청 | 첫 표시 | 도구 왕복 | 메모리(MiB) |
|---|---:|---:|---:|---:|---:|---:|
| Pi Windows | 120 | 1167 | 53 / 95 | 194 / 217 | 35 / 196 | 113.5 |
| Pi WSL | 120 | 2006 | 53 / 65 | 188 / 201 | 36 / 184 | 103.4 |
| OMP Windows | 120 | 2665 | 33 / 45 | 81 / 175 | 29 / 177 | 353.2 |
| OMP WSL | 120 | 4211 | 50 / 66 | 189 / 204 | 31 / 177 | 322.2 |
| OpenCode v2 Windows | 120 | 2358 | 48 / 64 | 99 / 204 | 54 / 205 | 310.8 |
| OpenCode v2 WSL | 120 | 2864 | 223 / 262 | 312 / 820 | 100 / 253 | 319.5 |

### 최종 회귀 검사

- Linux에서 `cargo test --offline --locked -p agent-browser-bridge` 508건을 통과했다. 나머지 한 항목은 동시 초기화 검사가 별도 프로세스로 호출하는 보조 함수다. `cargo fmt --all -- --check`와 전체 대상 Clippy 경고 오류 처리 통과. 확장 Vitest 1,681건과 스트레스 3건, 확장 빌드·린트 통과.
- 최종 로컬 ZIP에서 `node windows-run.ts --exe <Bridge> --extension <확장> -- --config native-harness.config.ts` 33건 통과. 실행 경로 6건, 대화 이력·승인 4건, 취소·늦은 응답 4건, 혼합 동시 작업 2건, 질문·권한 4건, 설정 탐색 1건, 프로세스 6건, 모델 선택·스트리밍 4건, Pi 좌표 근거 2건이다. `AB_TEST_DOWNLOADS=1`의 파일·입력·프레임·캡처 6건도 통과했다.
- PowerShell 5.1에서 `harness-profiles`, `recovery-package`, `wsl-settings`, `jsonc`, `diagnostics`, `security-review`, `install`, `runtime-cleanup`, `package`의 9개 검사 스크립트를 격리 실행했다. 초기 복구 시험은 실행기 종료로 중단돼 해당 합성 소유 기록을 시험 전 상태로 복원하고 제거했다. 새 임시 폴더에서 다시 실행해 설치·업데이트·제거 29건, 소유 프로세스 정리 4건, ZIP 재현성과 필수 문서 포함 6건 등 모두 통과했다.
- `node tests/e2e/interop-check.mjs --exe <Windows Bridge>`의 일반·한글 공백 경로에서 MCP·자동 시작·종료와 시험 프로세스·임시 홈 정리를 확인했다. `bridge/tests/windows-runtime.mjs`의 모의 관리 서버에서 Windows·WSL 정상 연결과 재시작, WSL v1 및 v2 일시 장애 복구, 시작 중 조기 종료 5건 통과.
- 임시 폴더에서 v0.9.5를 설치하고 자동 시작 바로 가기, 합성 프로필과 별도 사용자 파일을 만든 후 최종 로컬 ZIP으로 업데이트했다. 파일 41개의 해시와 설치 ID·포트·설정·프로필·소유 기록·바로 가기 유지, 실제 프로세스와 리스너, 진단 오류 없음, 사용자 파일 보존과 제거를 확인했다.
- Linux Chromium 156.0.8078.4에서 `pnpm --filter agent-browser-e2e exec playwright test` 기본 369건 통과. 기본 실행에서 건너뛴 9건은 다운로드 3건, 북마크 2건, BFCache 4건으로 조건을 켜서 각각 통과했다.
- Windows Chrome 159.0.8154.108에서도 기본 369건과 다운로드 3·북마크 2·BFCache 4건을 통과했다. `request-target.windows.mjs` 14개 확인과 `iframe.windows.mjs`의 프레임 3개 시나리오 통과. `release-upgrade.windows.mjs`로 v0.9.5 → v0.10.0 업데이트 후 확장 자동 갱신, 원래 탭과 입력값 유지, 설정 보존과 진단을 확인했다.
- 설치 회귀 실행 후 임시 폴더를 삭제해도 가짜 설치 한 건이 HKCU에 남았다. 수정 전 재현한 뒤 다른 데이터 폴더를 사용하는 프로세스 시험이 끝나면 시험 설치본을 제거하고 등록 정보까지 사라졌는지 검사하도록 고쳤다. 이번 검증에서 만든 항목만 정리했다. `install.tests.ps1 -WslDistribution Ubuntu`의 실제 프로세스 포함 30건이 통과했고 이번 시험 폴더에 해당하는 등록과 실행 중인 프로세스 모두 0건을 확인했다.
- Node의 합성 과제에서 탭이 없는 경우 거절되면서도 결과 디렉터리가 하나 남았다. 단독 실행 전후의 디렉터리 집합 대조로 재현했다. 거절 시 생성된 시험 결과도 종료 시 제거하도록 수정하고 단독 1건과 Node 전체 180건을 다시 실행했다. 모두 통과했고 두 실행 모두 추가되거나 사라진 결과 디렉터리가 없었다.

### PR 패키지와 설치 검사

- [PR #104의 첫 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50719481319)에서 GUI 작업이 새 프로필 검사를 PowerShell 7에서 직접 실행해 실패했다. Windows PowerShell 5.1과 .NET Framework를 사용하는 설치 스크립트의 `Directory.GetAccessControl`을 찾지 못했다. 이 단계에서 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File`로 프로필 검사를 실행하고 반환 코드를 확인하도록 수정했다. 설치본과 폴더 권한 처리는 변경하지 않았다. actionlint 1.7.12와 실제 Windows에서 PR 패키지를 사용한 프로필 검사 통과, 없는 패키지에서는 실패 전달을 확인했다.
- 첫 PR의 Windows 빌드에서 내려받은 ZIP 해시와 매니페스트 41건, 확장 18개 파일, 제3자 고지의 일치를 확인했다. 이 ZIP과 별도 시드 121로 실제 Windows Chrome에서 Windows·WSL의 세 하네스와 합성 응답을 연결했다. 각 조합 6종씩 총 36건과 조건 198개를 통과했다. 앞의 720건과 별도다.
- 같은 Windows ZIP에서 `AB_GUARD_SAMPLES=100`으로 Chrome의 `action-guards.spec.ts`와 `user-confirmation.spec.ts`를 실행했다. 반복 대상 20종 × 100회에서 실패 0건이었다. 실제 이벤트를 센 14종 1,400회에서 의도하지 않은 동작이 없었다. U03은 대상마다 한 번만 승인한 뒤 같은 응답의 재사용과 대상 교체 시 추가 클릭이 없음을 확인했다. 편집한 탭 닫기와 페이지 이탈 승인 U01·U02도 각각 통과했다.

### Windows Chrome 지연 비교

v0.9.5 게시본과 v0.10.0 로컬 패키지(`2eb1d73`)를 Windows x64의 동일한 Chrome 159.0.8154.108 및 Node 24.18.1에서 비교했다. `windows-run.ts --exe <Bridge> --extension <확장> -- --config metrics.config.ts`에 각 패키지를 지정했다. `2cbc82d`의 수집기와 합성 페이지를 고정하고 `AB_METRICS_REQUIRE_QUALITY=1`을 사용했다.

각 칸은 v0.9.5 → v0.10.0의 ms다. 준비 호출을 빼고 50회씩 3세트에서 구한 p95의 중앙값이다. 최초 비교는 구현 전후, 교차 비교는 두 패키지의 실행 순서를 세트마다 바꿨다. 수집기 해시와 각 제품의 실행 파일 해시를 대조하고 두 비교의 12,000개 표본에서 p95를 다시 계산했다. 실제 상태 검사 312건이 통과했다. 잘못된 대상 조작, 거짓 성공, 중복 쓰기, 취소 후 신규 쓰기는 각각 0건이다.

| 조작 | DOM 최초 | DOM 교차 | 신뢰 입력 최초 | 신뢰 입력 교차 |
|---|---:|---:|---:|---:|
| 탭 목록 | 2.7 → 3.3 | 2.3 → 2.2 | 2.8 → 3.5 | 2.6 → 2.1 |
| 입력 | 13.6 → 13.1 | 13.9 → 13.4 | 13.0 → 13.4 | 14.3 → 13.2 |
| 변화 없는 클릭 | 1038.4 → 1039.0 | 1039.5 → 1039.0 | 1055.8 → 1056.3 | 1056.4 → 1056.5 |
| DOM 변경 클릭 | 160.3 → 159.6 | 158.7 → 159.2 | 180.9 → 171.1 | 174.8 → 172.5 |
| 스냅샷 100행 | 12.4 → 12.1 | 10.9 → 11.8 | 12.1 → 12.0 | 11.5 → 11.2 |
| 스냅샷 1천 행 | 18.2 → 19.7 | 20.2 → 19.6 | 25.6 → 21.4 | 19.1 → 17.9 |
| 스냅샷 5천 행 | 41.0 → 45.5 | 43.9 → 45.6 | 43.4 → 44.1 | 50.5 → 46.0 |
| 검색 불일치 100행 | 11.6 → 10.5 | 10.0 → 10.7 | 12.6 → 9.8 | 13.9 → 10.7 |
| 검색 불일치 1천 행 | 17.4 → 18.2 | 16.0 → 17.9 | 22.0 → 17.6 | 20.5 → 16.7 |
| 검색 불일치 5천 행 | 53.4 → 48.8 | 46.4 → 44.4 | 50.6 → 46.5 | 45.5 → 48.4 |

최초에 탭 목록이 DOM 22.2%, 신뢰 입력 25.0%, DOM 5천 행 스냅샷이 11.0% 느렸다. 교차 비교에서는 세 항목이 각각 −4.3%, −19.2%, +3.9%였고 DOM 1천 행 검색 불일치가 11.9% 느렸다. 탭 목록의 최초 기준선만 보더라도 DOM 세트별 p95가 2.7·5.0·2.2ms로 달랐다. 교차 측정 도중 WSL에서 Windows 실행기를 시작하지 못한 한 번은 표본 생성 전 실패했다. 기존의 완료된 결과를 검사한 후 남은 실행을 Windows에서 이어갔다.

두 버전의 `content.js`는 바이트 단위로 일치한다. Bridge에는 요청 소유권 판별이 추가됐다. 이 차이와 브라우저 왕복을 구분하기 위해 세 조작만 같은 측정 함수로 별도 반복했다. 각 입력 방식별로 버전 순서를 교대해 200회씩 6세트, 총 14,400회를 측정했다. 각 행의 p95는 세트별 원자료에서 계산한 중앙값이다. 전체에서 확장 왕복을 뺀 값도 표본별로 먼저 구했다. 두 구간의 p95는 더해서 전체 p95로 환산할 수 없다.

| 조작 | 전체 p95 | 변화 | 확장 왕복 p95 | 나머지 구간 p95 |
|---|---:|---:|---:|---:|
| DOM · 탭 목록 | 2.26 → 2.02 | -10.5% | 1.03 → 0.95 | 1.25 → 1.14 |
| DOM · 1천 행 검색 불일치 | 16.09 → 14.76 | -8.3% | 14.79 → 13.40 | 1.56 → 1.50 |
| DOM · 5천 행 스냅샷 | 43.39 → 44.95 | +3.6% | 41.11 → 41.98 | 2.62 → 2.62 |
| 신뢰 입력 · 탭 목록 | 2.14 → 2.08 | -2.8% | 0.94 → 0.95 | 1.21 → 1.15 |
| 신뢰 입력 · 1천 행 검색 불일치 | 16.47 → 15.79 | -4.1% | 14.92 → 14.29 | 1.61 → 1.49 |
| 신뢰 입력 · 5천 행 스냅샷 | 44.24 → 43.58 | -1.5% | 41.89 → 41.26 | 2.58 → 2.54 |

6세트 중앙값의 최대 증가는 DOM 5천 행 스냅샷의 3.6%였다. 이 항목의 개별 세트 차이는 −5.7%~+7.9%였고 확장 왕복 외 구간의 중앙값은 양쪽 모두 2.62ms였다. 최초와 교차 비교에서 각각 나타난 10% 이상 증가가 큰 표본에서 지속되지는 않았다. 단일 원인을 확정할 수 없어 소유권 검사를 유지했다. 이 결과는 한 PC의 합성 페이지에 한정된다.

## v0.9.5 — 게시 및 이 PC 운영 배포 완료 (2026-12-20)

[PR #101](https://github.com/jihoon22-lee/agent-browser/pull/101)을 [main에 병합](https://github.com/jihoon22-lee/agent-browser/commit/79bff9bfae2abb01dcaeb07222e678513f408076)하고 `79bff9bfae2abb01dcaeb07222e678513f408076`에 주석 태그를 붙였다. [v0.9.5](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.9.5)를 한국 시각 2026-12-20 19:46:04에 최신 릴리스로 한 번 게시했다.

- PR의 [955df64 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50612273079) 13건 통과. Linux 6분 27초, Windows 13분 8초.
- main의 [79bff9b 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50613662770) 13건 통과. Linux 6분 8초, Windows 14분 15초. 이 실행의 Windows 패키지를 게시했다.
- ZIP은 4,390,006바이트다. 두 Windows 실행 파일에는 Authenticode 서명이 없다. ZIP SHA-256은 `4cf2921c40c5c21e128db4d6bd72ef4c19def594adc5feb7c56f7bb5b1f45800`이다. ZIP과 체크섬을 다시 받아 main CI 원본 및 GitHub의 파일 해시와 대조했다. 매니페스트 41개 항목과 확장 파일 18개, 배포 문서·잠금 파일·고지를 확인했다.
- 게시 전후 Windows Chrome 159.0.8154.108의 격리 설치에서 v0.9.4를 업데이트했다. 확장 자동 갱신, 기존 탭과 입력값, 설정 유지와 진단을 확인했다. 다시 내려받은 배포본에서 로컬 합성 응답과 WSL OpenCode 2.5.1·2.6.3으로 한글 입력, 승인 시 한 번 실행, 거절 시 실행 없음, 선택 요소를 저장한 파일과 미리 보기 일치를 확인했다.
- 한국 시각 2026-12-20 19:47:24에 이 PC의 기존 Windows 설치를 게시본으로 업데이트했다. 파일 41개가 일치했고 설치 ID, 포트, 페어링을 포함한 설정, 런타임 설정과 소유 기록이 유지됐다. 설치기가 자동 시작 바로 가기를 다시 만들어 파일 해시가 바뀌었다. 자동 시작 설정은 유지됐고 새 바로 가기의 등록 해시, 대상, 인수, 작업 폴더, 설명, 창 상태와 시작 스크립트를 직접 확인했다. 로그아웃 후 재로그인은 시험하지 않았다. 실행 중인 Bridge와 리스너가 일치했다.
- 운영 설치의 진단 오류는 0건이었다. 사용자 Chrome이 연결되지 않고 OpenCode가 실행 중이지 않아 확장 연결·OpenCode·MCP·모델 경고 4건은 업데이트 전과 같았다. 이 프로필의 모델 동작은 확인하지 않았다. 확장 버전이 이전 버전으로 남아 있다면 개발자 모드를 켠 상태에서 `chrome://extensions`를 열어 새로고침한다.

### 출시 전 검증

단일 릴리스 계획의 기준은 `main` `89141ff`와 v0.9.4 게시본이다. 아래 측정은 각 항목에 표시한 빌드를 사용했다.

### 조작과 패널

- Chrome이 같은 탭의 ID를 교체하면 이전 캡처를 무효화하고 기존 재관찰 의무를 보존한다. 작업 관리 테스트 50건과 D17·L03으로 확인했다. `find`는 일부 자식 프레임만 읽지 못했을 때 잘리지 않은 최상위 문서의 유일한 정확 일치를 허용한다. 스냅샷 번호에 `f0e`가 들어가도 자식 프레임을 최상위로 오인하지 않는다.
- 가린 iframe 문서가 하나로 확인될 때에만 그 안의 닫기 후보를 연결한다. ARIA 선택지는 해당 위젯과 연결된 목록에서 찾으며, 누르는 중에 대상이 사라지면 교체된 버튼에 남은 클릭을 보내지 않는다. 제출·삭제 확인은 기본 꺼짐이다. 켰을 때의 승인은 같은 요청·문서·이름·대상에 한 번만 적용된다.
- 주소 단서가 없는 iframe에서 후보가 빠진 공개 평가 기록을 보고 합성 페이지로 두 경우를 확인했다. 가린 프레임이 이동하면 원래 주소와 일치하는 형제 프레임의 버튼이 후보에 들어갔다(G16). `src` 속성 없이 이동한 프레임에서는 버튼이 빠졌다(G17). `81cb15f`는 부모가 실제로 가린 요소를 다시 검사하고, 자식이 자신의 위치를 확인한 뒤 같은 문서의 후보만 연결한다. 수정 전 두 실패와 수정 후 직접 지목한 버튼만 눌리는 것을 확인했다. 공개 페이지에서는 가림 후보가 있었던 비율과 실제 사용을 따로 집계했다.
- 대화별 소유권, 패널을 다시 열 때의 이벤트 순서, 한글 조합 중 제출, 프로젝트 밖 파일 후보, 중지한 요청의 뒤늦은 첨부 복구를 검증했다. 선택 요소에서 역할과 이름으로 초안을 만들 수 있다. 집계 진단에는 세션 ID·URL·원문이 없고 표 내보내기에는 실제 셀이 들어간다.

### CI와 로컬 검증

- [`0fc4a2c`의 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50525259079)는 Windows Node 경로 검사를 포함해 13개 작업을 모두 통과했다. Linux 5분 53초, Windows 11분 16초였다. CI 병합 트리와 PR 트리가 일치했다. 아티팩트·ZIP·내부 파일 41개의 해시를 확인했고, 확장 파일 18개는 직전 Windows CI 패키지 및 로컬 측정본과 바이트가 같았다.
- 이 PC에서도 `858f7c9`의 Windows CI 패키지로 Chrome 검사 369건을 통과했다. 캐시를 켠 기본 364건과 따로 실행한 북마크 2건, 다운로드·PDF 3건이다. Linux Chromium과 검사 이름을 대조해 누락·중복이 없음을 확인했다.
- Windows Node 24.18.1에서 E2E 실행 환경 단위 검사를 실행하니 8건 중 1건이 실패했다. Linux를 지정한 경우에도 Windows 경로 구분자를 사용했다. `b2a8a47`에서 지정한 플랫폼에 맞춰 경로를 조합하고 Windows CI에 검사를 추가했다. 수정 후 실제 Windows 8건과 Linux Node 전체 165건, E2E 타입 검사, actionlint를 통과했다. 호스트와 지정 플랫폼이 같은 경우의 수정 전후 설정·오류는 Linux와 Windows에서 각각 8개 입력 모두 일치했다.
- 위 수정으로 [수집기](browser-quality-metrics.md)의 해시가 달라졌다. `858f7c9`까지의 비교는 그때의 수집기를 쓴 양쪽 표본으로만 계산했다. 이전 측정 파일과 해시는 유지했다.
- [`858f7c9`의 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50521453325)는 13개 작업이 모두 통과했다. 실행 생성부터 Linux 필수 검사 완료까지 6분 2초, Windows 14분 2초였다. PR과 CI의 병합 결과가 같은 소스 트리임을 확인했다. GitHub 아티팩트와 내부 ZIP, 매니페스트의 파일 41개를 해시로 검증했다. 확장 파일 18개는 로컬 측정본과 바이트가 일치했다. 다음 측정에서 두 빌드는 같은 소스의 Windows용 Bridge를 각각 Windows CI와 WSL의 `cargo xwin`으로 빌드했다.
- [`93ccd84`의 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50519853378)는 13개 작업을 모두 통과했다. Linux 6분 12초, Windows 14분 40초였다. CI가 검사한 병합 트리와 PR의 소스 트리가 같았다. Windows에서 ZIP의 41개 파일을 매니페스트와 대조하고 Bridge와 확장의 버전이 0.9.5임을 확인했다.
- `c1ccef6`에서 1만 행을 그린 뒤 브라우저가 응답할 때까지의 시간을 따로 재는 진단 옵션을 추가했다. 긴 프레임 뒤에 대기를 다시 시작하는 경우, 닫힌 페이지, 끝나지 않는 프레임을 포함해 Node 162건과 E2E 타입 검사, 문서 링크 검사를 통과했다. 옵션 사용 여부에 따른 실제 결과는 아래에 구분했다.
- `9c6fd36`에서 Linux Chromium 156.0.8078.4와 Windows Chrome 159.0.8154.108의 E2E 검사를 각각 369건 통과했다. 각 검사 이름을 대조해 누락과 중복이 없음을 확인했다. 두 환경에서 탭 교체(D17), 메모리에서 내려간 탭 다시 읽기(L03), 쓰기 도중 서비스 워커 종료(R26)도 통과했다. Linux의 합성 평가 실행기와 탭 준비 검사 7건도 통과했다.
- Linux에서는 기본 360건과 별도 다운로드·PDF 3건, 북마크 2건, 뒤로/앞으로 캐시 4건을 실행했다. Windows에서는 캐시를 켠 364건과 권한을 분리한 북마크 2건, 다운로드·PDF 3건을 실행했다. 마지막 묶음을 시작하기 전 WSL 연결에 `accept4 failed 110`이 발생했다. Windows 테스트 프로세스나 결과가 생성되지 않았음을 확인하고 해당 묶음만 다시 실행했다.
- `9c6fd36`의 확장 단위 검사 1,650건을 통과했다. V8 줄·분기 커버리지는 전체 92.54%·80.57%, `advanced-browser.ts` 99.36%·84.94%, `opencode-v2/client.ts` 99.78%·86.47%다. 워커 한 개로 실행했다.
- `9c6fd36`의 Linux Rust 489건(작업 관리 50건 포함), Node 159건, 스트레스 3건, Python 4건을 통과했다. Rust 보조 프로세스 1건은 단독 실행 대상에서 제외했다. rustfmt, 전체 타깃 Clippy, 어댑터 직접 로드, 확장 lint와 타입 검사, E2E 타입 검사, 문서 링크도 통과했다. 라이브러리에 `unwrap_used`와 `expect_used`를 별도로 켠 경고는 4건이다.
- 같은 소스의 Windows 런타임 68건과 실제 WSL을 쓰는 6건을 통과했다. 버전 조회 중 사전 확인, 포트 충돌 후 정리, 서버 조기 종료의 Windows Node 검사 3건도 통과했다. 직전 `5eede00`과 확장 파일을 대조해 중지·삭제 응답 대기 시간과 빌드가 생성한 해당 파일 참조만 바뀐 것을 확인했다.

<details>
<summary>이전 빌드에서 발견한 실패와 재검사 기록</summary>

- `5eede00`에서 Linux Rust 487건(작업 관리 50건), Node 159건, 스트레스 3건, Python 4건을 통과했다. Rust 보조 프로세스 1건은 단독 실행에서 제외했다. rustfmt와 전체 타깃 Clippy, 확장 lint, E2E 타입 검사, 어댑터 직접 로드와 문서 검사가 통과했다. 라이브러리의 `unwrap_used`와 `expect_used`를 별도로 검사한 경고는 4건이다.
- 같은 소스의 Windows용 Rust 테스트 실행 파일을 빌드해 Windows에서 런타임 기본 검사 66건과 실제 WSL이 필요한 6건을 별도로 통과했다. 화면 숨김 검사에 쓰는 자식 프로세스는 독립 테스트로 세지 않았다.
- [`4f4f8bb`의 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50501542306)는 13개 작업이 모두 통과했다. Linux 6분 1초, Windows 13분 58초였다. Windows ZIP의 체크섬과 매니페스트 41개 항목을 검증했다. `5eede00` 로컬 Windows 패키지의 확장 파일 18개는 이 CI와 `81cb15f`의 확장과 바이트까지 같았다.

- `81cb15f`의 Rust 483건(작업 관리 50건 포함), Node 159건, 스트레스 3건, Python 4건, 확장 lint와 타입 검사, 문서 확인을 통과했다. 보조 프로세스로만 쓰는 Rust 1건은 단독 실행에서 제외했다. rustfmt·전체 타깃 Clippy 검사와 별도 `unwrap_used`·`expect_used` 4건도 이전과 같았다.
- Windows 전체 검사와 확장 커버리지 검사를 함께 실행한 첫 시도에서 확장 1,648건 중 세 건이 5초를 넘겼고 패널 초안 검사가 실패했다. 합성 이벤트가 응답 중으로 바꾼 세션을 상태 조회가 대기 중으로 되돌리는 불일치를 2.5초의 가상 시간으로 재현했다. `cfafe04`에서 두 상태를 일치시키고 응답 중에는 액션을 바로 보내지 않는다는 검사도 추가했다. 해당 네 파일 180건은 제한 시간을 바꾸지 않고 워커 한 개로 다시 실행해 모두 통과했다.
- Windows Chrome C06에서 북마크 접근이 예상대로 거부됐으나 Playwright에 보이는 페이지 수가 1개에서 2개로 바뀌었다. 같은 순서를 16회, 앞선 창·탭 검사까지 포함해 10회 반복했다. 26회 모두 Chrome에 새 탭·이동·제거 이벤트가 없었고 원래 수 차이는 재현되지 않았다. `2c7abb8`에서 권한과 Chrome이 보고하는 탭 ID·URL·이동 예정 URL을 직접 대조하게 바꿨다. 관련 8개 검사를 Windows 5세트, Linux 4세트 실행해 72건 모두 통과했다.
- 위 검사를 반영한 [`e96a5fa` CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50499736414)에서 13개 작업이 모두 통과했다. Linux 5분 43초, Windows 13분 28초였다. 로컬에서 워커 한 개로 전체 커버리지를 다시 검사해 1,648건을 통과했다. 줄 92.55%, 분기 80.56%다. `d014e1b`에서는 한글 입력 테스트의 선택지를 OpenCode v2 `Form.Option` 형식에 맞췄다. 조합 중인 Enter와 키 코드 229로는 추가하지 않고 조합이 끝난 뒤 내용을 한 번만 제출하는 것까지 확인했다. 관련 34건이 통과했다.
- `010ff5c`에서 WSL Linux Rust 483건 통과, 보조 프로세스용 1건 제외. rustfmt와 전체 타깃 Clippy 경고 금지 검사를 통과했다. 라이브러리에 `unwrap_used`·`expect_used`를 별도로 켰을 때 경고는 4건이었다. OpenCode 어댑터 직접 로드, Python 4건, 문서 링크, 확장 lint, 스트레스 3건, E2E 타입 검사와 Node 159건을 모두 통과했다.
- `010ff5c` 확장 V8 전체 1,646건 통과. 줄 92.53%, 분기 80.47%. `advanced-browser.ts`는 99.36%·84.94%, `opencode-v2/client.ts`는 99.78%·86.47%다. 설치된 WSL OpenCode 2.6.3까지 실행기 버전 인식을 확장했고 공개 비교용 OpenCode는 2.5.1로 분리했다.
- `f360c65`의 `extension/dist` 파일 합계 1,480,766바이트, A2UI 의존성 청크 539,397바이트로 압축 전 용량 목표 1,100 KB·280 KB에 미달했다. 공식 React 렌더러와 MessageProcessor, v0.9·v1.0 카탈로그를 사용한다. 확장 시작 시 카드를 지연 로드한다.
- Linux Chromium 156.0.8078.4에서 `564f619`의 기본 E2E 358건을 통과했다. 건너뛴 9건은 별도 프로필에서 다운로드·PDF 3건, 북마크 2건, BFCache 4건을 모두 통과했다. 뒤의 두 묶음은 `fc01245`로 실행했다. 두 빌드의 확장 파일은 모두 동일하다. `fc01245`에서 합성 과제의 정답·오답과 탭 준비 상태를 대조하는 검사 7건도 통과했다.
- [PR #101 첫 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50466173530)에서 R26이 분리 전 저장소 키를 조회해 두 운영 체제에서 실패했다. 테스트가 실제 요청 저장 위치를 보도록 수정하고, 빌드와 단위 검사 및 Windows 설치 검사를 나눴다. [재검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50467988472)의 `0f3a1d3`에서 13개 작업이 모두 통과했다. 실행 생성부터 운영 체제별 필수 검사 완료까지 Linux 6분 36초, Windows 11분 35초였다. WSL 수정 뒤 [`18bd78a` 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50470141510)도 13개 모두 통과했고 Linux 5분 58초, Windows 13분 29초였다.
- `f360c65`에서 스타일 캐시와 도구 대상 관련 테스트 189건, Chromium 6건을 통과했다. 대형 표의 지문 계산 테스트가 빌드·공개 웹 실행과 동시에 진행한 첫 전체 커버리지 검사에서 5초를 넘겼다. 같은 제한으로 관련 19건을 따로 실행하고 전체 검사를 워커 2개로 다시 실행해 모두 통과했다.
- [모델 오류 처리와 판정 재개를 반영한 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50486182390)는 `eba0876`에서 13개 작업을 통과했다. Linux 6분 3초, Windows 12분 35초였다. 실행 기록에 GitHub가 Node 20용 작업을 Node 24로 바꿔 실행한다는 경고가 있었다.
- [GitHub 전환 안내](https://github.blog/changelog/2025-09-19-deprecation-of-node-20-on-github-actions-runners/)에 맞춰 외부 작업 7개를 Node 24를 지원하는 커밋에 고정했다. 각 릴리스와 일치하는 커밋과 `action.yml`을 확인하고 별칭을 포함한 35개 단계의 인수를 대조했다. [`ac1e914` 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50487480669)는 13개 작업이 모두 통과했고 해당 경고가 사라졌다. Linux 6분 27초, Windows 12분 21초였으며 Windows 패키지의 41개 파일 해시가 매니페스트와 일치했다. 확장 파일 18개는 로컬 검증본과 동일하다.

</details>

### 설치본 API 호환성

- Windows Node 24.18.1과 WSL Node 24.18.0에서 OpenCode 1.18.29·2.5.1·2.6.3을 각각 격리해 실제 API와 SSE를 검사했다. 여섯 조합에서 인증·세션·스트림 12건이 통과했다. [v2 명세 비교](opencode-v2-compatibility.md)에서 각 버전의 Windows와 WSL 문서가 일치했다. Windows의 v1 명세는 기존 162개 경로와 188개 연산 모두 일치했다.
- v1 이미지 전달 검사(`tests/integration/opencode-v1-image.mjs`, v0.13.0에서 제거)에서 Node가 확장자 없는 모듈을 찾지 못했다. 두 운영 체제에서 재현한 뒤 `43e499a`에서 가져오기 경로를 고쳤다. 두 환경에서 실행 중인 도구와 MCP 이미지 전달을 확인했다. 위 15개 검사에서 외부 모델 호출은 없었다. CI에는 v1 클라이언트와 이미지 검사 모듈을 Vite 없이 불러오는 동작을 추가했다.
- 관련 확장 테스트 7건, TypeScript와 lint를 통과했다. 확장을 다시 빌드해 18개 파일 모두 성능 측정본 `f360c65`와 바이트 단위로 일치하는 것을 확인했다.

### 빌드 도구와 카드 입력 한도

- `efb492f`에서 [semver 보안 공지](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)에 따라 Babel이 쓰는 6.3.1을 6.3.2로 고정했다. 두 경로 모두 수정판을 불러왔다. `pnpm audit`의 중간 등급 1건은 해소됐고 아래 Zod 경고 1건은 남았다. 새 로컬 ZIP을 `9c6fd36`과 비교해 확장 18개, 두 실행 파일과 고지 대상 188개가 일치했다. 달라진 파일은 문제 해결 안내, 의존성 목록의 lockfile 해시, 패키지 매니페스트였다. 패키징 검사 4건을 통과했다.
- 같은 의존성으로 확장 단위 검사 1,650건을 통과했다. V8 줄·분기 커버리지는 전체 92.54%·80.58%, `advanced-browser.ts` 99.36%·84.94%, `opencode-v2/client.ts` 99.78%·86.47%다.
- `81cb15f`의 압축 전 확장은 1,482,010바이트, A2UI 청크는 539,397바이트다. 별도의 소스맵을 생성해 배포용 청크와 바이트가 같음을 확인했다. 매핑된 구간 중 `@a2ui/web_core`가 약 415 KB, Zod와 JSON 스키마 변환기가 약 76 KB였다. 소스맵은 배포물에서 제외했다. 공식 카탈로그 두 버전과 검증을 유지해 두 용량 목표는 미달했다.
- [Vite 보안 공지](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)에 따라 빌드 도구를 7.3.7에서 7.3.8로 올리고 lockfile을 고정했다. 같은 소스의 `dist` 파일을 모두 비교해 바이트가 같음을 확인했다.
- [Zod 보안 공지](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)의 수정판은 4.6.6이다. 공식 `@a2ui/react`와 `@a2ui/web_core`의 `^3.25.76` 요구와 맞지 않아 설치본은 3.25.76을 유지했다. 카드 처리기가 검증을 시작하기 전에 배열당 1,024개를 넘는 데이터를 거절한다. 한도 안팎과 후속 데이터 갱신, 원문 표시를 확인했다. 이는 입력 제한이며 의존성 경고는 남아 있다.
- 별도 폴더에서 `@a2ui/react` 0.17.1과 `@a2ui/web_core` 0.18.0을 함께 빌드해 비교했다. 마찬가지로 Zod 3.x가 필요하고 의존성 청크가 540,822바이트여서 이 조합은 채택하지 않았다.

### Windows 설치와 런타임

**`0fc4a2c` Windows CI 패키지.** 같은 PC에서 격리된 WSL OpenCode 2.6.3으로 10회 시작·중지를 확인했다. 인증된 HTTP 응답과 브라우저 MCP 연결까지의 중앙값은 **2.614초**(2.444~2.958초)였다. 시작 중 소유권 조회 45회에 시간 초과가 없었고 중지 후 런타임과 포트 예약이 남지 않았다. 진단은 0.381초, 별도 진단 5회에서 `wsl.exe` 직접 자식은 매번 2개였다.

**`858f7c9` Windows CI 패키지.** Windows에서 격리한 WSL OpenCode 2.6.3을 10회 시작하고 중지했다. 인증된 HTTP 응답과 브라우저 MCP 연결까지의 중앙값은 **2.720초**(2.390~3.459초)로 3.2초 목표를 충족했다. 시작 중 소유권 조회 48회 모두 시간 내에 응답했다. 중지 뒤 남은 런타임과 포트 예약은 없었다. 첫 진단은 0.400초였고 별도 진단 5회에서 `wsl.exe` 직접 자식 프로세스는 매번 2개였다. 아래 로컬 빌드와는 측정 시각과 PC 부하가 달라 차이를 빌드 환경의 효과로 해석하지 않는다.

**`9c6fd36` 로컬 패키지로 설치 검사 184건을 통과했다.** Windows 설치 엔진 85건, 마법사 34건, 관리 경로 3건, 표시 배율 4건과 Windows PowerShell 5.1 검사 58건이다. 관리 폴더에서 설치·시작·재설치·제거 후에도 기존 권한과 사용자 데이터가 보존됐다. 실제 설치 첫 화면과 고급 설정을 10·12.5·15·20pt에서 눈으로 확인했다. 8개 화면에서 한글과 버튼이 잘리지 않았으며 `010ff5c`로 검토한 화면과도 바이트가 일치했다.

PowerShell에서 설치·업데이트·제거 30건, 패키지 6건, 이전 게시본에서의 복구 2건, 진단 3건, JSONC 6건, WSL 설정 6건, 안전성 1건, 런타임 정리 4건을 확인했다. 자동 시작과 충돌하는 설치, 자동 시작을 끄고 수동으로 시작하는 경우, 페어링, 포트 충돌 시 사용자 설정과 자동 시작 복구를 포함한다.

**`9c6fd36`의 로컬 release 빌드.** 실제 Windows에서 격리된 WSL OpenCode 2.6.3으로 시작·중지 10회를 모두 마쳤다. 준비 완료는 인증된 HTTP 응답과 브라우저 MCP 연결로 확인했다. 시작 중앙값은 **3.223초**(2.662~3.860초)로 3.2초 목표를 23ms 넘었다. 시작 중 소유권 조회 49회에 시간 초과가 없었고 중지 후 런타임이나 포트 예약이 남지 않았다. 진단은 0.567초였다. 별도 진단 5회에서 `wsl.exe` 직접 자식 프로세스는 매번 2개였다.

WSL 시작 시 첫 조회를 늦춘 별도 실험에서 중지가 실패했다. 그 지연 방식은 적용하지 않았다. 중지 신호 전송과 바로 다음 상태 확인이 각각 15초를 넘기는 상황을 별도 검사용 빌드에 재현했다. 수정 전에는 30.831초 뒤 오류가 났고 기록 1개가 남아 후속 정리에서 중지했다. `9c6fd36`은 시간 초과된 상태 조회만 3초 한도로 한 번 더 시도한다. 종료 신호를 보내기 전에 소유권을 확인하며, 확인할 수 없을 때는 기록을 보존한다.

- 같은 지연을 주입한 수정본의 첫 중지는 41.865초에 성공했다. 이때 중지 전 진단에서 WSL 사전 검사가 20초를 넘겨 실패했다. 같은 바이너리를 다시 실행해 진단 0.378초, 중지 31.816초에 성공했다. 두 번 모두 남은 기록은 없었다. 지연 코드는 배포물에 포함하지 않았다.
- 확장이 중지와 프로필 삭제 응답을 최대 60초 기다리도록 수정했다. 가상 시간으로 35초 뒤 받은 응답을 중복 요청 없이 처리하고 60초가 되면 시간 초과되는 것을 확인했다. 연결과 설정 테스트 51건을 통과했다.

<details>
<summary>이전 빌드의 설치 회귀와 WSL 지연 조사</summary>

`5eede00`에서 WSL 실행 조건과 OpenCode 버전을 동시에 검사한다. 실행 조건이 맞고 시작 옵션을 선택한 뒤에만 전용 프로세스를 시작한다. Windows에서 포트 충돌, 잘못된 작업 폴더, 조기 종료를 재현했다. 실패한 시작의 임시 파일이 제거되고, 기존 잠금 파일이 유지되고, 사용자 지정 여부와 관계없이 중지·삭제·재등록이 가능했다.

격리된 WSL OpenCode 2.6.3으로 로컬 Windows release 빌드를 10회 시작하고 매번 중지했다. 인증된 HTTP 응답과 브라우저 MCP 연결을 확인한 시작 중앙값은 **3.719초**(3.153~4.166초)로 목표 3.2초를 넘었다. 진단은 0.554초였다. 별도 5회 진단에서 `wsl.exe` 직접 자식 프로세스를 매번 2개 확인했다. 시작·중지 뒤 남은 런타임과 포트 예약은 없었다.

- 직전 `4f4f8bb`만 측정한 10회의 중앙값은 3.280초였다. 두 버전을 5회씩 실행하고 순서를 바꿔 다시 5회씩 실행했다. 교차 측정의 중앙값은 3.494초에서 3.436초로 줄었고, 이 경우에도 목표를 넘었다. PC 부하가 달라질 때 차이가 커졌다.
- 단계별 시간만 추가 기록하는 검사용 빌드에서 6회 중 1회 WSL 소유권 조회가 지연됐다. 3·6·12초 대기 후 다시 검사해 소유권과 인증된 HTTP·MCP 준비를 확인했다. 이 시작은 33.644초 걸렸다. 단계 로그는 배포물에 없으며 이 6회는 release 측정과 분리했다.

- `e96a5fa`의 Windows CI 패키지를 검증했다. Windows용 OpenCode 1.18.29 `.exe`·`.cmd`와 2.5.1 `.cmd`, 2.6.3 `.bat`·`.exe`에서 다섯 조합의 검사 42건을 통과했다. v2는 격리된 Windows Chrome 패널과 로컬 합성 응답으로 승인·거절·선택 요소 저장을 확인했다.
- 같은 PC에서 v0.9.4와 `81cb15f`를 5회씩, 순서를 뒤집어 다시 5회씩 측정했다. 격리된 WSL OpenCode 2.6.3 시작·중지를 모두 마친 각 10회의 시작 중앙값은 7.709초(6.084~42.826초)와 5.274초(4.456~42.035초)였다. v0.9.4의 두 번째 묶음에서 별도로 한 번 중지 명령이 실패했다. 정리 후 남은 소유권 기록이 없음을 확인하고 저장된 한 건에 네 건을 추가했다. 이 추가 실행의 첫 진단에서 WSL 사전 확인·실행 파일·OpenCode 오류가 났다. v0.9.5 후보의 두 묶음 첫 진단은 각각 0.743초·0.897초로 정상이다.
- 두 빌드 모두 WSL 소유권 조회 두 번에 각각 약 15초씩 걸린 사례가 있었다. 별도로 실행한 `wsl.exe`의 `/bin/true` 한 번도 6.191초 걸렸다. `6d64588`에서 전용 WSL 프로세스가 준비된 뒤 시작 중 읽기 전용 조회가 시간 초과된 경우에만 3·6·12·15초로 대기 상한을 늘려 다시 검사한다. 기존 시작 제한을 넘겨 새 조회를 시작하지 않는다. 진단과 중지, 소유권을 확인하지 못한 응답의 판정은 유지한다. 런타임 단위 검사 95건과 Windows에서 처음 두 조회를 지연시킨 격리 검사를 통과했다. 이 별도 검사용 빌드에서 3.025초·6.016초 뒤 재시도했고 실제 소유권·HTTP·MCP 준비와 종료를 확인했다. 지연 코드는 배포용 빌드에 없다.
- [`04f7d22` 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50489893006) 13개 작업을 통과했다. Linux 6분 15초, Windows 11분 39초였다. Windows CI 패키지로 실제 Windows용 OpenCode 1.18.29의 `.exe` 7건과 `.cmd` 8건을 검증했다. 동시 시작 요청의 서버 공유, 재시작 뒤 기존 서버 재사용, 종료를 포함한다.
- 같은 패키지의 Windows Chrome 159 패널에서 OpenCode 2.6.3 `.bat`를 승인해 클릭 1회, 2.5.1 `.cmd`와 2.6.3 `.exe`를 거절해 각각 0회를 확인했다. 모델은 로컬 합성 응답을 사용했다. 세 경우 모두 선택 중 버튼이 눌리지 않았고 커맨드·스킬 두 파일이 각각 미리 보기와 일치했다. 최초 검사에서 경로 구분자 차이로 저장을 감지하지 못해 검사 도구에서 Windows 경로를 정규화한 뒤 다시 확인했다.
- 수동으로 지정한 `.bat`가 동작해도 설치기가 자동으로 찾지 못했고, `.cmd`와 다른 경로 문자를 허용했다. 두 문제를 재현한 뒤 `010ff5c`에서 두 형식의 탐색·버전 확인·경로 검증을 통일했다. [이 커밋의 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50493456432)는 13개 작업을 통과했다. Linux 6분 13초, Windows 13분 37초였다. Windows CI 아티팩트와 내부 ZIP의 해시, 매니페스트 41개 항목, 로컬 측정본과 확장 파일 18개의 일치를 확인했다.
- `010ff5c` 로컬 패키지에서 설치 엔진 85건, 마법사 34건, 관리 경로 3건과 네 글꼴 크기 검사를 통과했다. 첫 화면과 고급 설정 이미지 8개는 육안 검토한 이전 이미지와 모두 같았다. PowerShell 설치 검사는 22건을 통과한 뒤 WSL 경로 변환에서 15초를 넘겼다. 직후 WSL 상호 운용 호출에서도 `UtilAcceptVsock` 오류 110이 발생했다. 한글이 포함된 경로 변환을 세 번 확인하고 기존 시간 제한 그대로 설치 검사 30건을 별도로 실행해 모두 통과했다.
- `010ff5c` Windows release Bridge에서 격리된 WSL OpenCode 2.6.3을 10회씩 두 번 측정했다. 20회 모두 시작·중지했으나 시작 중앙값은 부하가 높았을 때 4.839초(4.248~5.646초), 부하가 낮아진 뒤에도 4.434초(3.828~5.565초)로 목표 3.2초를 넘겼다. 각 측정의 첫 진단은 0.581초와 0.620초였다. 별도로 5회 관찰한 진단당 직접 자식 `wsl.exe`는 모두 2개였다.
- Windows PowerShell 5.1에서 설치 30건, 패키지 6건, 이전 게시본에서의 복구 2건, 진단 3건, JSONC 6건, WSL 설정 6건, 보안 회귀 1건, 런타임 정리 4건이 통과했다. 소유한 v1 등록을 v2로 옮기는 경우, 모호한 설정을 보존하는 경우, 포트를 점유해 실패시킨 뒤 원본 설정까지 복구하는 경우를 포함한다.
- C# 설치 엔진 84건, 마법사 34건, 관리 경로 3건 통과. 실제 Windows에서 10·12.5·15·20pt의 설치 첫 화면과 고급 설정을 눈으로 확인했다. 한글 깨짐과 잘린 버튼은 없었다. 권한 변경을 거부하는 폴더에서도 설치·시작·재설치·제거와 기존 사용자 파일 보존을 확인했다. CI는 자체 복사 후 실행되는 사례를 위해 공통 소스를 한 번 컴파일한 독립 실행 파일을 사용한다.
- `69337ba` 패키지로 격리된 Windows Chrome 159.0.8154.108에서 v0.9.4를 업데이트했다. 확장 자동 갱신, 기존 탭 입력값과 설정 유지, 업데이트 후 클릭 한 번과 진단이 통과했다.
- Windows release Bridge와 격리한 WSL OpenCode 2.6.3으로 초기 10회 시작 중앙값 2.764초, 진단 0.356초였다. 이후 재측정에서 한 번 조기 종료를 60초 초과로 표시했다. `7166bed`에서 종료와 시간 초과를 구분했다. 실제 WSL에서 종료 코드 42로 끝나는 실행기로 수정 전 실패와 수정 후 정리까지 확인했고 런타임 관리 23건이 통과했다. 비정상 종료 자체의 원인은 확정하지 않았다. 수정 후 10회는 모두 시작했고 중앙값 3.541초로 3.2초 목표를 넘었다. 진단은 0.370초였고, 이 격리 검사에서 연결하지 않은 확장·모델 경고가 있었다.
- `bcdd304`에서 프로세스별 `cat` 실행을 없앤 뒤 시작 10회 중앙값이 3.308초였다. `fc01245`는 시작 중 Windows의 WSL 포트 전달이 보이면 다음 소유권 검사를 앞당긴다. 프로세스 그룹, 리스너, 인증된 HTTP와 MCP 연결을 모두 확인한 뒤에만 준비 완료로 보고한다. 같은 조건에서 10회 모두 시작과 중지에 성공했고 중앙값은 **3.084초**였다. 개별 값은 2.235~4.526초였다. 진단은 0.432초였고, 별도로 `doctor` 실행 중 5ms 간격으로 직접 자식 PID와 실행 파일 이름을 대조한 5회 모두 `wsl.exe` 2개, 소유권 검사 로그 1건이었다.
- 이 빌드에서 WSL 시작 도중 제어 프로세스 종료, 이전 부팅 기록, 고아 자식 프로세스, v1·v2 프록시 복구와 조기 종료도 확인했다. Windows Chrome 159의 실제 패널을 격리된 WSL OpenCode 2.5.1과 2.6.3에 각각 연결했다. 로컬 합성 응답으로 한글 입력, 승인 전 대기, 대상과 사이트 표시, 승인 시 클릭 1회·거절 시 0회, 대화 응답과 작업 해제를 확인했다.
- `fc01245`에서 설치된 Windows Chrome 159로 기본 362건과 별도로 북마크 2건·다운로드 및 PDF 3건을 통과했다. BFCache를 켜서 실행했다. Linux와 Windows의 전체 테스트 이름 367개가 중복이나 누락 없이 일치했다.
- `18bd78a`의 Windows CI 파일을 GitHub 아티팩트 해시, 내부 ZIP 체크섬과 매니페스트의 41개 파일 해시로 확인했다. 확장 파일 18개는 로컬 검증본과 바이트가 같았다. Windows Chrome의 실제 패널에서 WSL OpenCode 2.5.1·2.6.3 각각 합성 페이지의 버튼을 선택했다. 선택 과정에서 해당 버튼이 눌리지 않았고, 임시 프로젝트에 저장한 커맨드와 스킬 두 파일 모두 미리 보기와 바이트가 같았다. 모델 응답은 로컬에서 합성했다.
- [`3941931`의 Windows CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50473615690)에서 포트 충돌 테스트를 마치고 제거할 때 접근 거부가 발생했다. Windows에서 자동 감지 타이머가 상태 조회를 시작한 시점에 창을 닫아 재현했다. 시작에 실패한 뒤에도 조회 프로세스가 실행 파일을 사용했다. `b8873c8`은 해당 화면의 자동 감지를 멈춘다. 같은 순서로 종료할 때 진행 중인 조회가 없고 제거가 성공했다. 포트를 비우고 **다음**으로 재시도해 페어링 코드를 받는 회귀 검사와 마법사 전체 34건도 통과했다.
- `f360c65`의 확장과 Bridge로 Linux Chromium 156과 Windows Chrome 159에서 E2E 367건씩을 다시 통과했다. 각 운영 체제의 테스트 이름을 대조해 중복과 누락이 없는 것을 확인했다. 합성 정답·오답 및 탭 준비 상태 대조 7건도 통과했다.
- [마법사 수정 뒤 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/50475940674)는 `497fbd1`에서 13개 작업 모두 통과했다. Linux 5분 37초, Windows 13분 3초였다. 이 Windows 패키지의 확장 파일 18개는 로컬 측정본과 모두 일치했다. `497fbd1`의 로컬 패키지에서도 v0.9.4에서의 업데이트, 설치 엔진 84건, 마법사 34건과 관리 경로 3건을 통과했다. 네 가지 크기의 한글 설치 화면과 고급 설정 이미지 8개를 앞서 눈으로 확인한 것과 대조해 바이트까지 일치했다.

</details>

### Windows Chrome 합성 측정

**조작 안전성과 업데이트.** `0fc4a2c`의 Windows CI 패키지로 합성 화면 20종을 100회씩 검사했다. 실제 이벤트를 센 1,400회에서 의도하지 않은 이벤트가 없었다. 600회는 선택·표시·조건의 결과가 일치했다. U01·U02도 통과했다. 격리 설치한 v0.9.4를 업데이트한 뒤 기존 탭의 입력값·설정 보존, 확장 자동 갱신, 진단을 확인했다.

같은 패키지로 WSL OpenCode 2.5.1에서 승인 후 한 번 클릭, 2.6.3에서 거절 후 클릭 0회, 한글 입력과 선택 요소 저장 파일·미리 보기의 일치를 확인했다. Windows용 OpenCode 1.18.29·2.5.1·2.6.3의 실행 파일과 런처 다섯 조합에서 추가 42건을 통과했다. 패널 모델 응답은 로컬 합성 응답이었다.

**Windows CI 패키지 비교 (경로 처리 수정 후).** Windows x64 Chrome 159.0.8154.108에서 v0.9.4 게시본과 `0fc4a2c`의 Windows CI 패키지를 교대로 측정했다. 각 입력 방식별로 50표본씩 세 세트의 최근접 순위 p95를 구하고 중앙값으로 판정했다. [고정 수집기](browser-quality-metrics.md), 브라우저, 실행 파일과 확장 스크립트를 대조했다. 각 빌드의 측정 3,000회와 상태 검사 78건을 통과했다. 오조작·거짓 성공·중복 쓰기·취소 후 쓰기·연결 단절은 0건이었다.

| 항목 (ms) | v0.9.4 중앙값 | v0.9.5 세 세트 | 중앙값 | 상한 |
|---|---:|---|---:|---:|
| DOM 변화 클릭 | 287.8 | 162.9 · 169.5 · 161.7 | 162.9 | 180 |
| 신뢰 입력 변화 클릭 | 665.3 | 171.4 · 172.8 · 166.1 | 171.4 | 240 |
| 신뢰 입력 무변화 클릭 | 1653.6 | 1042.4 · 1040.7 · 1042.5 | 1042.4 | 1100 |
| DOM 5천 행 읽기 | 71.1 | 46.4 · 43.4 · 52.2 | 46.4 | 60 |
| DOM 5천 행 검색 불일치 | 115.5 | 48.7 · 52.1 · 65.7 | 52.1 | 75 |

다섯 항목의 중앙값이 모두 상한 이내였다. 두 버전의 실행 순서를 2회차에 뒤집어 네이티브 Windows 패키지끼리 비교했다. 이전 해시로 수집한 결과와 합산하지 않았다.

<details>
<summary>이전 수집기로 측정한 Windows CI와 로컬 패키지 비교</summary>

[`9c6fd36`의 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50506458041)는 13개 작업이 모두 통과했다. 실행 생성부터 필수 검사 완료까지 Linux 5분 52초, Windows 13분 16초였다. Windows 아티팩트·내부 ZIP·매니페스트 41개 파일의 해시와 고지 대상 188개를 확인했다. 포함된 확장 파일 18개는 로컬 성능 측정본과 바이트가 같았다.

`858f7c9`의 Windows CI 패키지와 `9c6fd36`의 로컬 패키지에서 조작 20종을 각각 100회씩 검사했다. 두 패키지 모두 조작 2,000회를 통과했다. 각 패키지에서 실제 이벤트를 센 1,400회에서 의도하지 않은 이벤트는 0건이었다. 나머지 600회는 선택·표시·조건의 결과가 기대와 일치했다. 별도 U01·U02와 v0.9.4에서 업데이트한 후 확장 자동 갱신, 열린 탭, 설정 보존과 진단을 확인했다.

Windows Chrome에 격리된 WSL OpenCode를 연결했다. 2.5.1에서 승인한 대상은 한 번 클릭됐고, 2.6.3에서 거절한 대상은 클릭되지 않았다. 두 경우 모두 한글 입력, 선택 중 클릭 방지, 커맨드·스킬의 미리 보기와 저장된 파일 일치를 확인했다. 두 커밋의 Windows CI 패키지에서 Windows용 OpenCode 1.18.29·2.5.1·2.6.3의 실행 파일 및 런처 다섯 조합으로 각각 42건을 통과했다. 패널 검사의 모델 응답은 로컬에서 합성했다.

**Windows CI 패키지 비교.** Windows x64 Chrome 159.0.8154.108에서 v0.9.4 게시본과 `858f7c9`의 Windows CI 패키지를 교대로 측정했다. 각 입력 방식별로 50표본씩 세 세트의 최근접 순위 p95를 구하고 중앙값으로 판정했다. [고정 수집기](browser-quality-metrics.md), 브라우저, 실행 파일과 확장 스크립트를 대조했다. 각 빌드의 측정 3,000회와 상태 검사 78건을 통과했다. 오조작·거짓 성공·중복 쓰기·취소 후 쓰기·연결 단절은 0건이었다.

| 항목 (ms) | v0.9.4 중앙값 | v0.9.5 세 세트 | 중앙값 | 상한 |
|---|---:|---|---:|---:|
| DOM 변화 클릭 | 278.8 | 160.8 · 171.3 · 164.9 | 164.9 | 180 |
| 신뢰 입력 변화 클릭 | 667.4 | 176.6 · 172.9 · 170.4 | 172.9 | 240 |
| 신뢰 입력 무변화 클릭 | 1654.6 | 1041.1 · 1039.8 · 1430.4 | 1041.1 | 1100 |
| DOM 5천 행 읽기 | 82.2 | 56.8 · 54.6 · 41.7 | 54.6 | 60 |
| DOM 5천 행 검색 불일치 | 104.5 | 57.7 · 48.6 · 54.4 | 54.4 | 75 |

다섯 항목의 중앙값이 모두 상한 이내였다. 두 버전의 실행 순서를 2회차에 뒤집어 네이티브 Windows 패키지끼리 비교했다. 아래 로컬 빌드 측정과는 별개의 표본이며 두 결과를 합산하지 않았다. 신뢰 입력 무변화 클릭 3회차의 첫 세 표본은 1,100ms를 초과했다. 이 세트의 중앙값은 1,038.5ms, p95는 1,430.4ms, 최댓값은 3,373.6ms였다. 세 표본을 포함해 계산했다.

**로컬 빌드 비교.** [고정 수집기](browser-quality-metrics.md)로 Windows x64 Chrome 159.0.8154.108에서 v0.9.4 게시본과 로컬 `9c6fd36`을 교대로 측정했다. 각 입력 방식에서 50표본씩 세 세트의 최근접 순위 p95를 계산해 중앙값을 비교했다. 중단된 세 번째 DOM 세트는 원본을 그대로 두고 새 이름으로 처음부터 다시 측정했다. 완료된 12세트의 수집기·실행 파일·콘텐츠 스크립트 해시를 대조했다. 각 빌드의 시간 측정 3,000회가 모두 성공했고 상태 검사 78건에서 오조작·거짓 성공·중복 쓰기·취소 후 쓰기·연결 단절이 없었다.

| 항목 (ms) | v0.9.4 중앙값 | v0.9.5 세 세트 | 중앙값 | 상한 |
|---|---:|---|---:|---:|
| DOM 변화 클릭 | 300.1 | 163.6 · 176.2 · 161.8 | 163.6 | 180 |
| 신뢰 입력 변화 클릭 | 696.1 | 168.2 · 171.9 · 173.2 | 171.9 | 240 |
| 신뢰 입력 무변화 클릭 | 1658.7 | 1043.8 · 1042.0 · 1044.9 | 1043.8 | 1100 |
| DOM 5천 행 읽기 | 108.4 | 76.6 · 72.5 · 58.1 | 72.5 | 60 |
| DOM 5천 행 검색 불일치 | 139.8 | 73.7 · 77.0 · 59.3 | 73.7 | 75 |

클릭 세 항목과 검색 불일치의 중앙값은 상한 이내였다. 5천 행 읽기는 108.4ms에서 72.5ms로 단축됐으나 세 세트 중 두 세트가 60ms를 초과했다. 첫 예열에서 중단된 시도는 아래에 별도로 기록했다.

</details>

**5천 행 첫 응답 지연 조사.** `9c6fd36`과 v0.9.4의 교차 측정에서 5세트를 마친 뒤, 후보의 세 번째 DOM 세트가 400회 호출과 1개 상태 검사를 통과하고 5천 행 첫 읽기 예열에서 중단됐다. 연결 단절은 0건이었다. `4f4f8bb` 때도 같은 예열에서 중단된 적이 있다. 실패 데이터를 그대로 보존했다.

- 같은 Windows Chrome의 합성 페이지에서 1천 행을 5천 행으로 바꾸고 즉시 읽는 검사를 따로 했다. 3회 모두 페이지 응답 한도 10초를 넘겨 `TIMEOUT`과 `page-unresponsive`를 받았다. 별도 검사에서 배치를 강제한 뒤에도 발생했다. 예를 들어 5천 행 교체 후 첫 요청과 다음 페이지 응답을 기다린 40.067초 구간을 포함해, 교체 전후에 Chrome이 집계한 렌더러 작업 시간은 698ms였다.
- 확장과 Bridge 없이 새 Windows Chrome 프로필에서 같은 표를 교체하는 비교 검사 6회 중 한 번은 5천 행을 1천 행으로 바꿀 때 37.523초가 걸렸다. 이때 렌더러 작업은 118ms였다. 조사 도중 Windows CPU 사용률은 최대 100%, 사용 가능한 메모리는 최저 666MB였다.
- 별도로 확장과 Bridge 없이 합성 표를 바꾸며 Chrome 추적을 수집했다. 1만 행을 1천 행으로 줄인 뒤 프레임 왕복에 76.528초가 걸렸다. 이 구간에 브라우저 메인 스레드의 `RenderFrameHostImpl::HandleAXEvents`가 76.523초, 그 안의 `BrowserAccessibilityManager::OnAccessibilityEvents`가 76.511초를 차지했다. Windows 접근성 알림 처리 중 긴 지연을 확인했다. 어떤 프로그램이 알림을 받았는지, 각 시간 초과가 모두 같은 원인인지는 확인하지 못했다. 제품의 응답 제한과 고정 측정 절차는 유지했다.

**장시간 연결과 1만 행 검사.** [장시간 검사](browser-quality-metrics.md)의 기본 모드에서 Windows Chrome은 레이아웃 계산(394ms) 직후 첫 스냅샷이 10.018초에 `TIMEOUT`으로 끝났다. 대기 옵션을 추가한 뒤에도 옵션을 끄면 같은 단계에서 10.019초에 실패했다. 이 두 실행은 장시간 연결 검사까지 도달하지 못했다.

- 같은 Windows 패키지에서 큰 표 생성 단계를 분리해 탭 목록 9천 회와 스냅샷 1천 회를 호출했다. 28.352초 동안 오류·연결 단절 0건이었다. 워커 복구 30회 모두 성공했고 p95는 323.3ms였다.
- Windows에서 `AB_SOAK_RENDERED=1`을 지정해 따로 측정했다. 레이아웃 계산 291ms, 브라우저 응답 안정까지 추가 20.942초(최장 왕복 19.979초), 새로고침 후 추가 505ms였다. 대기 후 50회 p95는 1만 행 읽기 107.7ms, 검색 불일치 142.3ms였다. 이어진 1만 회 호출은 29.135초 동안 오류·연결 단절 0건이었고 워커 복구 30회 p95는 293.9ms였다. 이 수치는 즉시 읽기와 5천 행 비교에서 제외했다.
- Linux Chromium에서는 기본 모드로 1만 행 읽기와 검색 불일치가 각각 50회 p95 141.7ms·147.3ms였다. 이어진 1만 회 호출에서 오류·연결 단절 0건, 워커 복구 30회 p95 305.1ms였다. `c1ccef6`에서 기본 모드와 응답 대기 모드를 따로 실행해 각각 1만 회 호출과 복구 30회를 오류·연결 단절 없이 마쳤다. 두 모드의 읽기 p95는 100.8ms와 80.1ms, 복구 p95는 275.3ms와 327.5ms였다.

<details>
<summary>이전 후보의 브라우저 측정 기록</summary>

[`5eede00`의 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50504397594)는 13개 작업이 모두 통과했다. Linux 5분 58초, Windows 12분 20초였다. Windows CI 패키지의 41개 파일 해시를 모두 검증했다. 패널의 승인·거절·선택 요소 저장과 실행기 동작을 포함해 Windows용 OpenCode 1.18.29·2.5.1·2.6.3 다섯 조합의 42개 검사를 통과했다.

로컬 `5eede00`에서 합성 화면 20종을 각각 100회 검사했다. 실제 이벤트를 센 1,400회에서 의도치 않은 이벤트가 0건이었고 나머지 600회는 선택·표시·조건 검증을 통과했다. U01·U02도 통과했다. 격리한 v0.9.4에서 업데이트한 뒤 확장 자동 갱신, 기존 탭과 설정 유지, 진단을 확인했다. 로컬 합성 응답과 WSL OpenCode 2.5.1을 사용한 패널에서 승인한 대상은 정확히 한 번 눌렸고, 2.6.3에서 거절한 대상은 눌리지 않았다. 선택 자체로 버튼이 작동하지 않았으며 두 버전 모두 저장한 커맨드와 스킬이 미리 보기와 일치했다.

[`81cb15f`의 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50497146847) 13개 작업이 통과했다. Linux 6분 15초, Windows 11분 58초였다. Windows 아티팩트와 내부 ZIP의 해시, 매니페스트 41개 항목, 고지 대상 188개와 확장 파일 18개를 대조했다. 확장은 로컬 release 패키지와 바이트가 같았다.

로컬 `81cb15f`에서 G16·G17을 포함한 조작 20종을 각 100회 실행했다. 실제 이벤트를 센 14종 1,400회에서 의도하지 않은 동작이 없었다. 나머지 6종 600회는 선택·표시·조건 등 기대 결과와 일치했다. 별도 U01·U02, v0.9.4에서의 확장 자동 갱신, 기존 탭과 설정 보존, 진단을 확인했다. 격리된 WSL OpenCode 2.5.1에서 승인한 대상은 한 번, 2.6.3에서 거절한 대상은 0번 눌렸다. 두 경우 모두 선택 요소로 저장한 커맨드·스킬이 미리 보기와 일치했다.

`4f4f8bb`의 비교에서는 12세트 중 8세트를 완료했다. 9번째 세트인 신뢰 입력 2회차에서 먼저 수집한 400회가 성공한 뒤 5천 행 읽기의 예열 요청이 `TIMEOUT`으로 끝났다. 연결 단절은 기록되지 않았다. 중단된 측정은 따로 보존하고 이후 빌드의 세트에 합치지 않았다.

`041a173`에서 [조작 검사](../tests/e2e/action-guards.spec.ts)와 [일회성 승인](../tests/e2e/user-confirmation.spec.ts) 18종을 각각 100회 실행해 오조작 0건이었다. U01·U02는 한 번씩 별도로 통과했다.

[고정 수집기](browser-quality-metrics.md)로 Windows Chrome 159.0.8154.108에서 v0.9.4 게시본과 `041a173` release 빌드를 비교했다. 각 입력 방식마다 50회씩 세 세트의 최근접 순위 p95 중앙값이다. 각 빌드에서 실제 상태 78건이 모두 일치했고 오조작·거짓 성공·중복 쓰기·취소 후 쓰기·단절은 0건이었다.

| 항목 (ms) | v0.9.4 | 1차 후보 | 목표 상한 |
| --- | ---: | ---: | ---: |
| DOM 변화 클릭 | 282.3 | 167.4 | 180 |
| 신뢰 변화 클릭 | 671.2 | 175.1 | 240 |
| 신뢰 무변화 클릭 | 1657.6 | 1045.2 | 1100 |
| DOM 5천 행 읽기 | 88.8 | 67.3 | 60 |
| DOM 5천 행 검색 불일치 | 120.4 | 64.9 | 75 |

일부 측정은 설치 회귀 검사와 병행했다. 읽기 상한을 넘겨 이후 `4a12ccc`·`926cab0`에서 표시한 ref만 지문을 보관하고 일반 문서의 중복 순회를 제거했다. `7166bed` 재측정에서 DOM 5천 행 읽기 p95는 65.3·39.6·42.7ms, 검색 불일치는 77.3·51.5·61.7ms였다. 중앙값 42.7·61.7ms로 두 상한을 충족했고, 각 1회차 값은 상한을 넘었다. 같은 패키지에서 18종 × 100회 모두 통과했다. 이 중 12종은 의도하지 않은 이벤트를 직접 세었고 6종은 표시·선택·조건 등 결과를 대조했다. U01·U02와 이전 게시본의 업데이트 검사도 통과했다.

두 번째 비교(`7166bed`)에서 각 빌드의 시간 측정 3,000회와 실제 상태 대조 78건을 다시 확인했다. 실패·오조작·거짓 성공·중복 쓰기·취소 후 쓰기·단절은 모두 0건이다. 50회씩 세 세트에서 구한 p95의 중앙값은 다음과 같다.

| 항목 (ms) | v0.9.4 | 2차 후보 | 목표 상한 |
|---|---:|---:|---:|
| DOM 변화 클릭 | 287.8 | 169.2 | 180 |
| 신뢰 변화 클릭 | 671.8 | 175.0 | 240 |
| 신뢰 무변화 클릭 | 1654.7 | 1044.5 | 1100 |
| DOM 5천 행 읽기 | 81.2 | 42.7 | 60 |
| DOM 5천 행 검색 불일치 | 101.6 | 61.7 | 75 |

`fc01245`의 3차 비교에서도 18종 × 100회, 이전 게시본에서의 업데이트, 각 빌드의 시간 측정 3,000회와 상태 대조 78건을 통과했다. DOM 변화 클릭 287.6 → 175.8ms, 신뢰 변화 클릭 674.5 → 175.0ms, 신뢰 무변화 클릭 1656.7 → 1046.2ms였다. DOM 5천 행 검색 불일치는 115.6 → 60.0ms, 전체 읽기는 84.2 → 63.2ms였다. 읽기는 63.2·46.9·72.9ms로 두 세트가 상한을 넘었다. 신뢰 입력 모드의 전체 읽기는 55.1ms였다. `f360c65`에서는 컨테이너 가시성 검사 시 읽은 스타일을 바로 이어지는 포인터 검사에 사용한 뒤 해제한다. 테스트에서 목록에 표시하지 않은 컨테이너 39개의 스타일이 스캔 도중 캐시에 남아 있던 현상을 재현하고 수정했다.

**`f360c65`에서의 4차 로컬 성능 비교**도 같은 수집기, Chrome 159.0.8154.108, Windows x64 release 빌드를 사용했다. 두 빌드 모두 시간 측정 3,000회가 성공했고 상태 대조 78건에서 의도하지 않은 조작·거짓 성공·중복 쓰기·취소 후 쓰기가 없었다. 연결 단절은 없었다. WSL에서 6번째 Windows 실행기를 시작하기 전에 프로세스 간 통신 오류가 나서 앞선 5세트를 보존하고, 출력이 생성되지 않은 세트부터 이어서 측정했다.

| p95 항목 (ms) | v0.9.4 중앙값 | v0.9.5 세 세트 | 중앙값 | 상한 |
|---|---:|---|---:|---:|
| DOM 변화 클릭 | 286.4 | 169.4 · 161.0 · 164.8 | 164.8 | 180 |
| 신뢰 변화 클릭 | 664.6 | 167.9 · 184.4 · 174.4 | 174.4 | 240 |
| 신뢰 무변화 클릭 | 1655.6 | 1049.3 · 1044.0 · 1042.5 | 1044.0 | 1100 |
| DOM 5천 행 읽기 | 105.3 | 57.0 · 54.8 · 47.2 | 54.8 | 60 |
| DOM 5천 행 검색 불일치 | 134.6 | 63.2 · 60.2 · 51.1 | 60.2 | 75 |

이 빌드로 18종 × 100회 조작 검사, U01·U02, v0.9.4에서 업데이트, OpenCode 2.5.1 패널의 승인과 2.6.3 패널의 거절, 두 버전의 선택 요소 저장을 다시 확인했다. 이후 `b8873c8`은 설치 마법사의 자동 감지만 수정했다. 두 로컬 패키지의 Bridge와 확장 파일은 모두 동일하다.

**`010ff5c`의 5차 비교**에서 각 빌드 3,000회와 상태 대조 78건을 통과했다. DOM 변화 클릭 300.3 → 179.4ms, 신뢰 변화 클릭 697.4 → 185.6ms, 신뢰 무변화 클릭 1661.4 → 1053.3ms였다. DOM 5천 행 읽기는 114.0 → 76.1ms, 검색 불일치는 156.9 → 76.8ms로 두 항목 모두 상한을 넘었다. 확장 파일이 동일했던 4차와도 차이가 있었고, 이 PC에서 다른 작업이 실행 중이었다.

</details>

### 공개 웹 평가

격리된 Chromium과 OpenCode 2.5.1, Code Mode 꺼짐, 기존 허용 모델로 측정한다. 기존 100개 과제의 시작 페이지를 사전 확인했다. 앞서 평가에 사용한 150개를 제외하고 남은 150개를 예비 순번까지 점검한 결과 17개에 접근할 수 있었다. 접근할 수 없었던 133개는 HTTP 403이 110개, HTTP 200이어도 자동화 확인 화면이 나온 경우가 5개, HTTP 404가 4개, HTTP 400이 1개, 탐색 오류가 13개였다. 탐색 오류에 해당하는 시작 사이트 4곳을 한 번씩 다시 확인했으나 추가로 도달한 과제는 없었다. 도달한 17개 중 4개는 가림 복구 수정 전 예비 측정에 사용해 최종 후보의 새 과제로 쓸 수 있는 것은 13개다. 차단을 우회하거나 기존 과제를 미사용 표본으로 다시 세지 않는다.

- 2.5.1과 2.6.3에서 짧은 합성 요청의 답이 모두 일치했다. 초기 HTTP 503이 해소된 뒤에도 긴 요청에서 연결 끊김과 시간 제한이 나타났다.
- 12월 20일 02시 59분(한국 시각) 격리된 2.5.1과 설치된 2.6.3으로 각각 짧게 확인했다. 두 요청 모두 HTTP 503과 점검 안내가 왔다. 안내에서 종료 시각을 확인하지 못했다. 추가 모델 요청을 보내기 전에 자동 재시도를 중단했다.
- `4cd18e6`로 직전 버전에서 실패가 많았던 20개 과제를 실행했다. 모두 시작 페이지에 도달했고, 최종 답변 1개, 600초 만료 16개, 모델 연결 오류 2개, HTTP 429 1개였다. 기록된 142회 도구 호출 중 30회(21.13%)가 실패했다. 가림 2회(1.41%) 모두 후보를 제시해 바로 다음 호출에서 사용했다. 직전 버전의 같은 과제 20개는 595회 호출 중 실패 133회, 가림 44회 중 후보 제시 14회였다. 실행 중단 비율과 호출 수 차이가 커서 이 결과로 성능 개선을 추정하지 않는다.
- `415bf76`부터 모델 접근·할당량·비용 제한이나 연속된 두 번의 모델 서버 오류가 발생하면 남은 과제 배정을 멈추고 진행 중인 과제를 마친 뒤 집계를 저장한다. 합성 실행으로 재개 시 기존 결과가 바뀌지 않는 것을 확인했다. `57c009a`부터 가림 오류율, 후보 제시율, 사용률을 구분해 집계한다. 판단 기준과 프롬프트는 같다.
- 재개 시 남은 이미지가 섞이지 않도록 `ecc4379`에서 완료한 실행의 촬영 목록과 순서를 검사한다. 목록에 기록한 파일이 없거나 중복되면 모델에 보내지 않는다. `39a4f6c`에서 Playwright를 실행할 때 과제마다 남아 있던 패키지 관리 프로세스를 없앴고 실행기 시작 실패도 배정 중단 사유에 포함했다.
- [실행기·촬영 목록 보완 후 CI](https://github.com/jihoon22-lee/agent-browser/actions/runs/50482623298)는 `e38a820`에서 13개 작업이 모두 통과했다. Linux 6분 5초, Windows 13분 46초였다. Windows 패키지의 확장 파일 18개는 측정본과 일치했다. 이 CI 패키지로 Windows Chrome의 격리된 설치를 v0.9.4에서 업데이트했다. 확장 자동 갱신, 탭 입력값과 설정 유지, 진단을 확인했다. 패널과 WSL OpenCode에 로컬 합성 응답을 연결해 사전 승인·거절, 한글 입력, 커맨드·스킬 두 파일과 미리 보기의 일치도 확인했다.
- 첫 회차와 미사용 과제에서 진행 중이던 요청 5건이 약 1초 사이에 상태 코드 없이 끊긴 뒤 모델이 HTTP 503을 반환했다. `b4edf00`부터 상태 코드 없는 모델 요청 실패와 스트림 오류도 연속 오류에 포함한다. 같은 순서의 합성 테스트로 수정 전 실패와 수정 후 추가 과제 배정 중단을 확인했다.
- `1a67213`에서 `details.coveredBy`가 있는 가림 오류도 집계한다. iframe 후보가 있어 안내 문구가 달라진 합성 기록으로 누락을 재현했다. 당시 완료한 85개 실행의 기록에서 빠른 회귀와 짝 비교를 다시 집계했으며 수치는 바뀌지 않았다.
- `5ab7702`부터 판정이 실패한 과제는 핵심 조건이나 개별 이미지 판정 요청이 같으면 해당 응답만 다시 쓸 수 있다. 권한을 다시 확인하고 최종 판정은 새로 받는다. 합성 기록에서 바뀐 이미지·과제·설정, 편집하거나 마스킹이 필요했던 응답은 재사용하지 않았다.
- 중단 시점에 `89141ff` 30개, `f360c65` 31개, 미사용 과제 4개의 실행 기록이 저장돼 있었다. 600초 만료가 각각 21·20·1건, 모델 요청 오류가 6·6·3건이었다. 양쪽 모두 판정까지 끝난 쌍은 1건뿐이었다. 빠른 회귀를 합한 85개 실행의 결과·증거·판정 파일 727개의 해시를 대조했다. 이후 가림 복구가 바뀌어 `f360c65`의 31개와 해당 빌드의 미사용 과제 4개는 예비 측정으로 분리했다. 이 시점의 예비 판정은 후속 비교에서 제외했다.
- 같은 버전 번호의 다른 확장으로 재개할 수 있고 판정만 다시 실행해도 실행 당시의 빌드와 Code Mode가 바뀌는 문제를 합성 기록으로 재현했다. `93ccd84`에서 새 실행은 시작 전에 파일 해시와 실행 조건을 고정한다. 합성 CLI로 확장 파일 변경 시 거부, 판정만 할 때 원래 빌드 유지, 과제 목록의 원본 커밋 대조, 예전 실행의 빌드 미상 처리를 확인했다. Node 165건을 통과했다. 기존 85건은 별도 보관한 빌드와 결과 해시를 다시 확인했다. 727개 파일의 변경·누락은 없었다.

#### 이번 측정에서 확인한 범위

12월 20일 08시 01분(한국 시각)에 격리한 OpenCode 2.5.1과 설치된 2.6.3에서 합성 요청 두 건 모두 재시도 없이 예상한 답을 받았다. 공개 과제는 2.5.1에서 이어서 실행했다. 이후에도 일부 요청에서 HTTP 429가 발생했다.

- 고정 과제 600회 중 348회를 실행했다. 두 빌드 모두 1회차 100개를 완료했고 2회차는 각각 72개와 76개에서 중단했다. 3회차는 실행하지 않았다. 기존 30개에 점검 전 기록이 섞였고 개별 화면 판정의 비용이 커져, 추가 실행과 이미지 판정을 멈추고 저장된 기록으로 직접 측정했다. 기존 결과나 시간 초과 기록은 교체하지 않았다.
- 미사용 50개 목표 중 최종 후보로 새로 실행할 수 있었던 13개에서는 답변 7개, 시간 초과 4개, 모델 오류 2개를 기록했다. 기존 비교 표본에 합치지 않았다. 탐색 오류 중 다운로드를 시작한 5개를 제외한 8개는 다른 시간대에 사이트 3곳을 다시 확인해도 열리지 않았다.
- **전체 성공률 60%, 5%p 개선, 3회 모두 성공 40개는 판정할 수 없다.** 답변이 있어도 성공으로 간주하지 않았다. 공개 과제에는 아래 방식으로 미리 정의한 정답 조건이 없었다. 결과를 본 뒤 조건을 만들어 성공률을 계산하지 않았다.

| 고정 과제의 실제 기록 | v0.9.4 | v0.9.5 후보 | 목표 |
|---|---:|---:|---:|
| 실행 / 답변 | 172 / 106 | 176 / 149 | 각 300회 |
| 600초 만료 / 모델 오류 / 빈 답 | 53 / 12 / 1 | 19 / 8 / 0 | — |
| 도구 실패 | 431/3,078 (14.00%) | 482/3,447 (13.98%) | ≤10% |
| 가림 오류 | 72/3,078 (2.34%) | 80/3,447 (2.32%) | ≤2% |
| 가림 후보 제시 | 66/72 (91.67%) | 72/80 (90.00%) | ≥85% |
| 다음 도구에서 후보 사용 | 16/66 | 19/72 | — |
| 모델 단계 / Bridge 호출 중앙값 | 16 / 15 | 17.5 / 16.5 | ≤14 / ≤13 |
| 토큰 중앙값 | 67,609 | 60,635 | ≤38,000 |

단계와 토큰은 각각 169개, 176개에 값이 있었다. 같은 과제·회차에서 모델·실행기 오류를 제외하고 양쪽 기록이 있는 154쌍에서는 단계 중앙값 16→16.5, 호출 15.5→15.5, 토큰 70,667.5→59,031이었다. 걸린 시간의 중앙값은 267.3→179.75초였다. 조기에 멈춘 실행도 포함하므로 이 차이로 성공한 과제의 처리 속도를 추정할 수 없다.

기존 WebJudge에서 양쪽 판정이 모두 유효했던 33쌍은 기존 11개, 후보 25개가 성공이었다. 이 중 점검 전 기존 빌드의 30개 과제를 양쪽에서 빼면 14쌍만 남는다. 양쪽 모두 성공 6개, 기존만 성공 1개, 후보만 성공 3개였다. 차이는 +14.29%p로 과제 단위 10,000회 복원 추출의 95% 구간은 −14.29~+42.86%p였다. 표본이 작고 판정이 끝난 순서에도 영향을 받으므로 공개 웹 성공률 개선을 주장하지 않는다.

#### 화면을 찍지 않는 목표 판정

- [기본 측정 방식](testing.md#중간-조건과-최종-상태를-직접-확인하기)은 브라우저의 실제 응답과 마지막 상태를 로컬에서 대조한다. 모델이 요청한 단계 조건과 사전 지정한 과제 전체 목표를 분리한다. 오류로 실행되지 않은 묶음의 뒷부분, 불확실한 실행, 모호하거나 잘린 결과에는 성공을 부여하지 않는다. 이전 기록을 읽을 때도 이미지와 외부 모델이 필요 없다.
- 고정 348회와 별도 13회에서 입력·선택·대기 조건 1,332건을 읽었다. 5회 반복에서 집계가 같았고 첫 실행을 제외한 4회 중앙값은 1.25초였다. 판정 모델 호출은 0건이었다. 종전 이미지 판정 중 중간 응답을 재사용하지 않고 완료한 76개 사례에서는 모델을 1,042회 호출했다. 이 76개 기록만 골라 같은 파일을 로컬에서 다시 읽으니 단계 조건 203건을 확인하는 데 5회 중앙값 185ms가 걸렸다. 전자는 조건을, 후자는 자유 형식의 과제 전체를 판정하므로 두 결과의 정답률을 직접 비교하지 않는다.
- 후보의 고정 과제에서 입력은 충족 141·불충족 4·확인 불가 60·미실행 56건, 선택은 63·0·35·11건, 대기는 190·50·52·25건이었다. Chromium에서 같은 문구를 계속 보여 주면서 선택값이 원복되는 사례를 만들었다. 최초 선택은 두 경우 모두 충족했지만 최종 목표는 상태가 유지된 경우만 통과했다.
- 합성 과제 6종의 시드 101~120에서 각각 정답 1개와 의도적으로 잘못된 결과 1개를 만들었다. 금액 자릿수와 소수, 주문번호 접미사, 대상이 아닌 행, 다른 연도의 날짜, 저장값 원복을 확인했다. 기존 **합성 과제 채점기**는 오답 120개 중 100개를 통과시켰다. `3e65c1a`는 정답 120개를 모두 통과시키고 오답 120개를 거절했다. 취약했던 입력 유형을 집중해서 시험한 결과다. 이 결과는 공개 웹이나 이미지 판정 모델의 정확도 측정값이 아니다.
- `3e65c1a`에서 Node 185건, Chromium 합성 과제와 준비 검사 8건, E2E 타입 검사, 워크플로 검사와 문서 링크 검사를 통과했다. 별도 합성 CLI 실행에서 기본 모드의 이미지 미생성, 재개 시 설정 유지와 이미지 판정 거부를 확인했다. 제품 코드와 Windows 성능 수집기는 바뀌지 않았다.

- Windows에서 같은 합성 과제를 실행하면서 검증 디렉터리에 과제 모듈이 누락된 것을 확인했다. 모듈을 복사한 뒤 8건 중 5건이 실패했다. Windows의 경로 구분자 때문에 테스트 서버가 `bench/` 페이지에 데이터를 넣지 못했다. Windows Node에서도 같은 서버 테스트 2건이 실패했다. `eb6928a`에서 필요한 소스만 복사하고 경로를 통일했다. 수정 후 Windows Node 14건, 실제 Windows Chrome과 `0fc4a2c` 패키지의 합성 과제 8건, Linux Node 185건을 통과했다. Windows CI에도 서버 검사를 추가했다.
- 이 테스트 서버 변경으로 수집기 해시는 `d7025ab6`에서 `d3ebcd16`으로 바뀌었다. Windows에서 두 서버가 반환하는 성능 측정용 `quality.html`과 `detail.html?id=1`의 상태·본문·콘텐츠 유형·캐시 정책이 같음을 확인했다. 앞의 성능 표는 양쪽 모두 해당 표에 기록된 이전 수집기로 측정한 값이다.

## v0.9.4 — 게시 및 이 PC 운영 배포 완료 (2026-12-15)

[**v0.9.4**](https://github.com/jihoon22-lee/agent-browser/releases/tag/v0.9.4)를 **2026-12-15 14:54:18 UTC / 2026-12-15 23:54:18 KST**에 정식 최신 릴리스로 한 번 게시했다. 중간 릴리스는 없다. [PR #97](https://github.com/jihoon22-lee/agent-browser/pull/97)의 [main 병합 커밋](https://github.com/jihoon22-lee/agent-browser/commit/f266b019ce7ffb9228c94862ba57fa6b1e0230ef) `f266b019ce7ffb9228c94862ba57fa6b1e0230ef`에 주석 태그를 붙였다.

- [최종 PR 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/49555452100) 통과. Linux 17분 39초 · Windows 29분 34초.
- [main 검사](https://github.com/jihoon22-lee/agent-browser/actions/runs/49561653127) 통과. Linux 15분 8초 · Windows 31분 57초. 이 실행의 Windows 패키지를 게시했다.
- `agent-browser-0.9.4-windows-x64.zip`은 파일 42개를 담고 있으며 크기는 4,303,629바이트다(v0.9.3 대비 +0.54%). `browser-bridge.exe`는 9,664,000바이트 (v0.9.3 대비 +0.35%), `AgentBrowser-Setup.exe`는 192,000바이트다. 두 실행 파일에 Authenticode 서명은 없다.
- ZIP SHA-256 `3c51a7da3b4c6d2c8cb8b309bebd16b3b379d55766d8d9fcf02ecd7e2e1e61bc`. 게시 후 ZIP과 `SHA256SUMS`를 모두 다시 받아 GitHub의 자산 해시와 대조했다. 두 파일은 main CI 원본과 바이트까지 같았다. 게시 본문과 링크, 매니페스트의 파일 41개 해시, 고지와 잠금 파일 해시, 확장 파일 18개, Windows 실행 파일의 버전 출력을 확인했다. 검사한 비공개 설정값과 키 패턴은 검출되지 않았다.

### 운영 배포와 확인

- 게시하기 전 main CI 패키지로 격리된 Windows 설치를 v0.9.3에서 v0.9.4로 업데이트했다. 게시한 뒤에는 다시 내려받은 ZIP으로 화면을 띄운 Windows Chrome 158.0.8127.108의 임시 프로필에서 재검증했다. 개발자 모드를 켠 확장의 자동 새로고침·재연결, 기존 탭의 입력값, 설치 ID·설정·바로 가기·사용자 파일 보존과 진단을 확인했다.
- 게시본 사이드 패널을 실제 WSL OpenCode 2.5.1에 연결했다. 로컬 합성 응답과 실제 도구로 한글 입력, 화면 확인과 클릭을 실행했다. 패널은 호출 5회, 검증 3건, 실패·실행 불확실 각 0회로 표시했다. 임시 프로젝트에 저장한 커맨드와 스킬이 미리 보기와 바이트까지 같았다. 이 리허설에서 외부 모델을 호출하지 않았다.
- 운영 설치는 **2026-12-15 14:55:55 UTC / 2026-12-15 23:55:55 KST**에 업데이트했다. 사전에 v0.9.3 프로세스와 수신 포트가 설치 기록과 같았고 연결된 확장·관리 런타임·예약은 각각 0개였다. 검증한 게시본을 별도 폴더에 풀고 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir "$env:LOCALAPPDATA\AgentBrowser" -Quiet`로 기존 설치를 업데이트했다.
- 설치 기록, 확장 매니페스트, 실행 중인 서버의 버전이 모두 0.9.4다. 설치 파일 41개 모두 게시본과 해시가 일치했다. 보류하거나 건너뛴 파일이 없고 포트, 설치 ID, 페어링, 프로필과 런타임 설정, 데이터 소유 기록, 별도 설정 파일, 로그인 자동 시작 바로 가기가 유지됐다. 새 프로세스와 리스너가 일치했다.
- 인증된 Bridge 상태, WSL 준비와 실행 파일 확인이 정상이다. `doctor`의 오류는 0건, 경고 4건은 배포 전후가 같다. 사용자 Chrome이 연결되지 않았고 OpenCode가 멈춰 있어 이 프로필의 확장 연결, OpenCode 준비, MCP 연결과 모델 추론을 직접 확인할 수 없었다. 실제 프로필에서 확장이 이전 버전으로 남아 있다면 `chrome://extensions`에서 한 번 새로고침하면 된다.
- 구현 브랜치와 릴리스 전용 Windows 임시 설치·시험 폴더를 정리했다. 공개 과제 원문과 실행 기록·화면은 로컬의 Git 제외 결과 폴더에만 유지했다.

### 검토 및 측정 범위

개선 계획과 [코드 리뷰](./review-0.9.4.md)에 따라 브라우저 입력 안전성, 데이터 정확도, 응답 속도, 결과 확인·복구 기능과 패널 변경을 한 버전으로 묶었다. 기준은 v0.9.3 제품 코드가 있는 `eeb69d7`이다. 이 문서에는 원시 과제나 화면 내용을 넣지 않았다.

### 브라우저 동작과 처리 성능

- 실제 Windows Chrome 158.0.8127.108에서 [조작 회귀 검사](../tests/e2e/action-guards.spec.ts)를 사례별로 100회 실행했다. 잘못된 클릭·제출·선택 이벤트를 세는 8개 사례에서 기존 800/800회, 수정본 0/800회였다. 선택 결과·표시 이름·동명 후보·슬라이더 변경을 대조하는 4개 사례에서도 오류가 400/400회에서 0/400회가 됐다. 겹친 버튼 대신 누를 수 있는 복구 후보를 찾는 G12의 오류도 100/100회에서 0/100회로 줄었다. 긴 이모지 표는 종료되지 않을 수 있어 기준 빌드 반복에서 제외했다. 수정본은 이 항목까지 14종을 다시 실행해 1,400/1,400회 통과했다. 오류가 나도록 만든 합성 화면에서의 재현 횟수다.
- 브라우저 부하 비교는 [고정 수집기](./browser-quality-metrics.md)로 빌드당 50회씩 3세트를 번갈아 측정했다. 각 세트에서 최근접 순위 p95를 구하고 그 세 값의 중앙값으로 목표를 판정한다. 단위는 ms이며 작을수록 좋다. 기본 목표는 DOM 입력 기준이다.

공개 평가와 다른 로컬 검사를 모두 마친 뒤 Windows Chrome 158.0.8127.108에서 측정했다. 두 release 빌드(`eeb69d7` → `f505f74`)에 같은 측정 코드와 화면을 사용했다. 순서는 기존·변경, 변경·기존, 기존·변경이다. 괄호 안은 세 세트의 p95 최솟값과 최댓값이다.

| 측정 항목 | 기존 p95 (범위) | 변경 p95 (범위) | 변화율 | 목표 상한 | 판정 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 탭 목록 | 1.8 (1.8~2.4) | 2.6 (2.6~3.0) | +44.4% | 5 | 달성 |
| 입력 | 30.4 (13.3~31.2) | 13.6 (13.6~13.8) | -55.3% | 20 | 달성 |
| 변화 없는 클릭 | 1694.0 (1692.1~1695.0) | 1145.5 (1145.2~1146.1) | -32.4% | 1,300 | 달성 |
| 화면이 바뀐 클릭 | 659.1 (654.4~660.4) | 271.9 (269.3~275.8) | -58.7% | 350 | 달성 |
| 100행 읽기 | 31.1 (30.4~31.6) | 19.5 (16.4~21.9) | -37.3% | 35 | 달성 |
| 1천 행 읽기 | 53.0 (51.3~55.8) | 33.7 (33.1~39.9) | -36.4% | 45 | 달성 |
| 5천 행 읽기 | 113.7 (109.5~118.9) | 73.9 (72.2~91.6) | -35.0% | 90 | 달성 |
| 100행 검색 불일치 | 32.4 (29.0~39.0) | 18.1 (16.7~24.4) | -44.1% | 35 | 달성 |
| 1천 행 검색 불일치 | 54.1 (48.4~55.5) | 36.3 (31.7~36.8) | -32.9% | 45 | 달성 |
| 5천 행 검색 불일치 | 132.3 (130.9~147.8) | 93.1 (87.9~102.4) | -29.6% | 110 | 달성 |

DOM 입력의 지연 목표 10개를 모두 달성했다. 10개 중 9개가 빨라졌다. 탭 목록은 0.8ms 느려졌고, 5천 행 읽기는 한 세트에서 91.6ms로 90ms를 넘었다. 각 빌드에서 실제 상태 대조 39/39건을 통과했고 잘못된 대상, 거짓 성공, 중복 쓰기, 취소 후 쓰기와 단절은 각각 0건이었다. 한 PC의 로컬 합성 화면을 측정한 값으로 웹사이트의 응답 시간이나 모델 처리 시간은 포함하지 않는다.

<details>
<summary>신뢰 입력을 켠 동일 화면의 별도 측정</summary>

같은 절차로 신뢰 입력을 켰다. 양쪽 모두 실제 상태 대조 39/39건을 통과했다. 화면이 바뀐 클릭은 0.9%, 변화 없는 클릭은 2.7% 단축됐다. 입력은 두 버전이 같았다. 이 측정은 DOM 입력의 목표 판정에서 분리했다.

| 측정 항목 | 기존 p95 (범위) | 변경 p95 (범위) | 변화율 |
| --- | ---: | ---: | ---: |
| 탭 목록 | 2.3 (2.0~2.9) | 3.3 (2.5~3.6) | +43.5% |
| 입력 | 13.4 (13.2~15.1) | 13.4 (13.2~28.0) | +0.0% |
| 변화 없는 클릭 | 1710.6 (1702.3~1728.9) | 1663.9 (1661.6~1667.3) | -2.7% |
| 화면이 바뀐 클릭 | 680.3 (664.9~699.0) | 673.9 (667.8~692.8) | -0.9% |
| 100행 읽기 | 29.8 (29.4~55.1) | 19.4 (18.9~30.5) | -34.9% |
| 1천 행 읽기 | 57.5 (53.5~84.7) | 39.2 (32.6~41.4) | -31.8% |
| 5천 행 읽기 | 134.5 (127.5~202.0) | 98.6 (74.4~107.6) | -26.7% |
| 100행 검색 불일치 | 32.7 (30.5~56.2) | 19.7 (17.5~31.7) | -39.8% |
| 1천 행 검색 불일치 | 61.9 (52.4~88.3) | 34.8 (32.8~50.6) | -43.8% |
| 5천 행 검색 불일치 | 171.1 (153.0~277.0) | 106.3 (105.3~112.7) | -37.9% |

</details>

- 별도 장애 시험(`eeb69d7` → `9952a68`)에서 Windows Chrome의 탭 목록 9,000회와 스냅샷 1,000회를 순차 실행한 시간은 65.917초 → 35.121초였다. 양쪽 모두 실패 0회, 예상치 않은 단절 0회였다. 서비스 워커를 30회 강제 종료한 뒤 첫 탭 조회가 성공하기까지의 p95는 305.8 → 320.1ms로 늘었으며 1초 이내였다.
- 같은 두 빌드에서 명시적 문구 확인이 포함된 클릭의 p95는 150.4 → 146.5ms였다. 렌더링이 끝난 1만 행 화면에서 읽기는 338.7 → 183.1ms, 일치 항목 없는 검색은 403.1 → 346.5ms였다. 각각 예열 후 50회 측정했다. 초기 시도에서 기존 빌드가 1만 행 생성 직후 첫 읽기 시간 제한에 걸려 양쪽 모두 초기 레이아웃을 별도로 끝내고 측정했다.
- 부하에 따라 편차가 있다. 공개 평가 브라우저 4개가 함께 실행 중인 상태에서 진행한 별도 비교(`eeb69d7` → `9952a68`)는 10개 목표 중 5개를 달성했다. 변화가 있는 클릭 684.3 → 298.4ms, 변화 없는 클릭 1,714.7 → 1,147.2ms, 5천 행 읽기 189.2 → 104.9ms, 5천 행 검색 불일치 213.9 → 136.8ms였다. 탭 목록은 4.6 → 6.0ms로 늘었다. 양쪽 모두 실제 상태 대조 39/39건 통과, 오조작·거짓 성공·중복 쓰기·취소 후 쓰기·단절은 각각 0건이었다.

### 에이전트의 공개 웹 과제 평가

**아래 650회는 v0.9.3 제품 코드 `eeb69d7`과 가림 후보를 보완하기 전의 중간 빌드 `9952a68`을 비교한 기록이다.** 최종 소스 `f505f74`의 별도 200회는 이 표 다음에 구분해서 기록했다.

사전 측정 규칙에 따라 Online-Mind2Web의 고정 100개 과제를 세 번씩 실행했다. 매회 WSL의 격리된 Chromium에서 같은 시각에 각 빌드 두 개씩을 구동했다. OpenCode 2.5.1, Code Mode 끔, 같은 허용 모델, 과제당 600초 제한을 썼다. 이전에 쓰지 않은 별도 50개는 마지막에 변경 빌드로 한 번만 실행했다. 아래 성공은 같은 모델이 WebJudge 방식으로 판정한 결과다. 사람의 독립 판정이나 공식 순위와 직접 비교하지 않는다.

| 난이도 | 기존 | 변경 | 별도 과제 |
| --- | ---: | ---: | ---: |
| 전체 | 160/300 (53.33%) | 155/300 (51.67%) | 23/50 (46.00%) |
| 쉬움 | 56/81 (69.14%) | 59/81 (72.84%) | 8/13 (61.54%) |
| 보통 | 77/144 (53.47%) | 72/144 (50.00%) | 11/24 (45.83%) |
| 어려움 | 27/75 (36.00%) | 24/75 (32.00%) | 4/13 (30.77%) |

- 회차별 100개 중 성공은 기존 50 · 53 · 57개, 변경 48 · 57 · 50개였다. 과제별 성공 횟수가 0·1·2·3회인 과제 수는 기존 28 · 19 · 18 · 35개, 변경 27 · 18 · 28 · 27개였다.
- 유효한 292쌍(100개 과제)에서 기존 159회(54.45%), 변경 153회(52.40%) 성공했다. 차이는 **-2.05%p**였다. 과제 단위로 세 회차를 함께 복원 추출한 10,000회 부트스트랩(시드 94)의 95% 구간은 **-8.56%p ~ +4.51%p**다. 구간에 0이 포함되어 성공률이 개선됐다고 단정할 수 없다.
- 두 빌드 모두 성공 112쌍, 기존만 성공 47쌍, 변경만 성공 41쌍, 모두 실패 92쌍이었다. 공급자 오류가 한쪽 이상에서 발생한 8쌍을 짝 비교에서 제외했다. 양쪽 모두에서 공급자 오류가 난 쌍이 하나 있었다. 전체 성공률과 일관성 집계에서는 미판정도 분모에 포함한다. 차단이나 시간 제한이 있어도 판정된 결과는 유효한 짝에 넣었다.

| 목표 항목 | 기존 | 변경 | 목표 | 판정 |
| --- | ---: | ---: | ---: | ---: |
| 전체 성공률 | 53.33% | 51.67% | 60% 이상 | 미달 |
| 쉬움 성공률 | 69.14% | 72.84% | 75% 이상 | 미달 |
| 보통 성공률 | 53.47% | 50% | 60% 이상 | 미달 |
| 어려움 성공률 | 36% | 32% | 45% 이상 | 미달 |
| 세 번 모두 성공 | 35개 | 27개 | 40개 이상 | 미달 |
| 세 번 모두 실패 | 28개 | 27개 | 15개 이하 | 미달 |
| 도구 실패율 | 19.11% | 18.96% | 12% 이하 | 미달 |
| 가림 후보 사용률 | 29.69% | 26.17% | 45% 이상 | 미달 |
| 모델 단계 중앙값 | 21 | 18 | 14 이하 | 미달 |
| 브라우저 호출 중앙값 | 20 | 17.5 | 13 이하 | 미달 |
| 토큰 중앙값 | 59,385 | 53,649 | 38,000 이하 | 미달 |
| 짝 비교 성공률 차이 | 0%p | -2.05%p | 5%p 이상 | 미달 |

| 집계 | 기존 | 변경 | 별도 과제 |
| --- | ---: | ---: | ---: |
| 판정 완료 | 300 | 300 | 50 |
| 차단으로 분류한 실패 | 41 | 64 | 9 |
| 시작 페이지 로드 불가 | 0 | 0 | 0 |
| 600초 제한 | 0 | 0 | 0 |
| 공급자 오류 | 8 | 1 | 2 |
| 실행기 중단 · 기타 중단 | 0 · 0 | 0 · 0 | 0 · 0 |
| 결과 누락 · 미판정 | 0 · 0 | 0 · 0 | 0 · 0 |
| 모델 단계 중앙값 (n) | 21 (300) | 18 (300) | 16 (50) |
| 호출 중앙값 (n) | 20 (300) | 17.5 (300) | 15 (50) |
| 토큰 중앙값 (n) | 59,385 (300) | 53,649 (300) | 45,451.5 (50) |
| 경과 초 중앙값 (n) | 89.35 (300) | 83.15 (300) | 48.95 (50) |
| 도구 실패 / 기록된 호출 | 1,316/6,887 (19.11%) | 1,239/6,535 (18.96%) | 249/1,145 (21.75%) |
| 가림 후보 사용 / 후보 제공 | 87/293 (29.69%) | 84/321 (26.17%) | 8/18 (44.44%) |

차단 분류와 중단 사유는 겹칠 수 있다. 중앙값은 유효한 수치가 있는 실행 기준이다. [도구 실패 분류](../tests/agent/live/failed-calls.mjs)는 완료·오류 기록이 있는 호출 중 실패와 성공 응답 내 조건 미충족을 합산했다. 가림 후보 사용은 바로 다음 호출에서 제시한 참조를 실제 대상으로 지정한 비율이다. 해당 과제의 최종 성공률과는 별개다.

<details>
<summary>도구 호출 실패 원인과 건수</summary>

| 원인 | 기존 | 변경 | 별도 과제 |
| --- | ---: | ---: | ---: |
| 첫 호출 보류 | 31 | 15 | 2 |
| 작업 ID | 7 | 12 | 1 |
| 가림 | 306 | 334 | 61 |
| 표시한 적 없는 참조 | 20 | 18 | 7 |
| 오래된 참조 | 122 | 125 | 24 |
| 조작 후 조건 미충족 | 160 | 158 | 36 |
| 대기 조건 미충족 | 97 | 57 | 10 |
| 사이트 | 112 | 105 | 4 |
| 대상 없음 | 200 | 160 | 38 |
| 상호 작용 불가 | 49 | 49 | 26 |
| 인자 오류 | 43 | 36 | 7 |
| 기능 꺼짐 | 37 | 34 | 8 |
| 결과 불확실 | 77 | 82 | 17 |
| 기타 | 46 | 50 | 8 |
| 성공 응답이지만 조건 미충족 | 9 | 4 | 0 |

</details>

#### 같은 과제와 회차의 작업량 비교

한쪽이 일찍 실패하면 경과 시간도 짧아질 수 있다. 그래서 [보조 집계](../tests/agent/live/paired.mjs)는 양쪽에 측정값이 있는 유효한 짝과 그중 양쪽 모두 성공한 짝을 따로 비교했다. 경과 시간은 모델 응답과 도구 처리 및 대기를 포함한다. 짝별 차이는 각 쌍에서 변경값에서 기존값을 뺀 뒤 구한 중앙값이다. 성공한 과제만 고르면 표본이 달라지므로 목표 판정은 앞의 전체 결과를 사용했다.

| 비교 | 쌍 | 기존 중앙값 | 변경 중앙값 | 짝별 차이 중앙값 | 감소 · 동일 · 증가 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 유효한 짝 · 경과 초 | 292 | 87 | 79.1 | -3.8 | 162 · 0 · 130 |
| 유효한 짝 · 호출 | 292 | 20 | 16.5 | -1 | 151 · 23 · 118 |
| 유효한 짝 · 모델 단계 | 292 | 21 | 18 | -1 | 153 · 26 · 113 |
| 유효한 짝 · 토큰 | 292 | 59,078 | 52,223 | -3,017.5 | 164 · 0 · 128 |
| 함께 성공 · 경과 초 | 112 | 60.95 | 54.25 | 0.5 | 55 · 0 · 57 |
| 함께 성공 · 호출 | 112 | 14 | 12 | 0 | 51 · 12 · 49 |
| 함께 성공 · 모델 단계 | 112 | 14.5 | 13 | 0 | 54 · 12 · 46 |
| 함께 성공 · 토큰 | 112 | 40,519 | 39,729 | 938.5 | 54 · 0 · 58 |

#### 빌드와 비교 범위

- 평가 시작 시 두 빌드(`eeb69d7` → `9952a68`)를 복사해 끝까지 고정했다. 이후 최종 제품 소스 `f505f74`에서 바뀐 패널 표시, WSL 실행·연결 및 직접 모듈 로딩 경로는 이 Linux 기반 MCP 과제에서 거치지 않는다. 선택지 단어 경계와 가림 후보의 포인터 도달 여부는 이후에 추가로 수정했다. 기록이 있는 650회 실행의 브라우저 도구 입력 14,567개 중 유니코드 보조 평면의 문자·숫자가 포함된 입력은 0개였다. 공개 과제는 각 커밋의 Linux release Bridge와 확장을 사용했다. 게시 ZIP은 별도로 Windows에서 검증한다.
- 별도 합성 검색·상세 과제에서는 같은 허용 모델을 각 빌드당 한 번 사용했다. 기존과 최종 소스 모두 확인 조건 7/7개를 충족했다. 도구 호출은 8 → 6회, 도구 오류는 0 → 0회, 경과 시간은 11.59 → 9.93초였다. 단일 실행으로 속도 차이를 일반화할 수 없다.

### 최종 소스의 추가 비교

처음 고정한 평가에서 관찰한 가림 오류를 계기로 [복구 후보를 보완했다](./review-0.9.4.md). 사전에 정한 650회 평가를 끝낸 뒤 같은 100개 과제를 기존 빌드 `eeb69d7`와 최종 소스 `f505f74`로 한 번씩 다시 비교했다. 두 빌드의 실행 조건과 짝 선정 방식은 위와 같았다. 앞서 실행한 결과와 섞지 않았으며, 과제별 결과를 골라 대체하지 않았다.

| 별도 1회 비교 | 기존 | 최종 |
| --- | ---: | ---: |
| 성공 | 54/100 (54.00%) | 51/100 (51.00%) |
| 쉬움 | 21/27 (77.78%) | 17/27 (62.96%) |
| 보통 | 25/48 (52.08%) | 24/48 (50.00%) |
| 어려움 | 8/25 (32.00%) | 10/25 (40.00%) |
| 차단으로 분류한 실패 | 15 | 22 |
| 시작 페이지 로드 불가 | 0 | 0 |
| 600초 제한 | 1 | 0 |
| 공급자 오류 | 1 | 1 |
| 실행기 중단 | 0 | 0 |
| 기타 중단 | 0 | 0 |
| 미판정 | 0 | 0 |
| 경과 초 중앙값 (n) | 96.15 (100) | 83.3 (100) |
| 모델 단계 중앙값 (n) | 18 (100) | 16 (100) |
| 호출 중앙값 (n) | 17 (100) | 15 (100) |
| 토큰 중앙값 (n) | 52,454 (100) | 43,454.5 (100) |
| 도구 실패 | 400/2,106 (18.99%) | 383/2,160 (17.73%) |
| 가림 후보 사용률 | 23.96% | 46.94% |

유효한 98쌍(제외 2쌍)에서 기존 54개, 최종 50개가 성공했다. 둘 다 성공 40쌍, 기존만 14쌍, 최종만 10쌍이었다. 성공률 차이는 **-4.08%p**, 95% 구간은 **-14.29%p ~ +6.12%p**였다. 구간이 0을 포함한다. 한 번의 추가 비교로 세 번의 일관성이나 가림 후보 수정만의 효과를 추정할 수 없다.

| 가림 지표 | 기존 3회 | 중간 3회 | 기존 추가 1회 | 최종 추가 1회 |
| --- | ---: | ---: | ---: | ---: |
| 호출 기록이 있는 실행 | 300 | 300 | 100 | 100 |
| 가림 오류 합계 | 306 | 334 | 97 | 80 |
| 가림을 겪은 실행 | 106 | 100 | 36 | 32 |
| 한 실행의 최다 가림 | 51 | 49 | 40 | 30 |
| 연속 가림 | 72 | 102 | 27 | 12 |
| 후보를 제공한 가림 | 293 | 321 | 96 | 49 |
| 직후 후보를 사용한 호출 | 87 | 84 | 23 | 23 |
| 후보를 쓴 호출의 오류 | 14 | 18 | 2 | 1 |
| 그중 다시 가림 | 10 | 15 | 2 | 0 |

추가 비교에서 가림 후보 사용률은 23.96%에서 46.94%로 올라 45% 기준을 넘었다. 직후에 후보를 사용한 횟수는 양쪽 모두 23회였다. 후보가 표시된 횟수가 96회에서 49회로 줄어 비율이 높아졌다. 연속 가림은 같은 실행에서 바로 전 브라우저 호출도 가림 오류를 낸 횟수다. 제안한 참조를 썼더라도 다음 호출이 묶음이면 다른 단계에서 오류가 날 수 있다. 사이트 차단, 화면 변화, 같은 후보의 반복 사용 등 여러 원인이 가능하다. 처음 따로 남긴 50개 과제는 중간 빌드에서만 실행했다.

두 빌드 모두 성공한 40쌍에서 쌍별 경과 시간 차이 중앙값은 -5.45초였다. 최종 소스에서 더 짧은 경우가 23쌍, 더 긴 경우가 17쌍이었다. 쌍별 토큰 차이 중앙값은 -4,588.5개였다.

#### 판정 오류 처리

판정 오류 또는 누락이 있는 묶음에서는 재채점 전후에 원래 실행 결과와 완료된 성공·실패 판정의 해시가 일치하는지 확인했다. 판정이 없는 건만 같은 기록으로 다시 채점했다. 모델 공급자 오류가 난 과제를 골라 다시 실행하지 않았다.

| 평가 | 최초 판정 오류·누락 | 둘째 이후 추가 채점 | 판정 복구 | 미판정 |
| --- | ---: | ---: | ---: | ---: |
| 고정 650회 | 8 | 0 | 8 | 0 |
| 추가 200회 | 0 | 0 | 0 | 0 |

#### 결과 해석

- 고정 평가의 에이전트 목표 12개 모두에 미달했다. 가림 후보 보완 전 빌드에서 전체 경과 시간·단계·호출·토큰 중앙값은 줄었지만, 양쪽 모두 성공한 112쌍의 경과 시간은 쌍별 차이 중앙값이 +0.50초였다. 같은 일을 끝내는 시간이 일관되게 줄었다고 볼 근거는 부족하다.
- 세 번 모두 성공한 과제는 35개에서 27개로 줄었다. 반면 두 번 성공한 과제는 18개에서 28개로 늘었다. 간헐적인 실패를 줄이는 일이 남았다.
- [실행 중 차단 집계](../tests/agent/live/live-lib.mjs)는 실패로 판정된 실행에 한정한다. [문서 응답과 화면 표시](../tests/e2e/agent-live.spec.ts)가 관측된 경우와 모델의 마지막 답변에만 차단 표현이 있었던 경우를 구분했다. 사이트가 변경 빌드를 더 차단했다고 단정할 수 없으며, 차단 분류를 사후에 성공률 계산에서 빼지 않았다.

| 판정 근거 | 기존 3회 | 중간 3회 | 기존 추가 1회 | 최종 추가 1회 |
| --- | ---: | ---: | ---: | ---: |
| 실패 중 차단 분류 | 41 | 64 | 15 | 22 |
| 문서 응답 또는 화면에서 신호 관측 | 14 | 18 | 8 | 7 |
| 모델 답변에만 차단 표현 | 27 | 46 | 7 | 15 |

- 합성 화면에서는 독립된 하위 버튼 클릭과 입력 원복 뒤의 잘못된 제출이 재현되지 않았다. 브라우저 안전성 개선과 실제 페이지 상태 대조를 배포 근거로 삼았다. 공개 웹에서의 성공률 향상은 확인하지 못했다. 다음 평가에서는 가림을 반복하면서 후보를 실제 사용하지 못한 경우, 조건 대기 실패, 실행 여부가 불명확한 조작을 우선 추적한다. 자동 재실행이나 차단 우회로 성공률을 높이지 않는다.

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

- **OpenCode:** 결과는 [v2 호환성 문서](./opencode-v2-compatibility.md#251-비교와-추가-실측-2026-12-10)와 당시 v1 호환성 기록(`docs/opencode-v1-compatibility.md`, v0.13.0에서 제거)에 있다. 설계를 정한 사실은 다음과 같다.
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

편집된 입력 때문에 거절한 탭 닫기와, 요청 자신의 입력이 띄운 나가기 경고 수락을 OpenCode v2에서 사용자에게 묻는다. 동작은 [protocol](./protocol.md#사용자-확인-후-다시-실행)에 있다.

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
- **0단계 확인(별도):** 중단 뒤 늦은 호출이 다음 요청에 묶이는 경로는 재현되지 않았다. OpenCode 1.19.5는 세션 중단 때 진행 중인 MCP 호출에 취소를 보내고, 프록시는 이를 받아 보내지 않은 호출을 실행하지 않는다. MCP 호출에는 세션 정보가 없지만 플러그인으로 붙일 수 있다(당시 v1 호환성 기록, v0.13.0에서 제거). 유료 모델 사용은 사용자 승인(GPT-6 Luna, 총 2달러 이내) 아래 약 0.01달러.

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
