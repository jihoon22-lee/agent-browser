# 개발 작업 지시서: Windows/WSL용 Chrome 브라우저 에이전트

## 0. 이 작업의 목적과 진행 방식

이 문서는 앞선 논의에서 합의한 개발 요구사항이다. 다시 원론적인 기술 비교나 방향 제안부터 시작하지 말고, 현재 저장소와 실행 환경을 확인한 뒤 단계적으로 실제 구현·테스트를 진행한다.

목표는 단순한 AI 채팅 확장프로그램이 아니다.

> 기존 OpenCode, Pi, OMP의 에이전트 기능을 이용해 사용자가 이미 쓰고 있는 Windows Chrome을 읽고 조작하고, 그 작업을 Chrome 안에서 지시·확인·관리하는 도구를 만든다.

가칭은 AgentBrowser다. 프로젝트명은 아직 확정되지 않았으므로 기존 저장소명이 있으면 그것을 우선하고, 이름 결정 때문에 개발을 중단하지 않는다.

최우선 목표는 채팅 UI가 아니라 실제 브라우저 제어의 완성이다. 첫 단계에서 채팅 화면만 만든 뒤 브라우저 조작을 나중으로 미루지 않는다.

작업 원칙:
- 현재 저장소의 AGENTS.md, README, 기존 코드, git 상태부터 확인한다.
- 기존 변경사항과 OpenCode 설정을 보존한다. 관련 없는 프로젝트는 수정하지 않는다.
- 이 문서에서 이미 정한 내용을 사용자에게 다시 질문하지 않는다.
- 확인할 수 있는 환경·버전·경로는 직접 확인한다. 접근할 수 없는 환경은 미검증으로 기록한다.
- 문서와 목업만 작성하고 끝내지 말고, 실행되는 최소 구현과 테스트까지 진행한다.
- 외부 공개, 저장소 생성·삭제, push, Release 게시 등은 별도 요청 없이 수행하지 않는다.
- 구현·테스트 결과와 미완료 사항을 구분하고, 실행하지 않은 테스트를 통과했다고 보고하지 않는다.

## 1. 지원 환경과 검증 기준

| 항목 | 내용 |
|---|---|
| 제품 플랫폼 | Windows x64, 기존 Google Chrome |
| OpenCode 실행 방식 | 기존 Windows 네이티브 또는 WSL2 설치, 기존 외부 v2 서버 |
| API 계약 | 공식 기준선 OpenCode v2.2+·Pi 1.8+·OMP 19.8+ 및 `protocol/compatibility.json` 단일 원천 기반 런타임 계약 프로브(2026-12-26 사용자 결정, OpenCode v1은 v0.13.0에서 지원 종료) |
| 개발용 모델 | OpenCode Zen 무료 모델, 그리고 사용자가 명시적으로 허용한 기존 구성 모델(2026-12-10) |
| 배포 환경의 모델 | 해당 하네스에 이미 구성된 provider·모델·인증을 그대로 사용 |
| 배포 | 이 저장소의 GitHub Releases에 동일 Windows Bridge·Extension 제공 |
| 검증 기록 | 실제 실행한 OS·버전·결과와 미검증을 docs/status.md에 구분 |

Windows 사용자에게 WSL 설치를 요구하지 않는다. WSL 사용자에게 Windows 네이티브 OpenCode로 갈아타도록 요구하지도 않는다. Windows와 WSL을 각각 검증하며 한쪽의 성공을 다른 쪽의 근거로 대신하지 않는다. 실제 조직의 경로·계정·구성 비율·접속 정보·정책 사례는 저장소나 배포물에 기록하지 않는다.

## 2. 범위와 과도한 범용화 방지

### 설치 호환성 확정 (2026-10-14)

GUI와 스크립트는 조직 정책으로 관리되는 사용자 지정 로컬 폴더에도 설치할 수 있어야 한다. 소유자 SID 허용 목록이나 상위 폴더·드라이브의 ACL을 별도로 심사해서 Windows가 허용한 설치를 막지 않는다. 설치·업데이트·시작·진단·제거에 동일하게 적용한다. 기존 설치 폴더·부모의 권한과 소유자를 바꾸지 않고 새 설치 폴더는 해당 위치의 정책을 상속한다. 보안 리뷰를 이유로 이 차단을 다시 추가하지 않는다.

사용자 데이터·수정 파일 보존과 페어링 인증은 유지한다. 제품이 조직의 접근통제 정책을 대신하는 것은 범위 밖이다. 스크립트 안내는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 형식을 사용하며, 영구 실행 정책은 변경하지 않는다. 실제 조직의 경로·계정은 문서·시험 fixture에 기록하지 않는다.

개발·배포할 프로그램은 두 가지다.

1. Chrome Extension: 브라우저 제어, 사이드 패널, 하네스 작업 UI.
2. Browser Bridge: MCP 중계, Chrome 연결, 하네스 실행 관리.

설치·해제·진단·패키징 스크립트와 테스트 코드는 보조 산출물이며 별도 상주 제품이 아니다.

현재 구현하지 않을 것:
- 별도 AI 추론 엔진 또는 자체 에이전트 하네스.
- ACP Gateway, Native Messaging Host, Windows 서비스, Named Pipe 계층.
- 별도 Linux Bridge, macOS 지원, RHEL 연결.
- OpenCode·Pi·OMP 이외의 하네스를 위한 선제적인 어댑터 구현.
- SSO, 조직·사용자 RBAC, 데이터 분류·DLP, 사이트별 업무 접근통제 시스템.
- 플러그인 마켓, 외부 클라우드 백엔드, 자체 자동 업데이트 플랫폼.
- 전체 터미널 에뮬레이터와 TUI 화면의 완전 복제.

하네스 지원 원칙(2026-12-21 사용자 결정, 2026-12-26 v0.13.0 갱신).
- 브라우저 도구는 표준 MCP로 노출한다.
- v0.13.0부터 OpenCode v1 지원을 종료하고, 공식 기준선 **OpenCode v2.2+**, **Pi 1.8+**, **OMP 19.8+**를 런타임 계약 프로브 기반 4상태 판정(`verified`/`compatible`/`legacy`/`incompatible`)으로 연속 지원한다. OpenCode v1 실행 파일·외부 서버는 v2.2+ 업그레이드 안내로 차단한다.
- Windows 네이티브와 WSL2에 설치된 Pi(RPC)와 OMP(ACP)를 Bridge가 직접 실행한다. ACP 허용은 OMP에 한정하며 별도 게이트웨이는 만들지 않는다. 외부 서버는 OpenCode만 지원한다.
- 신규 하네스는 기존 모델·인증 설정을 사용하고 AgentBrowser에서 생성한 대화만 관리한다. 하네스별 고유 기능은 지원할 때만 표시한다. 세션별 MCP 연결로 동일 Chrome 제어·승인·동시 작업 규칙을 적용한다.

MCP가 표준인 것이지, 우리가 만드는 browser_* 도구 이름이나 내부 WebSocket RPC까지 업계 표준이라는 뜻은 아니다.

