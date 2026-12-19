# OpenCode v2 호환성

기준: WSL 설치본 **opencode v2.4.5**(`~/.opencode/bin/opencode`)를 격리된 임시 `XDG_*` 환경에서 `opencode serve`로 기동해 `GET /openapi.json`에서 받은 OpenAPI 3.1 명세([reference/opencode-2.4.5-openapi.json](./reference/opencode-2.4.5-openapi.json)), 2026-12-06 확인.

기존 OpenCode v1(1.18.29~1.19.x) 호환성은 [opencode-v1-compatibility.md](./opencode-v1-compatibility.md)를 그대로 유지하며, AgentBrowser는 런타임 버전과 API 프로브 결과에 따라 v1/v2 어댑터를 자동 선택한다.

## 2.5.1과 2.6.3의 Windows·WSL 대조 (2026-12-19)

두 버전을 각각 Windows와 WSL의 격리된 설정으로 실행했다. 버전별로 두 운영 체제의 `GET /openapi.json` 결과가 JSON 값 기준으로 같았고, 2.5.1은 [기존 명세](reference/opencode-2.5.1-openapi.json)와 일치했다.

- 2.5.1의 171개 경로·212개 연산에서 2.6.3의 175개 경로·217개 연산으로 늘었다. 제거된 연산은 없다. 세션 자산 조회, 예약 작업 변경, 음성 생성·전사 및 임시 작업 위치 생성 연산이 추가됐다.
- `GET /api/event`의 선택 인수 `types`에서 `session.asset.added`·`session.asset.updated`·`session.asset.removed`가 추가됐다. 기존 이벤트 형식은 목록에 남아 있다. `V2Event`의 선택지는 107개에서 110개로 늘었다. 전체 스키마는 626개에서 647개로 늘었다.
- [실제 API 검사](../tests/integration/opencode-v2-api.mjs)에서 각 조합의 인증, 비활성 모델 제외, 세션 생성·검색·이름 변경·삭제, 이벤트 수신과 파일 조회를 확인했다. [스트림 검사](../tests/integration/opencode-v2-stream.mjs)에서 로컬 합성 응답이 끝나기 전에 첫 한글 조각이 패널 상태에 반영됐고 최종 텍스트가 서버에 저장된 응답과 일치했다. 외부 모델 호출은 없었다. 새 연산 자체의 동작은 검사하지 않았다.

## 확인된 서버 특성 (v2.4.5 실측)

| 항목 | 확인 결과 | 비고 |
|---|---|---|
| `--version` 출력 | `opencode v2.4.5` | v1의 `1.18.29`와 달리 `opencode v` 접두사 포함 |
| `serve` 플래그 | `--hostname`, `--port`, `--cors`, `--service`, `--stdio` | `--pure` 제거됨(전달 시 exit 1) |
| CLI 연결 명령 | `opencode --server <url> [<directory>]` | v1의 `opencode attach` 제거됨 |
| 헬스·서버 정보 | `GET /api/info` → `{"version":"2.4.5","pid":...,"urls":[...],"paths":{...},"capabilities":{...}}` | `/global/health`·`/doc` 등 non-`/api/*` 경로는 웹 SPA HTML(`200 text/html`) 반환 |
| OpenAPI 명세 | `GET /openapi.json` (544,431 bytes, 166 경로, 593 스키마, 106 `V2Event`) | 인증 필요 |
| 인증 | `OPENCODE_SERVER_PASSWORD` 미설정 시에도 랜덤 비밀번호를 생성·출력하고 `/api/*`·`/openapi.json`에 Basic Auth(`opencode:<pw>`) 강제. Bearer는 401 | `OPENCODE_SERVER_PASSWORD` 지정 시 해당 비밀번호 사용 |
| CORS | `--cors chrome-extension://<id>` → OPTIONS 204 + `access-control-allow-origin` 반환 | 정상 동작 |
| 위치 쿼리 | `location[directory]=/abs/path` (OpenAPI `deepObject`) | 평문 `location=/path` 또는 JSON 문자열은 HTTP 400 |
| 응답 래퍼 | 대부분 `{ location?, data, cursor? }` 형식 | `/api/mcp`는 `{ location, data: Mcp.Server[] }` 배열 |
| MCP 설정 | 정식: `mcp.servers.<name>` + `disabled: false` (`environment`, `timeout`, `codemode`, `pool` 지원) | v1 형식 `mcp.<name>` + `enabled: true`도 `OPENCODE_CONFIG_CONTENT`에서 자동 변환됨. Location 부팅 후 비동기(1~2초) 초기화 |
| 이벤트 스트림 | `GET /api/event?types=...` (`text/event-stream`), `: heartbeat`, 연결 시 `server.connected` | 봉투: `{ id, created?, type, location?, durable?: { aggregateID, seq, version }, metadata?, data }` |
| 내구성 세션 로그 | `GET /api/experimental/session/{id}/log?after=<seq>&follow=true` | `durable.seq` 기반 무손실 재생·구독(기능 감지 후 사용, 미지원 시 `/api/event`+재조회 폴백) |

