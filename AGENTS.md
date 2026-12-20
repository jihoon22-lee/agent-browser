# AGENTS.md

AgentBrowser(가칭)는 기존 OpenCode v1·v2, Pi, OMP의 에이전트로 사용자의 Windows Chrome을 읽고 조작하고,
그 작업을 Chrome 안에서 지시·확인·관리하는 도구다. 산출물은 Chrome Extension과
Windows용 Browser Bridge(`browser-bridge.exe`) 두 가지다.
원격은 `https://github.com/jihoon22-lee/agent-browser`(public)다.

## 먼저 읽을 문서

- 요구사항 원장: [docs/handoff.md](./docs/handoff.md). 이미 정한 내용을 다시 일반론으로 되돌리거나 사용자에게 재질문하지 않는다.
- 현재 상태·검증 기록: [docs/status.md](./docs/status.md). 실제 실행한 것과 미검증을 구분해 갱신한다.
- 실행 계획: `docs/plans/`의 미완료 계획. 완료된 계획을 새 작업의 원장으로 쓰지 않는다.
- OpenCode API 근거: [docs/opencode-v1-compatibility.md](./docs/opencode-v1-compatibility.md)·[v1 OpenAPI 명세](./docs/reference/opencode-1.18.29-openapi.json) 및 [docs/opencode-v2-compatibility.md](./docs/opencode-v2-compatibility.md)·v2 OpenAPI 명세([2.4.5](./docs/reference/opencode-2.4.5-openapi.json), [2.5.1](./docs/reference/opencode-2.5.1-openapi.json)). 공개 문서보다 설치본 실측 명세가 우선이다.

## 범위 규칙

- 최우선은 실제 브라우저 제어(M1)다. 채팅 UI로 이를 대체하거나 미루지 않는다.
- 제외 범위(handoff §2): 자체 에이전트 하네스, 별도 ACP Gateway/Native Messaging/Windows 서비스/Named Pipe,
  Linux·macOS Bridge, SSO·RBAC·DLP, 자동 업데이트, 원격 telemetry.
- v0.10.0부터 Pi RPC와 OMP 전용 ACP를 기존 Bridge에서 직접 지원한다(2026-12-21 사용자 결정). OpenCode v1은 유지보수한다. Pi·OMP의 기존 모델·인증은 하네스에서 사용하고 전역 설정과 외부 대화는 수정하지 않는다.
- OpenCode는 설치본 버전에 따라 v1(non-`/api`) 또는 v2(`/api/*`) 어댑터를 자동 선택한다(사용자 결정, 2026-12-06). v1.18~1.19 서버에는 v1 경로만, v2.4+ 서버에는 v2 경로만 사용한다.
- 사용자의 전역 OpenCode 설정(`~/.config/opencode/opencode.json`)을 개발·테스트 때문에 수정하지 않는다.
  테스트는 프로젝트 단위 설정 또는 `OPENCODE_CONFIG`로 격리한다.
- 테스트 LLM은 OpenCode Zen 무료 모델과, 사용자가 명시적으로 허용한 기존 구성 모델(2026-12-10)만 쓴다. 허용 모델은 실행 시 격리 설정으로만 불러오고, 그 공급자 이름·주소·키를 저장소·로그·배포물에 남기지 않는다. 모델에는 합성 fixture만 보낸다. 모델 ID를 제품 코드에 하드코딩하지 않는다.
  - 예외(사용자 결정, 2026-12-11): 공개 벤치마크(Online-Mind2Web) 측정 실행에 한해, 격리된 Chromium으로 연 공개 웹사이트의 페이지 내용을 허용 모델에 보낼 수 있다. 로그인·계정 생성·결제·실제 기록이 남는 제출은 하지 않는다. 벤치마크 과제 원문·페이지 내용·실행 기록·화면 캡처는 저장소에 커밋하지 않고 ignored 결과 폴더에만 둔다.

## 구현과 검증