## 3. 전체 아키텍처

```text
Windows Chrome
  └─ 자체 Chrome Extension
       ├─ Side Panel / Options
       │    └─ HTTP + SSE ──────────────> OpenCode v1 serve
       ├─ Service Worker                         Windows 또는 WSL
       │    ↕ Local WebSocket                         │
       │    Browser Bridge serve                      └─ 기존 LLM 설정
       │      Windows 상주 프로세스                     검증: Zen 무료
       │          ↕ 내부 Local RPC                     사용: 기존 모델
       │    Browser Bridge mcp
       │      Windows 프로세스, 같은 exe의 다른 모드
       │          ↕ MCP stdio
       │    OpenCode CLI 또는 OpenCode serve
       └─ Content Scripts
            └─ 기존 Chrome 탭의 DOM 읽기·조작
```

통신 목적을 구분한다.
- 채팅: Extension → OpenCode HTTP API → LLM.
- 브라우저 도구: OpenCode → MCP stdio → Bridge mcp → Bridge serve → Extension → 탭.
- 자동 실행: Extension → Bridge 제어 요청 → OpenCode 프로세스 시작·상태 확인.

브라우저 도구 결과는 역순으로 OpenCode에 돌아간다. Bridge가 직접 LLM을 호출하지 않는다.

Chrome은 MCP 서버를 자동 검색하지 않는다. 설치 때 정해진 Windows localhost 주소로 Bridge에 연결한다. OpenCode는 MCP 설정에 등록된 Bridge 명령을 실행한다.

## 4. 기술 스택과 저장소

기본 스택:
- Extension: Manifest V3 + TypeScript + React + Vite.
- Bridge: Rust, Windows 실행 파일.
- MCP: stdio transport, 검증된 SDK 사용을 우선한다.
- Bridge ↔ Extension: localhost WebSocket, 버전이 있는 JSON RPC.
- Extension ↔ OpenCode: HTTP API + SSE, OpenCode v1 전용 어댑터.

의존성은 검증한 버전으로 고정하고 lockfile을 커밋한다. 실행 시 npm/Cargo에서 패키지를 내려받는 구성을 만들지 않는다.

권장 저장소 구조:

```text
<repository>/
  extension/
    src/
      background/
      content/
      sidepanel/
      options/
      agents/opencode-v1/
      browser/
  bridge/
    src/
      server/
      mcp/
      rpc/
      runtime/opencode_v1/
      config/
      diagnostics/
  protocol/
    schema/
    fixtures/
  tests/
    fixtures/site/
    integration/
    e2e/
  scripts/
    setup.ps1
    uninstall.ps1
    build-release.ps1
  docs/
    architecture.md
    protocol.md
    opencode-v1-compatibility.md
    testing.md
    installation.md
    status.md
  .github/workflows/
```

기존 구조가 있다면 무리하게 교체하지 않고, 위 책임 분리를 기존 구조에 적용한다.

## 5. Bridge 실행 모드와 연결 발견

같은 browser-bridge.exe에 다음 모드를 구현한다. 명령명과 포트는 이 프로젝트의 설계값이다.

```text
browser-bridge.exe serve
browser-bridge.exe mcp
browser-bridge.exe doctor
```

- serve: Windows localhost에서 Extension과 MCP proxy 연결을 받는다. OpenCode 실행 관리도 이 프로세스 안에 둔다.
- mcp: OpenCode가 실행하는 MCP stdio 서버다. 브라우저 요청을 serve에 전달한다.
- doctor: 설정·버전·연결·실행 경로를 진단한다. 기계 판독 가능한 출력도 제공한다.

기본 Bridge 주소는 ws://127.0.0.1:4317로 시작하고 설정에서 변경할 수 있게 한다.

Extension용 /extension, MCP proxy용 /mcp-proxy처럼 연결 역할을 구분하되, 별도의 서버나 포트를 불필요하게 늘리지 않는다. 이 경로는 내부 프로토콜이며 HTTP MCP endpoint가 아니다.

중요한 실행 규칙:
- serve는 사용자당 하나만 실행되도록 한다.
- mcp는 OpenCode 연결별로 여러 개 실행될 수 있다.
- MCP 프로세스 하나가 대화 세션 하나라는 가정을 하지 않는다.
- mcp 실행 시 serve가 없으면 동일 exe의 serve 모드를 안전하게 시작할 수 있게 한다.
- mcp가 serve를 시작하더라도 OpenCode를 다시 시작하지 않는다. 순환 실행을 방지한다.
- mcp의 stdout에는 MCP 메시지만 출력한다. 로그·배너·진단문은 stderr 또는 별도 파일로 보낸다. [R17]
- 한글·공백 경로, UTF-8, stdio 종료, 프로세스 재시작을 테스트한다.

## 6. Windows와 WSL의 MCP 연결

Bridge serve는 항상 Windows에서 실행한다.

Windows OpenCode는 Windows 경로로 Bridge를 실행하고, WSL OpenCode는 WSL interop으로 같은 Windows exe를 실행한다. 따라서 MCP proxy가 접속하는 localhost는 Windows localhost다. Linux에서 Windows 서버에 직접 연결하는 것과 혼동하지 않는다. [R4]

설정 예시이며, 설치 스크립트가 실제 경로로 생성해야 한다.

Windows OpenCode v1:

```json
{
  "mcp": {
    "browser": {
      "type": "local",
      "command": ["C:\\Tools\\AgentBrowser\\browser-bridge.exe", "mcp"],
      "enabled": true
    }
  }
}
```

WSL OpenCode v1:

```json
{
  "mcp": {
    "browser": {
      "type": "local",
      "command": ["/mnt/c/Tools/AgentBrowser/browser-bridge.exe", "mcp"],
      "enabled": true
    }
  }
}
```

설치된 OpenCode 버전의 실제 설정 스키마로 검증한다. v1 서버에는 v1 형식만, v2 서버에는 v2 형식만 적용한다(2026-12-06 사용자 결정, §1 표). [R2]

WSL에서 실행된 Windows exe도 같은 Windows 사용자 설정을 읽도록 한다. 설정 위치를 현재 작업 디렉터리나 Linux HOME에 의존시키지 않는다.

WSL interop이 차단된 환경은 명확하게 진단한다. 이 경우를 위해 처음부터 Linux proxy와 터널 시스템까지 만들지는 않는다.

## 7. OpenCode 자동 실행과 수명 관리

사용자가 평소에 opencode serve를 직접 실행해야 하는 제품으로 만들지 않는다.

정상적인 사용자 흐름:
1. 최초 설치 시 Windows 또는 WSL 실행 프로필을 설정한다.
2. Windows 로그인 시 Bridge가 사용자 계정으로 시작된다.
3. Chrome Extension이 Bridge에 연결한다.
4. 사용자가 채팅 패널을 열면 Extension이 Bridge에 runtime.ensure 요청을 보낸다.
5. Bridge는 기존 서버를 확인하거나 OpenCode serve를 시작한다.
6. 서버 준비 확인 후 Extension이 HTTP/SSE로 연결한다.