## CLI 실행·Code Mode·권한 (2.4.5·2.5.1 실측, 2026-12-10)

격리 `XDG_*`·HOME과 로컬 가짜 OpenAI 호환 서버로 확인했다. 모델에 보낸 요청 본문을 직접 읽어 도구 목록과 시스템 프롬프트를 비교했다.

| 항목 | 확인 결과 |
|---|---|
| `run`·`debug`·`api` | `--help`에 따르면 기본은 백그라운드 서비스 연결이다(플래그 없이 실행해 확인하지는 않았다). 격리 실행은 전역 플래그 `--standalone`(내부 `serve --stdio` 자식)을 써야 한다. `models`에는 `--verbose`가 없고, `api GET /api/model`은 카탈로그가 비동기로 채워져 단발 호출에서 `[]`다. 가격은 `serve` 후 `/api/model`을 폴링해 읽는다(`cost`는 tier 배열, 도구 능력은 `capabilities.tools`). |
| 모델 지정 | 설정의 `model`을 그대로 쓴다(`-m` 생략 가능). `agents.<id>.system`은 기본 하네스 프롬프트를 대체하지만 `<env>`(작업 폴더·작업 루트·TMPDIR 경로)와 `# Your Model`(공급자 ID·모델 ID·이름)은 항상 붙는다. |
| Code Mode | `mcp.servers.<name>.codemode` 기본값은 켜짐. 켜지면 모델에 `execute` 하나만 노출되고 MCP 도구는 `tools.<server>.<tool>`로 호출한다. `execute`가 권한으로 막히면 경고 없이 네이티브 도구(`<server>_<tool>`)로 되돌아간다. Code Mode가 켜진 서버의 도구를 모델이 직접 부르면 `<tool-repair>` 안내를 앞에 붙여 `execute`로 실행한다. 꺼진 서버의 네이티브 호출은 그대로 실행된다. |
| Code Mode 이벤트 | `tool_use`의 `part.tool`은 `execute`, 입력은 `{code}`, 중첩 호출은 `state.metadata.metadata.toolCalls[]`(`tool: "browser.browser_tabs"`, `status: completed\|error\|interrupted`, `input`)에 남는다. 호출별 결과는 없고 출력은 스크립트 반환값뿐이다. MCP `isError`는 `error`가 된다. v2 `part.id`는 공급자 호출 ID, `part.partID`가 파트 ID다. |
| 권한 | `permissions`는 `{action, resource, effect}` 목록이고 마지막 일치 규칙이 이긴다. `[{*,*,deny}, {browser_*,*,allow}]`이면 요청의 도구 목록이 브라우저 MCP 도구뿐이다(`shell`·`read`·`write`는 "No tool named"). Code Mode에서는 `execute` 허용이 추가로 필요하며 `execute` 안의 `fetch`는 `webfetch` 권한으로 거부된다. 기본 에이전트 규칙 뒤에 내장 `browser:*:deny`·`skill:browser:deny`가 붙는다. 명시적 허용 규칙만으로 비대화형 실행이 되므로 `--auto`는 필요 없다. |
| 정책 | `policies`의 `provider.use` resource는 공급자 ID다(`provider/*` 형식은 라우팅 실패). `mcp.use`는 서버 이름. `integration.use` 거부는 사용자 정의 공급자까지 막는다. `tool.use`의 resource 형식은 확인하지 못했다. |
| 이름 충돌 | MCP 서버 이름이 `browser`이면 Code Mode 카탈로그가 그 네임스페이스를 OpenCode 데스크톱 앱 내장 브라우저 설명(`browser.tabs.open({ url })` 등)으로 소개한다. 도구 수(17)와 MCP instructions는 AgentBrowser 것이다. |

