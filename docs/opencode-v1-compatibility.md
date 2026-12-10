# OpenCode v1 호환성

기준: WSL 설치본 **opencode 1.18.29**(`~/.opencode/bin/opencode`)를 `opencode serve --pure`로 띄워
`GET /doc`에서 받은 OpenAPI 3.1 명세([reference/opencode-1.18.29-openapi.json](./reference/opencode-1.18.29-openapi.json)),
2026-10-11 확인. 공개 최신 문서·v2 예제는 최종 계약이 아니다.

## 1.19.3 비교 (2026-10-18)

WSL 설치본이 **1.19.3**으로 자동 갱신되어 같은 방식(격리 설정, `opencode serve`, `GET /doc`)으로 명세를 받았다([reference/opencode-1.19.3-openapi.json](./reference/opencode-1.19.3-openapi.json)). `node tests/agent/compare-openapi.mjs`로 1.18.29와 비교한 결과다.

- **v1 연산(`/api/*` 밖):** 추가·삭제·정의 변경 모두 0개.
- **컴포넌트 스키마:** 추가·삭제 0개. 변경은 `Config`·`ProviderConfig` 두 개다. 모델별 `reasoning_options` 필드가 늘었고, `autoupdate` 설명이 "자동 설치하지 않고 알림만"으로 바뀌었다. 둘 다 opencode.json 설정 스키마이고, 이 제품은 격리 테스트 설정만 쓴다.
- **헬스 체크:** `{"healthy":true,"version":"1.19.3"}`.
- **실제 검사:** 실제 WSL 패널 검사(`opencode-panel.windows.mjs --wsl`, 1.19.3)의 12개 시나리오를 통과했다. 검사는 런타임 버전이 비교를 마친 목록(`1.18.29`, `1.19.3`)에 있을 때만 진행한다.

1.18.29 명세는 계속 기준 문서다. 제품은 1.x 버전이면 받아들이고, 버전별 분기는 두지 않는다.

## 1.19.6 비교와 추가 실측 (2026-12-10)

격리 환경의 실제 **1.19.6**에서 `GET /doc`을 받아 저장된 1.19.3 명세와 비교했다. 키 순서를 맞추면 내용이 같다. 아래는 가짜 공급자와 기록용 MCP 서버로 확인한 동작이다.

- **MCP 클라이언트:** `initialize`에 `2025-11-25`를 보낸다. `tools/call`의 `_meta`에는 `progressToken`만 있고 세션 ID는 없다. `tools/list_changed`를 받으면 목록을 다시 읽는다. 사용자 확인(elicitation)은 지원하지 않는다(`-32601`). `outputSchema`가 있으면 `structuredContent`를 대조해 불일치는 `-32602`, 스키마만 있고 값이 없으면 `-32600`으로 거절한다. `structuredContent` 자체는 모델에 전달하지 않는다.
- **커맨드·스킬 파일:** 프로젝트 `.opencode/`, `$XDG_CONFIG_HOME/opencode/`, `$OPENCODE_CONFIG_DIR`, `~/.opencode/`를 읽는다. `/command`는 스킬도 `source:"skill"`로 함께 준다. 실행 중 추가한 파일은 3분이 지나도, 새 세션을 만들어도 보이지 않았고 `POST /instance/dispose` 뒤에 보였다. 이 호출은 `/event` 스트림을 닫는다(`/global/event`는 유지).
- **셸:** `POST /session/{id}/shell {"agent","command"}`은 모델 호출 없이 프로젝트 폴더에서 실행하고 결과를 메시지로 돌려준다. `bash: ask` 설정에서도 실행됐다. 파일 쓰기 경로는 없다.
- **프로젝트:** `GET /project` 항목은 `{id, worktree, vcs, time, sandboxes}`. `?directory=` 또는 `x-opencode-directory` 헤더로 세션을 그 폴더에 만들고 거른다. git이 아닌 폴더는 `{id:"global", worktree:"/"}`가 된다.
- **MCP 상태:** `GET /mcp` → `{name:{status, error?}}`. `POST /mcp/{name}/connect`는 연결된 서버도 다시 띄우고, 죽은 프로세스를 되살린다. 프로세스가 죽으면 `failed`로 남는다. 이벤트는 `mcp.tools.changed {server}`뿐이며 연결·해제에는 이벤트가 없다.
- **VCS:** `GET /vcs?directory=` → `{branch, default_branch}`. 브랜치를 바꿔도 `vcs.branch.updated`가 오지 않았고 `/instance/dispose` 전까지 이전 값이 남았다.
- 측정 중 서버 전체가 77–110초 멈추는 일이 네 번 있었다(로그에 "background dependency install failed"). 이 측정에서는 원인을 확인하지 못했고, 첫 시작 정지는 아래 절에서 따로 측정했다.