설치·연결 안내는 필요하지만, 매번 터미널에 명령을 입력하게 하지 않는다.

프로필 설정:
- 프로필 ID·이름.
- Windows / WSL 구분.
- OpenCode 실행 파일 또는 설치 형태에 맞는 launcher.
- WSL일 경우 배포판 이름, 필요한 경우 Linux 사용자.
- 작업 디렉터리.
- 필요한 환경변수 또는 사용자가 지정한 실행 래퍼.
- 서버 포트·인증 설정.
- 직접 관리할 서버인지, 기존 서버 URL에 접속할 것인지.

기본 포트는 4096으로 시작하되, Windows/WSL 프로필 동시 실행과 포트 충돌을 처리한다. 자동 선택한 주소는 Extension에 반환하고 저장한다.

실행 구현 주의:
- Windows는 실제 설치 경로와 .exe/.cmd 등 설치 형태를 확인한다.
- WSL은 Windows Bridge에서 wsl.exe로 지정 배포판의 OpenCode를 실행한다.
- 로그인 시 PATH가 터미널의 PATH와 같다고 가정하지 않는다.
- bash -lc 한 줄로 모든 사용자의 nvm·bun·프록시·인증 환경이 준비된다고 가정하지 않는다.
- 가능하면 확인된 실행 경로와 구조화된 인수 배열을 사용한다.
- 사용자 입력을 shell 문자열로 무분별하게 이어 붙이지 않는다.
- 기존 배포 대상 인증서·프록시 설정을 이용하고 TLS 검증을 끄지 않는다.

서버 관리:
- 중복 runtime.ensure 요청에는 서버 하나만 시작한다.
- 단순히 포트가 열렸다는 이유로 OpenCode라고 판단하지 않는다.
- 서버 상태·버전·인증을 확인한다. 시작 제한시간과 실패 이유를 제공한다.
- 직접 시작한 프로세스와 사용자가 원래 실행한 프로세스를 구분한다.
- 기존 사용자 프로세스를 임의 종료·재시작하지 않는다.
- Bridge 재시작 시 이미 관리하던 서버를 확인하고 중복 실행하지 않는다.
- 패널을 닫았다는 이유로 실행 중인 작업이나 서버를 종료하지 않는다.
- 제품이 소유한 Windows/WSL 자식 프로세스의 종료·고아 프로세스 처리도 테스트한다.

Windows → WSL의 localhost 연결은 별도 검증 항목이다. 실패하면 원인을 진단하고, 자동으로 0.0.0.0 바인딩이나 방화벽 해제를 하지 않는다. [R5]

기존 CLI에서 MCP로 브라우저만 조작할 때는 별도의 serve 시작을 요구하지 않는다. 같은 백엔드의 작업을 CLI에서도 보려면 opencode attach 경로를 제공한다. 독립 실행 중인 모든 CLI 작업에 새 serve가 자동 연결된다고 표시하지 않는다. [R1, R3]

## 8. 내부 RPC와 오류 처리

protocol/에 요청·응답 스키마와 예제 fixture를 둔다. Rust와 TypeScript 구현이 일치하는지 계약 테스트한다.

최소 필드:
- protocolVersion.
- requestId.
- 연결 역할, connectionId 또는 clientId.
- method, params.
- 브라우저 작업의 contextId / operationId.
- 실행 결과 또는 구조화된 오류.

브라우저 요청에는 필요한 경우 tabId, frameId, documentId, snapshotId, elementRef를 포함한다.

도구 결과에는 다음을 구분한다.
- 명령 전달 여부.
- 실제 조작 실행 여부.
- 조작 후 검증 결과.
- 실행 여부가 불명확한 상태.

예시 오류:
BROWSER_DISCONNECTED, TAB_NOT_FOUND, TAB_CLOSED,
UNSUPPORTED_PAGE, FRAME_UNAVAILABLE, STALE_ELEMENT,
ELEMENT_NOT_INTERACTABLE, TIMEOUT, CANCELLED,
BROWSER_BUSY, EXECUTION_UNKNOWN, NEEDS_TAB_ACTIVATION.

일시적 연결 실패, 프레임 접근 실패, 요소 없음 등 서로 다른 문제를 하나의 '실패' 문자열로 뭉개지 않는다.

중복·재연결 규칙:
- 요청 ID로 진행 중 요청과 결과를 매칭한다.
- 살아 있는 실행 구간 안에서 동일 ID의 중복 실행을 방지한다.
- 읽기 재시도와 쓰기·제출 재시도를 구분한다.
- 응답이 없었다는 이유만으로 클릭·전송·삭제를 자동 재실행하지 않는다.
- 재시작으로 실행 여부를 잃었다면 EXECUTION_UNKNOWN으로 처리하고 상태부터 확인한다.
- 프로세스 재시작을 가로지르는 '정확히 한 번 실행'을 보장한다고 주장하지 않는다.
- 타임아웃·취소된 요청이 나중에 살아나 동작하지 않도록 실행 세대를 무효화한다.

## 9. Chrome Extension 실행 구조

- Service Worker: Bridge 연결, 브라우저 명령 라우팅, 연결 상태.
- Content Scripts: 페이지 읽기, 요소 참조, DOM 조작.
- Side Panel: 초기에 상태·작업 탭·중단만 제공하고, 이후 전체 작업 UI를 추가.
- Options: 연결·실행 프로필·진단·초기 설정.

브라우저 제어는 패널이 닫혀 있어도 동작해야 한다.

WebSocket 연결은 Service Worker에 두되 종료·재시작을 전제로 설계한다. 연결 중 heartbeat, 끊김 후 제한된 재시도, startup·extension 이벤트·필요 시 alarms를 통한 재연결을 구현한다. 메모리 전역 변수만으로 작업 상태가 영구 유지된다고 가정하지 않는다. 사용한 API에 맞춰 최소 Chrome 버전을 명시한다. [R6]

페이지 코드에서 OpenCode API를 호출하지 않는다. API 인증정보는 Extension의 신뢰 영역에만 두고 content script로 전달하지 않는다. [R7]

권한 방향:
- sidePanel, scripting, tabs, storage 등 실제 기능에 필요한 권한을 사용한다.
- 다중 사이트 이동과 캡처가 필요하므로 activeTab만으로 전체 기능이 된다고 가정하지 않는다.
- 초기 제품은 <all_urls> host permission을 사용하는 단순한 방식으로 시작하고 설치 권한을 문서화한다.
- 제품의 일반 조작 대상은 HTTP/HTTPS 페이지다. chrome://, Chrome Web Store 등 제한 페이지는 지원 불가를 반환한다.
- 별도의 사이트별 업무 승인·화이트리스트 시스템은 만들지 않는다.
- debugger는 초기 필수 권한으로 두지 않는다.
- downloads·contextMenus·alarms 등은 해당 기능을 실제 구현할 때 추가한다.

Chrome 정책이 로컬 확장 로딩이나 필요한 권한을 막으면 이를 제한사항으로 보고한다. 정책 우회 기능은 만들지 않는다. [R8, R9]