## 기능별 v2 경로 매핑

| 기능 | v2 경로 | 비고 |
|---|---|---|
| 상태·버전 | `GET /api/info`, `GET /openapi.json` | JSON Content-Type 검증 필수 |
| 위치·프로젝트 | `GET /api/location`, `GET /api/project` | `location[directory]` |
| 세션 목록·하위 | `GET /api/session?limit&order&search&parentID&archived&directory&cursor` | `{ data, cursor: { previous, next } }`. 목록은 `parentID=null`(문자열)로 루트 세션만 받는다. 필터 없이는 하위 세션이 페이지를 채운다(2.4.5 실측: 루트 2·하위 3, `limit=2`에서 하위 1건 포함) |
| 세션 생성·조회·수정·삭제 | `POST /api/session`, `GET/PATCH/DELETE /api/session/{id}` | 생성 body에 `location: { directory }`, `PATCH`에 `archived` |
| 활성 세션 | `GET /api/session/active` | `{ data: { [id]: { type: "running" } } }`, 없으면 idle |
| 메시지 전송 | `POST /api/session/{id}/prompt` | `{ id?, text, files?, agents?, skills?, metadata?, delivery?: "steer"\|"queue", resume? }` (`additionalProperties: false`) |
| 모델·에이전트 전환 | `POST /api/session/{id}/model`, `POST /api/session/{id}/agent` | 세션 단위 전환(프롬프트 body에서 분리) |
| 지시문·합성 메시지 | `PUT/DELETE /api/experimental/session/{id}/instructions/entries/{key}`, `POST /api/session/{id}/synthetic` | `instructions/entries` 우선, 미지원 시 `synthetic(resume: false)` 폴백 |
| 메시지·컨텍스트 | `GET /api/session/{id}/message`, `GET /api/session/{id}/context` | `Session.Message.Info` 판별 유니온(`user\|assistant\|synthetic\|system\|skill\|shell\|compaction\|...`) |
| 인박스 대기열 | `GET /api/session/{id}/inbox`, `PATCH/DELETE /api/session/{id}/inbox/{inboxID}` | 실행 중 `steer`/`queue` 관리 |
| 중단·백그라운드 | `POST /api/session/{id}/interrupt?resume=...`, `POST /api/session/{id}/background` | v1 `/abort` 대체 + 블로킹 도구 백그라운드화 |
| 분기·압축 | `POST /api/session/{id}/fork`, `POST /api/session/{id}/compact` | `fork` body `{ before? }`, `compact` body `{ id?, delivery? }` |
| 되돌리기 | `POST /api/session/{id}/revert/stage`, `POST /revert/commit`, `DELETE /revert` | 3단계 스테이징 되돌리기 |
| Diff·VCS | `GET /api/session/{id}/diff`, `GET /api/vcs`, `GET /api/vcs/status`, `GET /api/vcs/diff` | 턴 단위 diff + Git 브랜치·상태 |
| 커맨드·스킬·셸 | `GET /api/command`, `POST /api/session/{id}/command`, `GET /api/skill`, `POST /api/experimental/session/{id}/skill`, `POST /api/session/{id}/shell` | 스킬 1급 활성화 지원. `session.shell.started`·`session.shell.ended` 이벤트는 `data: { sessionID, shell: { id, status, command, exit, ... } }`이고 종료 이벤트에만 `data.output: { output, cursor, size, truncated }`가 붙는다. 메시지 ID는 없다(2.4.5 실측) |
| 모델·프로바이더 | `GET /api/provider`, `GET /api/model`, `GET /api/model/default` | `Model.Capabilities`: `tools`, `input: string[]`, `output: string[]`, `variants: Model.Variant[]` |
| MCP 상태 | `GET /api/mcp` | `{ location, data: Mcp.Server[] }` |
| 폼(구 질문) | `GET /api/form`, `GET/POST /api/session/{id}/form`, `POST /form/{fid}/reply`, `DELETE /form/{fid}` | v1 `/question` 제거 → 6종 필드 + `when` 조건부 분기 |
| 권한 | `GET /api/permission/request`, `POST /api/session/{id}/permission/{rid}/reply` (`{ decision, message? }`), `GET/PATCH/DELETE /api/permission/saved` | 저장된 권한 조회/삭제 신설 |
| 파일 참조 | `GET /api/fs/find`, `GET /api/fs/list`, `GET /api/fs/read/*` | 바이너리 스트리밍 + Range/ETag |
| 백그라운드 작업·아티팩트·예산 | `GET /api/experimental/job`, `POST /api/experimental/job/{id}/cancel`, `GET /api/experimental/artifacts`, `GET /api/experimental/usage/limits` | 기능 감지 후 선택 활성화 |