### 첫 시작 응답 정지 (1.19.6 실측, 2026-12-11)

비어 있는 설정 폴더로 1.19.x를 처음 시작하면 시작 약 8초 뒤부터 약 75초 동안 서버가 HTTP 요청에 응답하지 않는다. 이 동안 주 스레드가 CPU를 약 100% 쓰고 로그에는 오류나 경고가 남지 않으며, 끝나면 저절로 정상으로 돌아온다. 1.19.6에서 측정했고 1.19.5에서도 같은 증상을 확인했다. 원인은 OpenCode가 프로세스 안에서 `@opencode-ai/plugin`과 그 의존성을 설정 폴더에 npm으로 설치하는 작업이다. 설치 중에 설정 폴더에 `node_modules`가 생기고 npm 레지스트리로 나가는 연결이 열려 있었다. 스택 추적이 아니라 이 관찰과 `node_modules`가 있을 때 정지가 없는 대조로 추정한 것이다. `node_modules`가 이미 있는 설정 폴더로 다시 시작하면 정지하지 않았고, `node_modules`와 npm 캐시를 지우면 다시 정지했다. `OPENCODE_DISABLE_LSP_DOWNLOAD`, `OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_DISABLE_MODELS_FETCH`, `OPENCODE_DISABLE_DEFAULT_PLUGINS`는 어느 것도 정지를 없애지 못했다. 격리된 임시 환경에서 측정했고 사용자의 전역 OpenCode 설정은 건드리지 않았다.

이 제품에서는 새 설정 폴더로 OpenCode를 처음 시작할 때 1분이 넘게 응답이 없는 것처럼 보일 수 있다. 이후 시작은 정상이다. OpenCode 쪽 동작이므로 제품은 이를 우회하지 않는다.

## 확인된 서버 특성

| 항목 | 확인 결과 | 방법 |
|---|---|---|
| 헬스 체크 | `GET /global/health` → `{"healthy":true,"version":"1.18.29"}` | 실제 호출 |
| 인증 | `OPENCODE_SERVER_PASSWORD` 설정 시 미인증 401, Basic `opencode:<password>` 200 | 실제 호출 |
| 명세의 securitySchemes | 비어 있음(인증은 명세에 표현되지 않음) | OpenAPI |
| CORS | `chrome-extension://` Origin preflight는 204지만 `Access-Control-Allow-Origin` 없음 | 실제 호출. 확장은 host permission 기반 요청 또는 `--cors <origin>` 필요 — M3 실제 확장 UI에서 합성 v1 서버와 직접 요청 확인 |
| 작업 디렉터리 | 대부분 경로가 `directory`, `workspace` query 파라미터를 받음 | OpenAPI |
| 경로 체계 | non-`/api` v1 경로와 `/api/*` v2 경로가 함께 존재 | OpenAPI. **v1만 사용** |
| 기본 바인딩 | `--hostname` 기본 `127.0.0.1`, `--port` 기본 0(임의) | `opencode serve --help` |
| 이벤트 | `GET /event`(인스턴스), `GET /global/event`(전역), `text/event-stream`, Event 변형 89종 | OpenAPI |

## MCP 도구 호출의 세션 정보 (WSL 1.19.5 실측, 2026-11-19)

격리한 설정(임시 `XDG_CONFIG_HOME`·`XDG_DATA_HOME`)과 기록용 MCP 서버, `openai/gpt-6-luna`로 확인했다. 사용자 전역 설정은 바꾸지 않았다.