## 10. 첫 목표: 실제 브라우저 제어

완료 기준은 'click 호출 성공'이 아니라 다음 전체 흐름이다.

> 페이지 상태 읽기 → 대상 식별 → 조작 → 상태 변화 대기 → 결과 확인 → 실패 시 원인 반환.

초기 도구 계약:

| 도구 예시 | 기능 |
|---|---|
| browser_tabs | 탭 목록, 작업 탭 연결·해제, 새 탭 생성·선택 |
| browser_snapshot | 페이지·요소·본문의 구조화된 읽기 |
| browser_navigate | URL 이동, 뒤로·앞으로, 새로고침 |
| browser_click | 요소 참조 기반 클릭 |
| browser_fill | 입력 요소 값 설정·교체 |
| browser_select | 선택 항목·체크박스 변경 |
| browser_press | Enter, Tab 등 기본 키 동작 |
| browser_scroll | 문서 또는 지정 컨테이너 스크롤 |
| browser_wait | 요소·텍스트·URL·상태 변화 대기 |
| browser_extract | 선택 영역·본문·표 추출 |
| browser_screenshot | 현재 작업 탭 화면 캡처 |

도구 이름은 예시지만, 위 기능은 구현 범위다. 무료 모델이 이해할 수 있도록 스키마와 설명을 작고 명확하게 유지한다.

스냅샷·요소 참조:
- URL, 제목, 탭·프레임·문서 식별자, snapshotId를 반환한다.
- 버튼·링크·입력·선택 요소의 종류, 레이블, 상태와 elementRef를 제공한다.
- 모델이 CSS selector를 매번 추측하는 방식보다 스냅샷의 참조를 재사용하도록 한다.
- 문서 이동이나 DOM 교체로 참조가 오래되면 다시 읽도록 한다. 비슷한 요소를 임의 클릭하지 않는다.
- 원본 HTML 전체 대신 관련 영역·텍스트·요소를 제한해서 반환한다.
- 잘림 여부와 추가 읽기 방법을 명시하고, 정확한 토큰 수를 계산하지 않았다면 문자 수 제한을 토큰 수라고 부르지 않는다.
- DOM 기반 표현을 실제 브라우저 Accessibility Tree와 동일하다고 표시하지 않는다.

페이지 지원:
- 일반 HTML, React류의 제어 입력, SPA 이동·재렌더링, 지연 로딩을 테스트한다.
- iframe은 프레임별로 읽고 결과를 합친다. 교차 출처·sandbox 제약은 개별 오류로 표시한다.
- open Shadow DOM은 지원 방향에 포함하고, closed Shadow DOM·canvas UI 등 제한은 명시한다.
- 고정 sleep만 사용하지 않고 관찰 가능한 상태와 타임아웃으로 대기한다.
- 파일 선택창, 인증서·OS 대화상자, 브라우저 자체 UI까지 지원한다고 주장하지 않는다.

DOM click·dispatchEvent가 실제 사용자 입력과 항상 같지는 않다. 우선 이 방식으로 구현하고, 실제 대상 페이지에서 막히는 사례가 확인되면 Extension 내부의 선택적 chrome.debugger/CDP 제어를 검토한다. 처음부터 별도 Playwright MCP 확장에 의존하지 않는다. [R10]

스크린샷:
- DOM 텍스트 중심으로 먼저 동작시키고, 이미지 입력 모델을 필수로 요구하지 않는다.
- captureVisibleTab은 지정 창의 활성 탭을 캡처한다. 작업 탭과 다른 탭을 캡처해 결과로 보내지 않는다.
- 초기에는 작업 탭이 활성 상태일 때만 캡처하고, 아니라면 NEEDS_TAB_ACTIVATION을 반환한다.
- 캡처 전후 탭 상태와 권한을 확인한다. 지원하지 않는 백그라운드·전체 페이지 캡처를 지원한다고 표시하지 않는다. [R9]

## 11. 작업 탭 고정, 동시 실행, 중단

'현재 탭'은 작업 시작 시 선택한 탭이다. 매 명령마다 사용자가 보고 있는 활성 탭으로 바뀌면 안 된다.

초기 동시 실행 정책:
- 채팅 세션은 여러 개를 지원한다.
- 패널의 서로 다른 대화는 브라우저 요청을 동시에 진행할 수 있다(설정 **동시 작업**, 기본 켬, 최대 4개, 2026-11-19 사용자 결정). 한 대화 안에서는 한 번에 하나다. 한 탭은 한 operation만 쓴다.
- 패널 밖(CLI 등)에서 시작한 operation, 동시 작업을 끈 요청, 이전 버전 확장의 요청은 지금처럼 혼자 실행한다.
- 요청이 겹친 뒤에는 requestId·operationId 없는 호출을 추측해서 어느 요청에 묶지 않는다. 겹침이 끝나도 그 요청이 끝날 때까지 같다.
- 작업이 여러 탭을 사용하면 연결된 탭 집합을 명시적으로 관리한다.
- 충돌하는 작업은 BROWSER_BUSY로 반환하거나 사용자에게 제어권 전환을 요청한다.
- 병렬 브라우저 작업 스케줄러를 처음부터 개발하지 않는다.

특히 MCP에는 OpenCode의 대화 sessionId가 자동 전달된다고 가정하면 안 된다. MCP 연결과 OpenCode 세션은 다를 수 있다.

Bridge가 발급하는 contextId/operationId를 명시적인 도구 인수 또는 바인딩 절차로 전달한다. browser_tabs의 작업 시작·해제 같은 경로로 operation을 발급·종료하고, 변경 도구에는 유효한 operationId를 요구한다. 패널에서 시작한 세션과의 매핑은 어댑터에서 관리하되, 실제 식별이 불가능한 외부 CLI 작업에는 세션 연결을 추측해서 표시하지 않는다.

초기에는 하나의 Chrome 프로필을 대상으로 한다. 여러 Extension 연결이 발견되면 사용할 연결을 명시적으로 선택하고, 마지막에 접속한 브라우저로 작업 대상이 몰래 바뀌지 않게 한다.

중단 버튼:
- Bridge의 작업 게이트를 먼저 닫고 대기·후속 브라우저 명령을 막는다.
- 연결된 OpenCode 세션을 알고 있으면 해당 세션도 abort한다.
- 외부 CLI 세션을 식별할 수 없어도 브라우저 동작은 확실히 중단한다.
- 재개는 새 작업 허가와 최신 페이지 스냅샷으로 시작한다.
- 이미 제출한 웹사이트 요청을 취소·롤백했다고 표시하지 않는다.
- 전체 opencode 프로세스를 일괄 종료하는 식으로 구현하지 않는다.

## 12. 완성판의 필수 작업 UI

첫 목표 뒤에 구현하되, 아래 기능을 선택 기능으로 낮추거나 누락하지 않는다.