## v1 대비 제거·변경 주의 사항

- **Todo API 부재:** v2 OpenAPI에 `/todo` 경로와 `todo.updated` 이벤트가 없다. v2 세션에서는 `LiveActivityDock` 하단을 인박스 대기열(`Inbox`)과 백그라운드 작업(`Job`)으로 대체한다.
- **`POST /prompt`의 `system` 필드 제거:** 브라우저 요청 지시문(`requestId`, 작업 탭, 첨부, vision/debugger 플래그)과 A2UI 가이드는 `instructions/entries/{key}`(기능 감지) 또는 `POST /synthetic (resume: false)`로 전달한다.
- **MCP 초기화 지연:** location 최초 요청 직후 `/api/mcp`가 빈 배열 `[]` 또는 `pending`을 반환할 수 있으므로 Bridge 준비 루프에서 `connected`까지 대기한다.
- **카탈로그 비동기 초기화:** 새 location 최초 요청 직후 `/api/provider`·`/api/model`이 빈 배열 `[]`을 반환한 뒤 약 1초 후 `provider.updated`·`model.updated`·`agent.updated`·`command.updated` 이벤트와 함께 채워진다. Extension은 해당 이벤트를 수신해 카탈로그를 자동 갱신한다.
- **MCP `notifications/progress` 실측 결과:** `opencode v2.4.5` MCP 클라이언트는 아직 MCP `notifications/progress`를 `session.tool.progress`로 전달하지 않으며, `session.tool.progress`는 OpenCode 내장 도구(셸·코드모드·하위 작업 등)가 `metadata`를 담아 방출한다. 따라서 Bridge MCP에 미사용 진행 알림을 추가하지 않고, Extension `LiveActivityDock`·`ToolCard`는 `session.tool.progress`를 범용 렌더링한다.

## 2.5.1 비교와 추가 실측 (2026-12-10)

격리한 임시 `XDG_*`·`OPENCODE_CONFIG` 환경에서 실제 **2.4.5**와 **2.5.1** 바이너리를 띄워 확인했다. 모델 요청은 받아 적기만 하는 가짜 공급자로 보냈고(도구 호출 스모크 1회만 사용자 허용 모델), 사용자 전역 설정은 읽기만 했다. 2.5.1 명세는 [reference/opencode-2.5.1-openapi.json](./reference/opencode-2.5.1-openapi.json)에 있다.

### 명세 차이 (2.4.5 → 2.5.1)

- 제거된 경로는 없다. 추가 7개: `GET /api/session/{id}/context/usage`·`context/raw`, `POST /api/experimental/mcp/{server}/app/resource`·`app/call`, `GET|PUT|DELETE /api/experimental/secret`.
- 스키마: `Automation.Info`에 `running`, `Automation.Target` 하위 에이전트 형식에 `model`, `Mcp.RemoteConfigEncoded`에 `identity`, `Provider.Info`에 `experimental.identity`, `/api/event`에 `env_secret.updated`.
- 세션·메시지 목록(`limit`/`order`/`cursor`/`type`)·권한·폼·프로젝트·VCS·커맨드·스킬·파일 경로는 그대로다.