- `tools/call`에는 세션 정보가 없다. `params._meta`는 `progressToken`뿐이다. 한 OpenCode 인스턴스의 여러 세션이 같은 MCP 프로세스를 함께 쓴다.
- 세션을 중단(`POST /session/:id/abort`)하면 진행 중인 MCP 호출에 `notifications/cancelled`가 온다. Bridge MCP 프록시는 이 취소를 받아 아직 보내지 않은 호출을 실행하지 않는다(`client.rs` 취소 테스트).
- 설정 폴더의 `plugins/`에 둔 플러그인의 `tool.execute.before`에서 `output.args`에 값을 더하면 MCP 서버가 그 인자를 받는다. 두 세션이 동시에 호출해도 각 호출에 자기 `sessionID`가 붙었다.
- `OPENCODE_CONFIG_DIR`의 `plugins/` 플러그인은 사용자 설정 폴더의 플러그인과 함께 로드된다. `OPENCODE_CONFIG_CONTENT`의 `plugin`에 `file://` 경로를 넣으면 서버가 첫 요청에 응답하지 않았다(원인 미확인, 이 방식은 쓰지 않는다).

## 기능별 v1 경로

| 기능 | v1 경로 | 상태 |
|---|---|---|
| 상태 | `GET /global/health` | 확인됨 |
| 세션 목록·검색 | `GET /session?directory&search&limit&roots&start` | 실제 API 확인 |
| 세션 생성 | `POST /session` (`parentID,title,agent,model{id,providerID,variant},permission`) | 실제 API 확인 |
| 세션 조회·수정·삭제 | `GET/PATCH/DELETE /session/{id}` | 실제 API 확인 |
| 세션 상태 | `GET /session/status` → `idle` / `busy` / `retry` | 실제 API 확인 |
| 메시지 전송 | `POST /session/{id}/message`(동기), `POST /session/{id}/prompt_async` | noReply 실제 API 및 UI 합성 검증. body: `parts`, `model{providerID,modelID}`, `agent`, `variant`, `tools` |
| 메시지 조회 | `GET /session/{id}/message`, `GET /session/{id}/message/{mid}` | 실제 API 확인 |
| 중단 | `POST /session/{id}/abort` | 실제 API 확인 |
| 분기·압축 | `POST /session/{id}/fork`, `POST /session/{id}/summarize` | fork 실제 API, 압축 합성 UI·명세 검증 |
| revert·diff·todo | `/revert`, `/unrevert`, `GET /diff`, `GET /todo` | 실제 API 확인 |
| 커맨드 | `GET /command`, `POST /session/{id}/command` (`command`,`arguments`) | 목록 실제 API, 실행 합성 UI 검증 |
| 셸 | `POST /session/{id}/shell` | 명세·합성 UI 검증 |
| 에이전트 | `GET /agent` | 실제 API 확인 |
| 스킬 | `GET /skill` | 실제 API 확인 |
| 모델·provider | `GET /provider`, `GET /config/providers` | 실제 응답 확인. `/provider.connected`에 속한 provider의 모델을 표시 |
| MCP 상태 | `GET /mcp` | 실제 API 확인 |
| 질문 | `GET /question`, `POST /question/{rid}/reply` (`answers: string[][]`), `POST /question/{rid}/reject` | 목록·stale 404 실제 API, 대기 카드·응답 합성 UI 검증 |
| 권한 | `GET /permission`, `POST /permission/{rid}/reply` (`reply: once\|always\|reject`, `message?`) | 목록·stale 404 실제 API 확인, 응답 UI 합성 검증. 구 경로 `POST /session/{sid}/permissions/{pid}`도 존재 — 사용하지 않음 |
| 파일 참조 | `GET /find/file`, `GET /file`, `GET /file/content` | 실제 API 확인 |

## 사용하지 않는 경로

- `/api/*` (v2), `/tui/*`(TUI 제어), `/experimental/*`, `/sync/*`, `/session/{id}/share`(외부 공유는 범위 밖).

## SSE와 토큰 계약