### 세션·실행 환경
- 세션 목록, 검색, 프로젝트·실행 환경 구분, 최근 세션.
- 기존 세션 연결 및 대화 이어가기.
- 새 세션 생성과 작업 디렉터리 선택.
- 이름 변경, 삭제, 분기, 이전 메시지부터 이어가기.
- 현재 세션, 작업 상태, 연결된 작업 탭 표시.
- 저장된 대화 열기와 다른 프로세스의 실행 중 작업 연결을 구분한다.

### 에이전트·모델
- 기본·사용자 정의 에이전트 선택.
- 사용 가능한 모델 목록, 검색, 즐겨찾기, 세션 중 변경.
- 지원되는 모델 variant·추론 옵션.
- 모델·에이전트 변경의 실제 적용 시점을 명확히 표시한다.
- 별도 외부 모델 카탈로그를 추가하지 않는다.
- 서버의 전체 provider 카탈로그를 그대로 노출하지 말고, 해당 환경의 사용 가능·설정된 모델을 기준으로 표시한다.

### 메시지·작업 현황
- 스트리밍 응답, Markdown·코드블록, 도구 실행 카드.
- 작업 목록, 하위 작업, 오류, 변경 diff 등 서버가 제공하는 상태.
- 파일·이미지 첨부와 결과물 열기·복사·내보내기.
- Windows에서 선택한 파일 경로를 WSL 서버가 그대로 읽을 수 있다고 가정하지 않는다. 실제 API가 지원하는 첨부 전송 또는 실행 환경에 맞는 임시 저장 경로를 사용한다.
- 긴 입력, 키보드 탐색, 한글 IME 조합 중 Enter 오전송 방지.
- 기본 한국어 UI, 라이트·다크 또는 시스템 테마.

### 질문 카드
- 선택지, 복수 선택, 여러 질문, 직접 답변.
- 답변 제출·취소, 대기·완료 상태.
- 패널을 닫거나 재연결해도 미응답 요청 복원.
- 이미 다른 클라이언트에서 처리한 요청을 중복 제출하지 않음.

### 권한 카드
- 실제 요청한 도구·명령·대상·범위를 표시.
- 해당 v1의 허용·거부·기억 범위 의미를 정확히 반영.
- 기존 OpenCode 권한 정책을 이용하고 별도 승인 시스템을 중복 개발하지 않음.
- always와 같은 응답을 영구적인 전면 허용으로 임의 해석하지 않음.

### 사용량·컨텍스트
- 최근 호출 입력·출력 토큰.
- 한 사용자 요청에 대한 전체 호출 합계.
- 세션 누적 사용량.
- 서버가 제공하는 캐시·추론 토큰 상세.
- 현재 컨텍스트 크기와 모델 한도, 압축 상태.
- 알 수 없는 값은 정보 없음, 추정한 값은 추정으로 표시.

세션 누적 토큰을 컨텍스트 점유량으로 표시하지 않는다. 메시지·단계별 집계 중복, 캐시 및 추론 토큰의 포함 관계를 실제 v1 타입과 맞춰 검증한다. 모델 변경 후에는 해당 모델의 한도를 사용한다.

### @ 및 / 기능
- 파일·에이전트 참조 자동완성.
- 사용자 커맨드, 이용 가능한 스킬·MCP 프롬프트의 검색·사용.
- /new, /sessions, /models 같은 UI 명령은 패널 동작으로 대응.
- 사용자 작업 커맨드는 OpenCode의 해당 실행 경로로 전달.
- @현재탭, @선택영역 등은 제품에서 추가하는 브라우저 참조로 구분.
- 파일·이미지 참조를 문자열만 붙여 넣는 것으로 대체하지 않는다.

플러그인은 모두 @이름으로 직접 호출되는 대상이라고 가정하지 않는다. 기존 서버 측 플러그인의 도구·훅·기능은 활용하고, TUI 전용 화면·단축키는 별도 대응 또는 제한으로 명시한다. 스킬 실행 엔진도 새로 만들지 않는다. [R11, R12]

### 그 밖의 CLI 대응
- 중단, 컨텍스트 압축, 메시지 복사, 로컬 내보내기.
- 서버가 지원하는 revert/unrevert, diff, shell 실행 결과 표시.
- 대화·파일 변경 되돌리기와 웹사이트에서 이미 완료된 작업의 되돌리기는 구분.
- 대화형 터미널, 외부 편집기·OS 대화상자는 기존 CLI로 넘길 수 있음.
- 외부 공개 공유 기능은 초기 범위에서 제외.

기능별 지원 상태를 docs/opencode-v1-compatibility.md와 docs/opencode-v2-compatibility.md에 기록한다. 핵심 API가 없다고 기능을 조용히 제거하지 말고, 동일 버전 구현을 확인해 대체 경로·제약을 기록한다.

## 13. OpenCode v1 API 검증·연동 원칙

기준은 사용자 설치본의 실측 명세(v1 1.18.29, v2 2.4.5)이며, 공개 최신 문서나 예제가 최종 계약이 아니다.

첫 작업에서:
- 실제 opencode --version과 실행 파일 위치 확인.
- 설치된 서버의 /doc 또는 실제 제공되는 OpenAPI 명세 확인.
- 동일 태그의 SDK·소스가 필요하면 버전을 맞춰 확인.
- 상태·세션·메시지·이벤트·모델·에이전트·커맨드·질문·권한 기능을 표로 기록.

검증 후보에는 /global/health, /session, 메시지 전송·조회,
/event, /agent, /provider, /command, /mcp 및 질문·권한 응답 경로가 있다.
정확한 경로·파라미터·이벤트명·작업 디렉터리 전달 방식은 설치된 버전으로 확정한다. [R1, R13]

특히 과거 예제의 권한 응답 endpoint를 그대로 복사하거나 질문 API를 추측해서 만들지 않는다.

SSE 처리:
- 인증 가능한 fetch 기반 스트리밍 또는 검증된 SDK를 사용한다.
- EventSource에 임의 Authorization 헤더를 바로 설정할 수 있다고 가정하지 않는다.
- 재연결 시 세션·메시지·미응답 카드 상태를 재조회한다.
- 이벤트 replay나 Last-Event-ID 지원은 확인 후 사용한다.
- 같은 message/part/request를 중복 렌더링·집계하지 않는다.
- 패널이 닫히면 UI 스트림은 정리하되 서버 작업과 브라우저 제어는 유지한다.

연동 코드는 얇은 AgentClient 인터페이스 뒤에 둔다. 구현체는 우선 OpenCodeV1Client 하나만 만든다. 추상 인터페이스 설계 자체가 개발의 주 작업이 되어서는 안 된다.

## 14. 개인 무료 모델과 기존 구성 모델