### MCP 클라이언트로서의 동작 (기록용 stdio MCP 서버로 확인, 두 버전 동일)

| 항목 | 결과 |
|---|---|
| 호출 세션 | 모든 `tools/call`의 `_meta["ai.opencode/sessionID"]`에 호출한 세션 ID가 온다. Code Mode 켬/끔, 두 프로토콜 세대 모두. 하위 에이전트 호출은 하위 세션 ID이고, 상위는 `GET /api/session/{id}`의 `parentID`다. |
| 프로토콜 세대 | 서버별 `protocol: "auto"`(기본)는 `server/discover`를 먼저 보내고, 응답하면 `initialize` 없이 2026-07-28 방식으로 계속한다(`subscriptions/listen`, 요청마다 `_meta`의 `io.modelcontextprotocol/protocolVersion`·`clientCapabilities`). `-32601`이면 `initialize 2025-11-25`로 내려간다. `"legacy"`·`"2026-07-28"`로 고정할 수 있다. |
| Code Mode | 서버별 `codemode` 기본은 켬이다. 모델에는 도구 정의 대신 `- <server> (N tools, none shown)`만 가고, 모델이 `search`로 찾아 `execute` 안의 JS에서 `tools.<server>.<tool>(…)`로 부른다. `codemode: false`면 도구가 `<server>_<tool>` 이름으로 그대로 노출된다. |
| 도구 메타데이터 | `title`·annotations는 모델에 가지 않는다. `outputSchema`는 Code Mode `search` 결과의 TS 반환 타입으로만 쓰인다. |
| 결과 | 텍스트는 텍스트로, 이미지는 모든 모드에서 사용자 메시지 첨부로 전달된다. `structuredContent`는 일반 모드에서 버려지고 Code Mode에서는 텍스트 대신 JS 값이 된다. 없으면 `outputSchema`가 없는 도구의 `{`·`[`로 시작하는 텍스트는 JSON으로 읽어 객체가 되고, 그 밖의 텍스트는 문자열이다(2.5.1 `mcp-tool.ts`, 2026-12-11 가짜 모델로 확인). `outputSchema` 대조 검증은 하지 않는다. |
| `tools/list_changed` | 받으면 3–200ms 안에 목록을 다시 읽고 다음 모델 요청에 반영한다. Code Mode에서는 `<system-update>` 사용자 메시지가 추가된다. |
| 사용자 확인(elicitation) | 폼·URL 모두 지원한다고 알린다. 폼은 `form.created` 이벤트로 오며 `data.form = {id, sessionID:"global", title, metadata:{kind:"mcp-elicitation", server, message}, fields}`다. `sessionID`가 실제 세션이 아니라 `"global"`이므로 `GET /api/form`에 보이고 `/api/session/{id}/form`에는 없다. 응답은 `POST /api/session/global/form/{fid}/reply {"answer":{…}}`(204), 취소는 `DELETE`다. 모르는 키는 400. 응답이 없으면 기본 150초 넘게 기다리고, 서버별 `timeout.execution`이 있으면 호출만 시간 초과되고 폼은 남는다. 2026-07-28 세대에서는 `inputResponses`와 `requestState`를 실어 `tools/call`을 다시 보낸다. |
| 설정 키 | `mcp.servers.<name>.{codemode, protocol, timeout:{startup, catalog, execution}}`(ms), 권한은 `permissions:[{action, resource, effect}]`. |

### 사용자 확인 후 다시 호출하는 형태 (2.4.5·2.5.1 실측, 2026-12-10)

기록용 MCP 서버가 2026-07-28 세대 첫 호출에 `resultType:"input_required"`(폼 요청 `inputRequests.confirm`: 필수 boolean `confirm`, `requestState`)를 돌려준 결과다. 두 버전과 Code Mode 켬/끔이 같다.

