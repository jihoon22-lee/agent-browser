# OpenCode v2 호환성

기준: WSL 설치본 **opencode v2.4.5**(`~/.opencode/bin/opencode`)를 격리된 임시 `XDG_*` 환경에서 `opencode serve`로 기동해 `GET /openapi.json`에서 받은 OpenAPI 3.1 명세([reference/opencode-2.4.5-openapi.json](./reference/opencode-2.4.5-openapi.json)), 2026-12-06 확인.

기존 OpenCode v1(1.18.29~1.19.x) 호환성은 [opencode-v1-compatibility.md](./opencode-v1-compatibility.md)를 그대로 유지하며, AgentBrowser는 런타임 버전과 API 프로브 결과에 따라 v1/v2 어댑터를 자동 선택한다.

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