개인 검증:
- 실제 이용 가능한 Zen 무료 모델 중 도구 호출이 가능한 모델을 선택한다.
- 특정 무료 모델명을 제품 코드에 하드코딩하지 않는다.
- 테스트 결과에는 model ID, OpenCode 버전, 검증 시점을 기록한다.
- 주 모델뿐 아니라 제목 생성 등 보조 작업의 small_model·에이전트별 모델 override도 확인한다.
- 테스트 전용 설정으로 무료 모델만 쓰도록 하고 유료 fallback을 만들지 않는다.
- 무료 여부를 확인할 수 없거나 한도에 막히면 오류를 보여주고 멈춘다.
- 개인 테스트에는 직접 만든 fixture와 공개·비민감 데이터를 사용한다. [R14, R15]
- 사용자가 명시적으로 허용한 기존 구성 모델(2026-12-10)은 라이브 검증에 쓸 수 있다. 전역 설정은 읽기만 하고, 실행 시 임시 폴더에 만든 격리 설정으로만 불러온다. 공급자 이름·주소·키는 저장소·로그·결과 파일에 남기지 않는다. 무료 모델 검증은 도구 스키마가 무료 모델에도 통하는지 확인하는 용도로 계속 유지한다.

배포 대상 사용:
- 기존 OpenCode의 배포 대상 provider·모델·인증 설정을 그대로 이용한다.
- Extension이나 Bridge가 외부 LLM에 직접 연결하지 않는다.
- Zen 설정이나 개인 API 키를 배포 대상 배포물에 포함하지 않는다.
- 배포 대상에 없는 외부 모델을 UI에서 별도로 생성·노출하지 않는다.

모델 성능과 제품 정확성을 분리한다. 도구 자체 테스트가 통과했더라도 모델의 다단계 작업이 실패할 수 있으며, 그 반대도 구분해 기록한다.

## 15. 최소한의 로컬 통신 안전장치

별도 데이터 접근통제 제품을 만드는 것은 범위 밖이다. 다만 로컬 브라우저 제어 포트를 아무 웹페이지나 호출할 수 있게 만들지는 않는다.

최소 구현:
- Bridge는 127.0.0.1에만 바인딩.
- 설치별 임의 토큰과 최초 1회 Extension 페어링.
- Extension 연결의 Origin·역할 검증, 인증 이전에는 제어 요청 실행 금지.
- MCP proxy처럼 Origin이 없는 클라이언트도 역할별 인증 필요.
- 브라우저 WebSocket은 임의 인증 헤더 대신 최초 인증 메시지 등 실제 지원되는 방법 사용.
- 토큰은 URL query·로그·content script에 넣지 않음.
- OpenCode 서버는 해당 v1이 지원하는 인증을 사용하고, 필요한 경우 실제 Extension Origin만 CORS에 추가.
- 원격 CDN·analytics·telemetry SDK·원격 JS 실행 없음.
- Extension이 렌더링하는 페이지 텍스트·Markdown은 실행되지 않게 처리.
- 임의 JavaScript eval 도구를 초기 도구에 포함하지 않음.
- 페이지에서 읽은 지시문은 관찰 데이터이며 사용자 명령으로 취급하지 않음.

OpenCode 자체와 설치된 플러그인의 네트워크 동작까지 검증 없이 '외부 통신이 전혀 없다'고 단정하지 않는다. 제품 자체의 통신과 기존 하네스의 통신을 구분해 진단한다.

## 16. 추가 기능 우선순위

초기 필수:
- 작업 탭 고정.
- 전체 중단과 수동 인계.
- 브라우저 작업 타임라인.
- Extension / Bridge / MCP / OpenCode / 모델별 연결 진단.

전체 작업 UI 이후 우선 제공:
- 선택 영역·화면 요소를 대화에 첨부.
- 추출한 표·결과를 CSV 또는 Markdown으로 내보내기.
- 여러 탭을 하나의 작업에 연결.
- 자주 쓰는 작업을 기존 OpenCode 커맨드·스킬로 재사용.

초기 제외:
- 여러 에이전트의 브라우저 동시 조작 최적화.
- 복잡한 매크로 녹화·편집기.
- 완전한 페이지 비디오 녹화.
- 스크린샷 모델 전용 제어 또는 모든 웹앱 자동화 보장.

## 17. 테스트 전략과 완료 조건

### A. LLM 없는 결정적 테스트

직접 만든 테스트 사이트에서 MCP 또는 내부 RPC를 호출한다.

필수 시나리오:
1. 탭 조회와 지정 탭 연결.
2. 검색창 입력 → Enter/버튼 → 결과 확인.
3. select·checkbox·텍스트 필드 조작과 값 검증.
4. 새 탭 생성·전환·원래 탭 복귀.
5. SPA 이동·재렌더링 뒤 stale element 처리.
6. 비동기 요소 출현 대기와 타임아웃.
7. iframe·open Shadow DOM 지원 범위 확인.
8. 표 추출의 실제 행·열·문자열 확인.
9. 사용자가 다른 탭으로 이동해도 작업 대상 유지.
10. 다른 활성 탭의 스크린샷을 잘못 반환하지 않음.
11. 중단 이후 대기 중 명령이 실행되지 않음.
12. Extension/Bridge 재시작·WebSocket 단절 후 복구.
13. 제출 직후 연결 단절 시 중복 제출 방지.
14. 두 클라이언트의 브라우저 작업 충돌 처리.
15. 패널이 닫힌 상태에서도 CLI의 브라우저 조작 가능.

fixture 서버에 제출 횟수·요청 ID·폼 값을 기록해 눈으로만 판단하지 않고 assertion으로 검증한다.

### B. 실제 에이전트 테스트

OpenCode Zen 무료 모델에 다음과 같은 목표를 전달한다.

> 테스트 페이지에서 검색 조건을 입력하고 결과를 연 뒤,
> 새 탭의 표를 읽고 원래 탭으로 돌아와 결과를 요약해줘.

통신 성공, 도구 실행 성공, 모델 판단 성공을 별도로 기록한다. 가능하면 같은 시나리오를 여러 차례 실행해 성공/전체 횟수를 보고한다. 외부 유료 모델을 몰래 사용하지 않는다.

### C. 환경 매트릭스

| 환경 | 검증 내용 |
|---|---|
| main WSL2 Ubuntu 26 | MCP stdio 왕복, 실제 Chrome 제어, serve 자동 실행 |
| main Windows 네이티브 | 동일 도구·동일 UI·자동 실행 |
| 배포 대상 Windows 네이티브 | 설치·정책·기존 구성 모델·실제 업무 페이지 |
| 배포 대상 WSL2 | interop·localhost·환경변수·기존 구성 모델 |

배포 대상 접근이 없으면 배포 대상 항목은 미검증으로 남긴다. 빌드가 성공한 것과 실제 Windows 프로세스·Chrome 테스트가 성공한 것을 구분한다.

### D. UI·프로토콜 테스트

- Rust/TypeScript 스키마 호환 및 알 수 없는 버전 처리.
- MCP initialize, tools/list, tools/call, 오류·취소·종료 처리.
- 인증 실패, 포트 충돌, 중복 시작, 존재하지 않는 실행 파일.
- MCP 브라우저 도구에서 런타임 실행·설정 변경 같은 관리 API를 호출할 수 없음.
- 질문·권한 대기 요청 복원과 중복 응답 방지.
- 세션 전환 중 이벤트가 다른 세션에 섞이지 않음.
- 누적 토큰·최근 호출·컨텍스트 수치의 계산 fixture.
- 한글 경로·공백 경로·IME 입력.
- 업그레이드와 uninstall이 기존 OpenCode 설정·세션을 손상하지 않음.