- 첫 호출의 `_meta`: `io.modelcontextprotocol/protocolVersion: "2026-07-28"`, `clientCapabilities.elicitation: {form:{}, url:{}}`, `ai.opencode/sessionID`.
- 폼은 `form.created`로 오고, 응답하면 `form.replied {id, sessionID:"global", answer}`, 취소하면 `form.cancelled {id, sessionID:"global"}`가 온다. 세 이벤트 모두 MCP 서버를 실행한 인스턴스의 `location.directory`를 싣는다.
- 다시 보내는 `tools/call`은 이름·`arguments`·세션 ID가 첫 호출과 같고, `requestState`를 그대로 돌려주며, `inputResponses.confirm`은 다음과 같다.

| 사용자 동작 | `inputResponses.confirm` |
|---|---|
| `{"confirm":true}`로 응답 | `{"action":"accept","content":{"confirm":true}}` |
| `{"confirm":false}`로 응답 | `{"action":"accept","content":{"confirm":false}}` |
| 취소(`DELETE`) | `{"action":"cancel"}` |

- `opencode run --standalone`(`--auto` 유무 무관)은 폼을 띄우지 않고 "Cancelled a request for input this run cannot answer"를 출력한 뒤 곧바로 `{"action":"cancel"}`로 다시 호출한다. 멈추거나 자동으로 수락하지 않는다.
- 폼이 열린 채 세션을 중단하면(`POST /api/session/{id}/interrupt`, 200) `form.cancelled`가 오고 `GET /api/form`에서 사라진다. 도구는 다시 호출되지 않는다(2.4.5·2.5.1, 2026-12-11).

### HTTP API (두 버전 동일)

- **메시지 페이지:** `GET /api/session/{id}/message?limit=&order=asc|desc&cursor=&type=`. 기본 `limit` 50·`order=desc`, `limit`은 1–200(201 이상 400). 응답 `{data, cursor:{previous, next}}`. `cursor`는 `order`와 함께 보낼 수 없다(400 `InvalidCursorError`). 최신부터 `cursor.next`를 따라가면 과거로 간다. 마지막 실제 페이지도 `next`가 null이 아니며, 그다음 빈 페이지에서 두 커서가 null이 된다. `previous`는 그 뒤에 생긴 메시지를 준다. 390건 세션을 8페이지로 빠짐없이 순회했다.
- **세션 집계:** `Session.Info`의 `cost`, `tokens:{input, output, reasoning, cache:{read, write}}`는 턴 전체 합계다.
- **커맨드·스킬 파일:** 프로젝트 `.opencode/{command,commands}/*.md`, `.opencode/{skill,skills}/<name>/SKILL.md`를 읽는다. 새 파일은 약 1초 안에 `command.updated`·`skill.updated`(`data:{}`)와 함께 목록에 나타난다. `~/.opencode/`는 읽지 않는다. `POST /api/location/reload`(204)는 대기 중인 권한·폼을 취소한다.
- **파일 쓰기:** `POST /api/experimental/fs/write?location[directory]=D&path=rel/x`, 본문은 `Content-Type: application/octet-stream`(다른 형식은 415). 상위 폴더를 만들고 `{data:{path}}`를 준다. 명세상 위치 밖 경로를 막지 않는다.
- **셸:** `POST /api/session/{id}/shell {"command"}`(204)은 모델 호출 없이 세션 폴더에서 실행하고 `type:"shell"` 메시지를 남긴다. `shell: ask` 권한의 영향을 받지 않는다.
- **프로젝트:** 프로젝트 ID는 저장소의 최초 커밋 해시다. `GET /api/project` 항목은 `{id, canonical, vcs, time, sandboxes}`. 세션 생성 위치는 본문 `{"location":{"directory":D}}`만 유효하고(쿼리·헤더는 조용히 무시), 목록은 `?directory=`(정확히 일치)·`?project=`로 거른다.
- **MCP 상태:** `GET /api/mcp` → `data:[{name, status:{status, error?}}]`, 값은 `connected`·`pending`·`disabled`·`failed`·`needs_auth`. `POST /api/experimental/mcp/{name}/connect|disconnect`(204, 모르는 이름 404). 연결된 서버에 `connect`를 부르면 프로세스를 다시 띄운다. 프로세스가 죽으면 `failed`로 남고 스스로 다시 띄우지 않는다. 이벤트는 `mcp.status.changed {server}`.
- **VCS:** `GET /api/vcs` → `{provider, branch:{current, default}}`(첫 호출은 비어 있고 약 3초 안에 채워짐). 브랜치 전환 뒤 약 10ms 안에 `vcs.branch.updated {branch}`가 온다.
- **자동화(`/api/experimental/automation`):** 만들기 본문은 `{name, sessionID, trigger:{type:"every", every:"1 minute"} | {type:"cron", cron, tz} | {type:"at", at, tz?}, action:{type:"prompt", prompt, to?:{session} | {subagent}}}`. `every`는 1분 이상이어야 한다. `to`가 없으면 `sessionID` 세션에 이어 붙이고, `to.subagent`는 실행마다 `ses_aut_<자동화 ID>_<횟수>` 하위 세션을 만든다. 클라이언트가 붙어 있지 않아도 실행되며 서버를 다시 시작해도 유지된다. 실행 중 생긴 권한 요청은 20분 넘게 대기 상태로 남았고 자동화 기록에는 드러나지 않는다. 자동화 전용 이벤트는 없다. `pause`·`resume`·`run`·`DELETE`, 목록 `?sessionID=`.
- **지연 채움:** `/api/mcp`·`/api/skill`·`/api/command`·`/api/vcs`는 시작 직후 첫 호출에 빈 값을 줄 수 있다.