- fetch 기반 Basic 인증 SSE를 사용한다. 재연결마다 세션·메시지·질문·권한을 다시 조회한다. 서버 replay/Last-Event-ID는 보장하지 않으며 의존하지 않는다.
- v1.18.29 `Session.getUsage`에서 input은 캐시를, output은 reasoning을 제외한다. 이 다섯 범주는 별도로 합산한다. `step-finish`가 있으면 단계 값을 사용하며 AssistantMessage의 마지막 단계 미러와 중복 합산하지 않는다.
- 최근 호출, 마지막 사용자 요청의 parentID별 합계, 세션 합계를 분리한다. 컨텍스트는 최신 일반 호출 토큰 합계의 **추정**이며 누적 사용량이 아니다. 압축 이후 새 일반 호출 전에는 정보 없음으로 표시한다. 모델 한도는 현재 선택 모델을 사용한다.

## 남은 외부 검증

- Windows/WSL 실제 Zen 모델 판단 흐름: 무료 모델 파일럿 모두 HTTP 403으로 도구 호출 전에 중단. API 명세 일치가 모델 실행 성공을 의미하지 않는다.

## Windows 네이티브 실측 (2026-10-11)

공식 GitHub v1.18.29의 `opencode-windows-x64.zip`을 사용자 개발 영역에 압축 해제했다.
ZIP SHA-256 `b32618aa3d1415f6e4f473aec248edef25759203fb707d7d968359d86d4a35ee`는 release asset digest와 일치했다.
실행 파일 SHA-256은 `88d2fa691b2d9e32fde6d1039382a850ddf96fe49cd41683c6375fe1dc8ec2a5`다.
PATH나 전역 설정을 변경하지 않았다.

Windows Node 24.18.1의 [검증 스크립트](../tests/agent/check-native.mjs)가 고유 임시 설정과
127.0.0.1의 임시 포트에서 실제 Windows 서버를 실행했다. `/global/health`는 healthy=true/version=1.18.29,
`/doc` 경로 162개와 HTTP 메서드·경로 조합 188개는 저장된 WSL 명세와 일치했다.
non-`/api/` 경로 111개, `/api/` 경로 51개이며 v2 API는 실행하지 않았다.
서버 프로세스 종료도 확인했다. 경로 집합 일치는 모든 경로의 동작 검증을 뜻하지 않는다.

Windows Chrome에서 WSL 서버의 `/global/health`도 읽을 수 있었다.
NAT localhostForwarding이 준비될 때까지 초기 연결 재시도가 필요했다.

## M3 실측과 UI 지원 (2026-10-11)

`tests/integration/opencode-v1-api.mjs`가 실제 Windows/WSL 1.18.29와 제품 클라이언트를 사용했다.
격리한 합성 provider의 요청 횟수는 두 환경 모두 **0회**다. 다음은 모델 호출 없는 실제 API 검증이다.

- Basic 401/200, health, provider/agent/command/skill, 빈 질문·권한 목록과 이미 처리된 ID의 404.
- 세션 생성·이름 변경·검색·삭제, 인증 SSE의 메시지 이벤트, noReply 동기·비동기 메시지 저장.
- UTF-8 텍스트·PNG를 data URL 파일 part로 전송하고 메시지 저장 확인. Windows 경로를 WSL에 전달하지 않는다.
- abort, fork, revert/unrevert, diff/todo/children, 서버 파일 검색·목록·본문.
- Windows `/find/file`은 존재하는 합성 파일에도 빈 결과를 반환했다. 제품은 `/file` 디렉터리 목록으로 보완한다.
- noReply 동기 `/message`는 명세의 AssistantMessage와 달리 UserMessage를 반환했다. 일반 UI 전송은 `/prompt_async`의 204 후 SSE/조회로 처리한다.
- fork는 선택한 메시지 **이전**까지 복사하며 새 root 세션을 만든다. 선택 메시지가 사용자 입력이면 분기한 작성창에 다시 채운다.

다음 UI 기능은 명세·동일 버전 소스와 합성 HTTP/SSE/Chrome 테스트로 검증했다.
실제 모델이 생성하는 질문·권한·커맨드·shell·압축 결과의 종합 시연은 사용자 테스트로 남긴다.