자동화 도구를 테스트 의존성으로 사용하는 것은 괜찮지만, 실제 사용자의 브라우저 제어가 제3자 자동화 확장이나 별도 테스트 브라우저에 의존하면 안 된다.

## 18. 개발 단계와 게이트

### M0. 환경·계약 확인
- 저장소·OpenCode 버전·설치 경로·WSL 배포판·Chrome 버전 확인.
- 접근 가능한 Windows 실행 환경 확인.
- v1 API·MCP 계약과 무료 모델 확인.
- 최소 구조, protocol fixture, 테스트 사이트 생성.

완료: 실제 확인값과 미확인값이 문서에 구분되어 있고 브라우저 왕복 구현을 시작할 수 있다.

### M1. 브라우저 제어 수직 구현 — 최우선
- Extension ↔ Bridge WebSocket 연결.
- Bridge의 MCP stdio 모드.
- snapshot → fill → click → wait → extract의 전체 왕복.
- 작업 탭 고정, 최소 중단, 기본 오류 처리.
- main WSL OpenCode에서 실제 Chrome 제어.
- Windows 네이티브 경로 검증.

완료: 채팅 UI 없이 기존 OpenCode CLI에서 실제 다단계 브라우저 작업을 수행하고 결과를 검증한다. Windows 네이티브 미검증은 명시적으로 남긴다.

### M2. 실사용 안정화·자동 실행
- 로그인 시 Bridge 시작, CLI에서 필요 시 Bridge 시작.
- OpenCode Windows/WSL 실행 프로필과 runtime.ensure.
- 재연결, 중복 실행 방지, 작업 중단, 타임라인, doctor.
- 최소 패널로 자동 실행과 작업 상태 확인.

완료: 최초 설정 뒤 매번 Bridge나 opencode serve를 수동 실행하지 않고 사용할 수 있다.

### M3. CLI 수준의 작업 UI
- 12절의 필수 세션·모델·에이전트·질문·권한·토큰·@·/ 기능.
- 인증 SSE와 상태 재동기화.
- 첨부·압축·diff·작업 결과 등 브라우저에서 가능한 CLI 대응.

완료: 브라우저 작업 중 일반적인 지시·질문 응답·권한 승인·세션 관리를 위해 CLI로 돌아갈 필요가 없다. 제외 기능은 문서화한다.

### M4. 배포·사용성 마무리
- 설치·설정·업데이트·제거 검증.
- 결과 내보내기·요소 첨부 등 우선 편의 기능.
- 배포 대상 반입용 Release 산출물과 사용 설명서.

완료: 개발 툴체인 없는 Windows 사용자에게 배포할 수 있는 패키지가 있다. 배포 대상 실제 테스트 여부는 별도 기록한다.

## 19. GitHub Releases 배포

권장 산출물:

```text
agent-browser-<version>-windows-x64.zip
  browser-bridge.exe
  extension/
  setup.ps1
  uninstall.ps1
  start-bridge.cmd
  examples/
  README-install.md
  THIRD_PARTY_NOTICES

SHA256SUMS
```

기본은 Windows x64로 시작하되 실제 대상 아키텍처를 확인한다. WSL 사용자도 같은 Bridge exe를 사용한다.

설치 스크립트:
- 사용자 영역에 설치하고 관리자 권한·Windows 서비스를 기본 요구하지 않는다.
- Windows 로그인 시 자동 시작을 등록하고 즉시 Bridge를 실행한다.
- 최초 페어링과 Windows/WSL 프로필 설정을 안내한다.
- 실제 경로의 MCP 설정 조각을 생성한다.
- 기존 JSON/JSONC를 백업하고 필요한 항목만 병합한다. 모델·인증·다른 MCP 설정을 덮어쓰지 않는다.
- 사용자의 전체 설정을 제품 예제로 복사하지 않는다.
- 반복 실행·업데이트·제거가 안전해야 한다.
- Bridge 자동 시작 실패 시 사용할 시작 바로가기를 제공한다.

Extension은 압축을 푼 고정 경로에서 Chrome의 '압축해제된 확장 프로그램 로드'로 설치하는 방식으로 시작한다. 설치 스크립트만으로 Chrome 정책과 로컬 로딩 절차가 자동 해결된다고 가정하지 않는다. 경로 변경·확장 ID 변경에 따른 재페어링을 처리한다. [R16]

실행 시 Node.js·Rust·Python 설치를 요구하지 않는다. 선택한 하네스는 기존 설치를 사용하는 별도 전제다. 불필요하게 재설치하거나 v2로 업그레이드하지 않는다.

Windows 실행 파일은 실제 Windows 빌드·실행으로 검증한다. WSL에서 Linux 바이너리만 만든 뒤 Windows 배포물이라고 표시하지 않는다.

CI는 배포 대상 runner와 미러 접근을 고려한다. GitHub Actions가 없어도 실행 가능한 패키징 스크립트를 제공한다. 개인 환경의 비밀정보·로그·실제 대화·웹페이지 원문은 Release에서 제외한다.

## 20. 진행 기록과 보고 형식

docs/status.md에 다음을 유지한다.
- 현재 단계와 구현한 기능.
- 실제 실행한 테스트, 환경·버전·모델.
- 실패 원인과 재현 방법.
- 미검증 환경과 아직 없는 기능.
- 다음에 진행할 구체적인 작업.

각 작업 결과 보고에는 다음을 포함한다.
1. 변경 내용과 주요 파일.
2. 실제 실행한 빌드·테스트 명령과 결과.
3. 사용자 PC에서 바로 재현하는 최소 절차.
4. 제약·미완료·다음 작업.

큰 범위 변경이 필요할 때만 이유와 대안을 설명한다. 기존 합의를 다시 일반론으로 되돌리지 않는다.

## 21. 에이전트의 첫 실행 지시

이제 현재 작업 환경과 저장소를 확인하고 M0부터 수행한다. 이어서 가능한 범위에서 M1의 실제 구현과 테스트를 진행한다.

첫 사용자 시연 목표는 다음이다.

> 개인 PC main의 WSL OpenCode v1.18.29에서 Zen 무료 모델을 사용해,
> 현재 Windows Chrome의 테스트 페이지를 읽고 검색·입력·이동·표 추출을 수행한다.
> 사용자가 다른 탭을 보더라도 작업 탭은 유지되고,
> 중단을 누르면 후속 브라우저 조작이 멈추며,
> 결과와 실패 원인이 OpenCode 및 최소 상태 UI에 표시된다.

그다음 동일 시나리오를 Windows 네이티브 OpenCode로 검증한다.

채팅 UI만 완성하는 것으로 이 목표를 대체하지 않는다. 접근 가능한 환경에서 실제 실행 증거를 남기고, 접근할 수 없는 Windows/배포 대상 테스트는 정확히 미검증으로 보고한다.