미확인: 자동화의 `event` 트리거와 `code` 동작, `PATCH /api/experimental/config`, 비용 집계(가짜 모델은 가격이 없다).

## Code Mode와 `browser` 서버 (2.4.5·2.5.1 실측, 2026-12-10)

v2는 MCP 서버마다 Code Mode가 기본으로 켜져 있다. 이때 모델은 서버의 도구 대신 `execute` 도구 하나를 받고, 도구 목록은 시스템 프롬프트의 `## Code Mode tools` 목록으로 받는다. 요청 본문을 기록하는 가짜 모델로 실측한 결과는 다음과 같다.

- 서버 이름이 `browser`이면 그 목록 줄에 OpenCode 데스크톱 앱의 내장 브라우저 설명이 붙는다: `- browser (13 tools, none shown) // Browse the web and show workspace files to the person, in the browser of their OpenCode desktop app. browser.tabs.open({ url }) …`. 이 설명은 AgentBrowser 도구와 맞지 않는다. 같은 설정에서 이름만 `agentbrowser`로 바꾸면 이 설명이 붙지 않는다.
- Code Mode에서는 도구 스키마가 보이지 않는다(`none shown`). 모델은 `search`로 서명을 찾은 뒤 `tools["browser"][...]`로 호출해야 한다. 서버 설정에는 이 설명을 바꿀 필드가 없다(`Mcp.LocalConfigEncoded`: `type`·`command`·`cwd`·`environment`·`disabled`·`codemode`·`timeout`·`protocol`·`pool`).
- `codemode: false`이면 도구가 `browser_browser_*` 이름의 일반 도구로, 설명·스키마와 함께 전달된다. 내장 브라우저 설명과 Code Mode 목록은 나오지 않고, 서버의 MCP instructions는 그대로 전달된다.

**결정.** AgentBrowser가 쓰는 v2 설정에서는 `browser` 서버를 `codemode: false`로 둔다. 관리 실행 환경의 설정 overlay와 설치 프로그램의 v2 등록 항목이 여기에 해당한다. v1에는 Code Mode가 없으므로 v1과 v2에서 모델이 받는 도구 설명·스키마가 같아진다. 같은 목표 시나리오의 실제 모델 실행에서도 Code Mode를 끈 실행만 모든 검사를 통과했다. 사용자가 직접 등록하는 서버라면 `codemode: false`를 넣는 것을 권장한다.

## Code Mode 설정 (Bridge가 시작한 v2 런타임, 2026-12-11)

위 결정은 기본값으로 유지한다. 확장 **설정 → 코드 모드**(Bridge 상수 `CODE_MODE_DEFAULT = false`, 값은 Bridge 설정 파일에 저장)를 켜면 Bridge가 **다음에 시작하는** v2 런타임을 Code Mode로 띄운다.