### 설치 호환성 — 사용자 확정 요구사항

- GUI와 PowerShell 모두 사용자가 지정한 Windows 로컬 설치 경로를 지원한다. 조직이 관리하는 폴더도 정상 지원 대상이다.
- 설치 폴더·상위 폴더·드라이브 루트의 소유자 SID 허용 목록, 자체 ACL/다른 계정 쓰기 권한 검사를 설치·업데이트·시작·진단·제거의 차단 조건으로 추가하지 않는다. 접근 가능 여부는 Windows의 실제 파일 작업 결과에 따른다. 보안 리뷰나 테스트 통과를 이유로 이 제한을 다시 도입하지 않는다.
- 기존 설치 폴더나 상위 폴더의 소유자·ACL을 제품이 바꾸지 않는다. 새 설치 폴더도 해당 위치의 Windows 정책을 상속한다. 별도 우회 옵션·관리자 실행·기본 경로 강요로 호환성 요구를 대신하지 않는다.
- 페어링 인증, 제품 데이터 보호, 잘못된 경로로의 덮어쓰기·삭제 방지, 사용자 수정 파일·설정 보존은 유지한다. 조직의 폴더 소유권 정책을 제품이 대체하는 기능은 범위 밖이다.
- 사용자 안내의 스크립트 실행은 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 ...` 형식을 사용한다. 설치·업데이트·페어링·제거 모두 bare `.\*.ps1`만 안내하지 않는다. 영구 실행 정책이나 조직 그룹 정책을 변경하지 않는다.
- GUI는 실제 Windows에서 설치 화면과 고급 설정의 한글 표시·잘림·배율을 눈으로 확인한다. 버튼 이벤트 테스트를 화면 검증으로 대신하지 않는다. 관리 경로의 설치·재설치·시작·제거도 회귀 검증한다.

- Extension: Manifest V3 + TypeScript + React + Vite, 패키지 매니저 pnpm 9.
- Bridge: Rust(`rust-toolchain.toml` 고정). Windows exe는 WSL에서
  `cargo xwin build --target x86_64-pc-windows-msvc`로 만들고, `/mnt/c/...`에 복사해 interop으로
  실제 Windows 프로세스로 실행해 검증한다. Linux 바이너리 테스트를 Windows 검증으로 보고하지 않는다.
- WSL의 PATH에는 Windows 경로가 없다. `wsl.exe`·`powershell.exe` 등은 `/mnt/c/Windows/System32/...` 절대 경로로 호출한다.
- cargo 빌드 산출물은 저장소의 `target/`에 둔다(`.cargo/config.toml`). 전역 target-dir을 쓰지 않는다.
- 의존성은 검증한 정확한 버전으로 고정하고 lockfile을 커밋한다. 실행 시 패키지를 내려받는 구성을 만들지 않는다.
- 과제 단위로 실패하는 테스트를 먼저 쓰고, 그 테스트와 직접 영향받는 테스트만 실행한다. 전체 검증은 마일스톤 끝에 모은다.
- 실행하지 않은 테스트·Windows 검증을 통과로 보고하지 않는다. 결과는 docs/status.md에 기록한다.
- 사용자 데이터·실제 대화·웹페이지 원문·비밀정보를 fixture나 Release에 넣지 않는다.

## Git

- 커밋은 영어 Conventional Commits, 과제 단위. 작성자 이메일은 저장소 로컬 설정의 GitHub noreply 주소를 쓴다.
- 기본 브랜치는 `main`. 마일스톤 작업은 `feat/<milestone>-<topic>` 브랜치에서 진행한다.
- 검증을 마친 작업은 push·PR·CI 확인(Windows 포함)·병합·Release 게시·정리까지 이어서 진행한다. 단계마다 사용자에게 다시 묻거나 수동 절차를 넘기지 않는다(사용자 지시, 2026-11-01).
- 저장소 설정 변경은 사용자 요청이 있을 때만 한다.