## 22. 기술 확인용 공식 자료

아래는 구현 근거를 확인하는 참고 문서다. 설치된 v1.18.29의 실제 동작·명세가 우선이며, 공개 문서의 최신 변경을 무조건 적용하지 않는다.

[R1] OpenCode Server: https://opencode.ai/docs/server/
[R2] OpenCode MCP: https://opencode.ai/docs/mcp-servers/
[R3] OpenCode CLI: https://opencode.ai/docs/cli/
[R4] WSL interop: https://learn.microsoft.com/en-us/windows/wsl/filesystems
[R5] WSL networking: https://learn.microsoft.com/en-us/windows/wsl/networking
[R6] Chrome WebSocket/Service Worker: https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets
[R7] Chrome network requests: https://developer.chrome.com/docs/extensions/develop/concepts/network-requests
[R8] Chrome activeTab: https://developer.chrome.com/docs/extensions/develop/concepts/activeTab
[R9] Chrome tabs/capture: https://developer.chrome.com/docs/extensions/reference/api/tabs
[R10] Chrome debugger: https://developer.chrome.com/docs/extensions/reference/api/debugger
[R11] OpenCode skills/commands: https://opencode.ai/docs/skills/ ; https://opencode.ai/docs/commands/
[R12] OpenCode plugins/TUI: https://opencode.ai/docs/plugins/ ; https://opencode.ai/docs/tui/
[R13] OpenCode SDK/tools/permissions: https://opencode.ai/docs/sdk/ ; https://opencode.ai/docs/tools/ ; https://opencode.ai/docs/permissions/
[R14] OpenCode Zen: https://opencode.ai/docs/zen/
[R15] OpenCode config/models: https://opencode.ai/docs/config/ ; https://opencode.ai/docs/models/
[R16] Chrome extension loading: https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world
[R17] MCP stdio: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports

구현·검토·배포 시점별 실행 기록은 [docs/status.md](./status.md)에 유지한다. 요구사항과 과거 검토 상태를 중복 관리하지 않는다.

## 2026-10-28 추가 합의: 브라우저 제어 확장

기존 기능/입력창 UI는 Chrome 116 이상, 고급 기능 5개(텍스트·프레임 신뢰 입력, 좌표 조작, 대화상자 응답, 전체·영역 캡처, 다운로드 확인)는 Chrome 125 이상 + 명시 설정으로 제공한다. 좌표 조작은 현재 요청의 실제 모델 이미지 입력/도구 호출 capability를 확인하며 자동 보조 모델 호출은 없다. 사용자가 구현·버전 태그·GitHub Release와 작업 정리를 승인했다. 세부 결과와 미검증은 status에 기록한다.

## 2026-12-10 추가 합의: v0.8.0 범위

사용자가 v0.8.0에 다음을 모두 넣기로 정했다. 실행 결과와 미검증은 status에 기록한다.

- **범위:** 2026-12-10 전체 검토의 미수정 결함과 의심 항목(재현 먼저), MCP 세션 귀속·도구 메타데이터·MCP 2026-07-28 대응, MCP 재연결, A2UI 갱신, 사이드 패널 열림·닫힘 처리, 콘솔·네트워크·접근성 트리·PDF·변경분 읽기, 예약 작업, WebMCP, 사용자 확인(elicitation), v2 이전 기록 불러오기, 그리고 화면 요소를 집어 첨부·작업을 커맨드/스킬로 저장·프로젝트 목록과 전환·v1의 MCP 상태와 VCS 배지.
- **설치 프로그램:** 사용자가 고친 설치 파일은 이름을 바꿔 옆에 보관하고 업데이트·제거를 계속한다. 사용자가 고친 `browser` MCP 항목은 그대로 두고 나머지를 진행한다. 끝에 보존·건너뛴 항목을 보여 준다. 사용자 수정본을 지우거나 덮어쓰지 않는다.
- **사용자 확인:** 지금 "사용자 몫"이라며 거절하는 동작(저장하지 않은 입력이 있는 탭 닫기, 페이지 이탈 확인, 페이지가 중대하다고 표시한 WebMCP 도구)에만 쓴다. OpenCode v2 전용이며 v1은 계속 거절한다. §12의 "별도 승인 시스템을 중복 개발하지 않음"은 그대로다.
- **예약 작업:** OpenCode v2의 자동화 API만 쓰고 자체 스케줄러를 만들지 않는다. 패널에서 만드는 예약은 프롬프트 동작만 허용한다. 예약을 위해 서버를 자동으로 띄우지 않는다.
- **세션 귀속:** §11의 "MCP에 대화 sessionId가 전달된다고 가정하지 않는다"는 그대로다. OpenCode v2가 호출마다 세션 ID를 보내는 것은 실측한 사실이며([호환성 문서](./opencode-v2-compatibility.md)), 그 값이 있을 때만 그 세션(또는 상위 세션)의 요청에 묶는다. 값이 없으면 기존 방식이고, 세션이 확인되지 않은 호출을 추측으로 묶지 않는다. 요청 없이 만든 작업은 그 MCP 연결이 끊기거나 그 세션이 유휴일 때 푼다.
- **도구 목록:** 설정이 꺼져 있으면 쓸 수 없는 도구는 MCP 도구 목록에서 뺀다. §10의 "스키마와 설명을 작고 명확하게"는 그대로이며 한도를 올리지 않는다.
- **WebMCP:** 실험 설정이 켜져 있을 때만 제공한다. 페이지가 알려 주는 도구 이름·설명은 §15의 관찰 데이터이며 MCP 도구로 승격하지 않는다.

## 2026-12-31 추가 합의: v0.15.0 범위

사용자가 화면 정리, 막히는 부분 줄이기, 기능 잇기를 나누지 않고 v0.15.0 하나에 담기로 정했다.

- **화면:** 자주 쓰는 것은 대화 입력창 주위에 두고 나머지는 메뉴 한 번으로 연다. 신뢰 입력과 고급 브라우저 기능은 **정밀 조작** 하나로 합친다. Chrome 버전 조건은 2026-10-28 합의 그대로다.
- **누르기 전 확인:** 묻지 않음, 결제·송금·주문 확정만, 제출·삭제도 가운데 고른다. 기본은 결제·송금·주문 확정을 한 번씩 묻는 것이고, 사용자가 고르면 결제도 묻지 않는다. 결제 확인을 끌 수 없던 2026-12-29의 규칙을 대신한다.
- **제한:** 제품이 스스로 만든 차단은 조회·검색·로그인 같은 일상 작업을 막지 않게 줄인다. 새 확인이나 거절을 늘리지 않는다. 페어링 인증, 제품 데이터 보호, 덮어쓰기·삭제 방지는 그대로다.
- **잇기:** 끝난 답변을 플레이북·예약·감시로 바로 만들고, 멈춘 자동화는 대화에서 고쳐 플레이북에 되돌린다. 비밀번호·인증번호·카드 정보는 어느 경로에서도 저장하지 않는다.