**이전 Code Mode 사용이 맞지 않던 점.** 서버 이름 `browser`에는 데스크톱 앱 내장 브라우저 설명이 붙는다. 도구 서명이 보이지 않아(`none shown`) 모델이 `search`부터 해야 한다. `isError` 결과는 스크립트 안에서 예외(ToolFailure)가 되어 남은 단계가 실패 원인 없이 끊긴다. 페이지는 `data.snapshot.frames[]` 안에 프레임별로 들어 있어 스크립트에서 다루기 어렵다.

**바꾼 것.**

- **설정 overlay:** v2이고 설정이 켜져 있으면 `mcp.servers.agentbrowser`(`codemode: true`, 같은 명령, 같은 환경 + `AGENT_BROWSER_CODEMODE=1`, WSL은 `WSLENV`에 `AGENT_BROWSER_CODEMODE/w` 추가)를 등록한다. 사용자 설정의 `browser` 항목과 두 서버가 함께 뜨는 것을 막으려고 `browser`는 `disabled: true`인 **완전한 항목**으로 덮는다. 부분 항목 `{disabled: true}`는 무시됐다(실측). 그래서 `/api/mcp`에 꺼진 `browser` 줄이 보인다. 꺼져 있거나 v1이면 overlay는 이전과 바이트 단위로 같다(테스트로 고정).
- **이름 의존:** 런타임 기록에 시작할 때 쓴 서버 키(`mcpServer`, 기본 `browser`)를 남기고, 준비 확인(`/api/mcp` 연결 상태)·진단의 MCP 확인·WSL 설정 경로 확인이 그 키를 쓴다. 확장은 확인 폼의 서버 이름에 `agentbrowser`도 받고, 닫기·대화상자 수락이 `execute` 안에서 실행 중일 때도 확인을 그 대화에 묶는다.
- **`browser-bridge mcp` (`AGENT_BROWSER_CODEMODE=1`):** MCP `instructions`로 Code Mode 안내를 보낸다. 안내는 `tools.rs`의 현재 노출 도구 스키마에서 만들어(숨긴 도구 제외) 서명이 어긋나지 않는다. 모든 설정을 켰을 때 3,497자, 끈 경우 3,048자(테스트 한도 3,500자). `isError`를 보내지 않고 실패도 `{ok:false, error}` 값으로 돌려준다. `structuredContent`는 쓰지 않는다(위 결과 규칙으로 JSON 텍스트가 이미 객체가 된다). 결과에 딸린 snapshot은 `page`(`url·title·tabId·snapshotId·text·elements`, 이어 읽기 `more`, 일치 없는 `queryMatched:false`)로 바뀌고, 크기 한도는 `page`를 먼저 빼는 방식으로 유지된다. 변경 목록(`since`) snapshot은 평탄화하지 않는다. 환경 변수가 없으면 응답은 이전과 같다.
- **확인 폼:** 2.5.1의 elicitation 처리기는 연결 단위로 등록되므로 `execute` 중에도 폼이 뜬다. 폼을 못 받는 클라이언트는 이전처럼 `input_required`를 받고, 거절은 `ok:false` 값으로 돌아온다(stdio 테스트). 폼이 열린 동안의 `execute` 시간 한도 동작은 확인하지 않았다.
- **사이드 패널:** `execute` 파트는 "코드 실행" 카드로, 그 아래에 `state.metadata.toolCalls`(또는 `metadata.metadata.toolCalls`)의 중첩 호출을 일반 도구 카드로 보인다. 실행 중에는 "코드 실행 중"과 현재 브라우저 동작을 상태 표시줄에 보인다. 중첩 호출은 결과가 오지 않으므로 카드에는 입력과 상태만 있다.

**범위.** Bridge가 시작한 런타임에만 적용된다. 설치 프로그램이 등록하는 v2 항목과 사용자가 직접 띄운 서버는 이전처럼 `browser`/`codemode: false`이다. 패널은 중첩 attach 결과를 받지 못하므로, Bridge가 상태의 operation에 싣는 `sessionId`(그 작업을 만든 세션)로 대화와 operation을 연결한다.