| 기능 | 구현과 경계 |
|---|---|
| 세션 | 검색·열기·생성·이름·삭제·분기·하위 세션·현재 디렉터리·상태 |
| 모델/에이전트 | `/provider.connected`에 속한 서버 모델만 노출, 검색·즐겨찾기·variant, 변경은 다음 요청부터 적용 |
| 메시지 | Markdown/코드/복사·도구 카드·오류·todo/diff·첨부 결과 열기/저장, HTML 실행 없음 |
| 질문/권한 | 다중 질문·복수/직접 답변·reject, once/always/reject, 처리 전 pending 재확인과 404 재동기화. always는 기존 OpenCode가 제시한 기억 범위이며 영구 전면 허용으로 표시하지 않음 |
| 참조/명령 | @파일/에이전트/현재탭/선택영역, /UI 명령과 서버 command 분리, command의 source로 skill/MCP prompt 구별, 서버 skill 본문은 문맥으로 첨부 |
| 작업 | 응답 중단·Bridge gate·실제 도구 결과에 근거한 operation/세션 연결, 압축·revert/unrevert·diff·shell |
| 내보내기 | 대화 JSON/Markdown, 표 CSV/Markdown, 로컬 파일·이미지는 typed data URL, server file 결과는 API로 읽기 |
| 환경 | Windows/WSL/외부 origin 프로필, 자동 ensure, 모델/API/MCP/Extension 진단, CLI attach 안내 |

TUI 전용 단축키, 대화형 터미널, 외부 편집기·OS 대화상자는 CLI로 넘긴다.
서버 플러그인의 도구·훅은 기존 서버가 실행하며 별도 플러그인/스킬 실행 엔진은 없다.
revert는 OpenCode 대화·파일 변경용이며 이미 제출한 웹사이트 작업을 되돌리지 않는다.


## 실제 생성 스트림 계약 확인 (2026-10-11)

[스트림 통합 검사](../tests/integration/opencode-v1-stream.mjs)는 실제 설치된 1.18.29에 로컬 합성 OpenAI 호환 provider만 연결했다. noReply 검사와 달리 실제 서버의 생성 경로를 실행했으며, 각 실행은 **합성 provider 요청 1회 / 실제 LLM 호출 0회**다. 임시 설정으로 provider·모델·plugin·도구를 제한하고 원래 사용자 세션과 전역 설정을 사용하지 않았다.

실측 legacy `/event`는 고유 `id`와 `{type, properties}`를 전달했다. assistant 생성에는 `message.updated`, `message.part.updated`, `message.part.delta`, `session.status`, `session.idle`이 관찰됐다. text delta의 필드는 `sessionID`, `messageID`, `partID`, `field`, `delta`다. 완료는 assistant의 `info.time.completed`와 세션 idle 상태로 확인했다. 이벤트 ID에 의한 제품 중복 제거로 실제 chunk가 사라지는 현상은 이 측정에서 없었다.

`session.updated`의 `properties.info.id`는 **세션 ID**이므로 message ID로 사용하면 안 된다. 이 이벤트를 일반 message placeholder 경로에 넣으면 빈 assistant가 하나 더 만들어진다. 제품 reducer는 message 이벤트 유형을 먼저 제한하고, `session.idle`도 별도로 처리한다.

수정 후 Linux는 첫 텍스트/완료 **1246/2144ms**, 실제 Windows는 **1525/2749ms**였으며 Stop이나 수동 resync 없이 서버와 reducer 모두 assistant 1개였다. 이는 제품 HTTP/SSE 클라이언트와 상태 처리 검증이며 실제 Chrome 화면·React hook 전체 또는 사용자에게 발생한 지연의 원인 확인은 아니다. 실행 방법과 출력 범위는 [테스트 문서](./testing.md#실제-opencode-생성--sse--제품-상태-검증)를 따른다.

## 세션 목록 경계

v1 `GET /session`의 `roots=true`는 `parent_id IS NULL`인 최상위 세션만 반환한다. `start`는 `time_updated >= start` 조건이며 오래된 페이지를 가져오는 cursor가 아니다. 기본 정렬은 수정 시각 내림차순, 기본 limit은 100이다. 사용하지 않는 global 목록의 별도 cursor를 `/session`에 그대로 적용하지 않는다. 근거는 고정 버전의 [Session.listByProject 구현](https://github.com/anomalyco/opencode/blob/v1.18.29/packages/opencode/src/session/session.ts#L985)이다.
