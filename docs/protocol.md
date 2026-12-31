# 내부 RPC 프로토콜 (v1)

Bridge(`browser-bridge`), Chrome Extension, MCP 프록시가 WebSocket(`ws://127.0.0.1:4317`)으로 주고받는
JSON 메시지 규약이다. 계약의 원장은 `protocol/` 디렉터리이며 Rust와 TypeScript 양쪽이 같은 fixture로 테스트한다.

| 파일 | 내용 |
|---|---|
| `protocol/schema/envelope.schema.json` | 봉투 JSON Schema |
| `protocol/schema/error-codes.json` | 오류 코드 목록(양쪽 구현의 순서까지 같아야 함) |
| `protocol/fixtures/*.json` | 요청·응답·이벤트 예제. `res-unknown-version.json`은 거부되어야 하는 입력 |
| `protocol/auth-vectors.json` | 합성 토큰으로 독립 계산한 HMAC 벡터. Rust와 WebCrypto에서 같은 결과를 검증 |

## 봉투

버전은 정수 `v: 1`. 알 수 없는 버전은 `PROTOCOL_VERSION_UNSUPPORTED` 응답 후 연결을 닫는다.

```json
{"v":1,"type":"req","id":"req-…","method":"browser.click","params":{}}
{"v":1,"type":"res","id":"req-…","ok":true,"result":{}}
{"v":1,"type":"res","id":"req-…","ok":false,"error":{"code":"STALE_ELEMENT","message":"…","retry":"never","details":{}}}
{"v":1,"type":"evt","event":"status.changed","data":{}}
```

## 연결과 역할

| 경로 | 역할 | Origin | 첫 메시지 |
|---|---|---|---|
| `/extension` | Extension | `chrome-extension://<id>` 필수 | `auth.hello` |
| `/mcp-proxy` | Mcp | 헤더가 있으면 거부 | `auth.hello` |

페어링 토큰은 URL에 넣지 않고, 인증(`auth.hello`·`auth.prove`) 메시지에도 싣지 않는다. 토큰이 WebSocket
메시지에 실리는 경우는 아래 "페어링 코드로 토큰 받기"의 `pair.request` 성공 응답 하나뿐이다. 봉투 `v: 1` 안에서 별도
`authVersion: 1`인 HMAC-SHA256 상호 인증을 사용한다. 인증 전에 일반 메서드를 보내면
`AUTH_REQUIRED`로 응답하고 연결을 닫는다.

1. 클라이언트 → `auth.hello`: `{authVersion:1, role, clientId, clientNonce, clientVersion, repair:false, browserName?}`. 확장은 선택 필드 `browserName`(`"chrome" | "edge" | "chromium"`)을 보고한다. 관리 런타임이 띄운 MCP 프록시는 선택 필드 `runtimeId`(기동마다 새로 만드는 `AGENT_BROWSER_RUNTIME_ID`, 64자 이하 영숫자·하이픈)와 `cwd`(프록시의 현재 폴더)를 함께 보낸다. 인증 transcript에는 포함하지 않으며 아래 "패널 요청 자동 결합"에만 쓴다.
   `clientNonce`는 새 연결마다 만드는 64자리 소문자 hex이고, `clientId`는 비어 있지 않은 256바이트 이하 문자열이다.
2. 서버 → hello 성공 응답: `{authVersion:1, serverName:"agent-browser", serverNonce, serverProof}`.
   `serverNonce`도 연결마다 새로 만드는 64자리 소문자 hex다. 이 응답만으로 연결을 인증하거나
   Extension ID를 페어링하지 않는다.
3. 클라이언트는 토큰으로 `serverProof`를 검증한 뒤에만 `auth.prove`를 보낸다:
   `{authVersion:1, proof:clientProof}`. 증명이 틀리면 `AUTH_FAILED`로 닫으며 토큰이나 클라이언트 증명을 보내지 않는다.
4. 서버는 클라이언트 증명을 검증한 뒤 페어링·등록을 수행하고, prove 성공 응답에
   `{authVersion:1, serverName, serverVersion, bridgeVersion, protocolVersion, connectionId, selected, clientId}`를 보낸다.
   Extension은 이 응답 뒤부터 브라우저 명령을 처리하며, `bridgeVersion`이 확장 버전과 다르면 기본 제어를 유지한 채 패널 상단에 새로고침 안내 배너를 표시한다.

증명은 토큰 문자열의 **UTF-8 바이트를 키**로 사용하는 HMAC-SHA256의 64자리 소문자 hex다.
토큰이 hex처럼 보여도 디코딩하지 않는다. 입력은 아래 배열을 공백 없는 JSON으로 직렬화한 UTF-8 바이트다.
Rust `serde_json`과 JavaScript `JSON.stringify`가 같은 값을 생성한다. `repair`는 boolean이다.

```text
["agent-browser-auth-v1", side, role, clientId, clientNonce, serverNonce, repair]
```

`side`는 서버 증명에 `"server"`, 클라이언트 증명에 `"client"`를 사용한다. 두 방향의 증명을
분리하고 역할·클라이언트 ID·두 nonce·재페어링 의도를 묶어 반사 공격과 다른 연결의 증명 재사용을 거부한다.
Rust는 HMAC 라이브러리의 상수 시간 검증을, Extension은 WebCrypto의 `verify`를 사용한다.
서버는 TCP 연결 뒤 WebSocket 업그레이드, hello, prove를 각각 5초 이내에 받아야 하고(넘기면 연결을 닫는다), 인증 완료 전 메시지는 16 KiB로 제한한다. Extension은 소켓 연결부터 prove 승인까지 총 10초를 제한한다.

이전 `params.token` 방식이나 지원하지 않는 `authVersion`은 `AUTH_FAILED`로 거부한다.
Bridge와 Extension을 함께 업데이트해야 하며 기존 페어링 토큰 자체는 계속 사용할 수 있다.
포트 진단 probe는 토큰 없는 hello 응답의 `serverName`만 읽는다. 이 문자열은 진단용 식별 정보이며
서버 인증의 근거가 아니다. 실제 MCP와 Extension 연결은 항상 양방향 증명을 완료해야 한다.
이 규약은 로컬 연결의 상대방 인증이며 메시지 암호화 기능은 제공하지 않는다.

## 역할별 허용 메서드

| 방향 | 메서드 |
|---|---|
| Extension → serve | `heartbeat`, `status.get`, `confirmation.pending`, `request.begin`, `request.end`, `operation.abort`, `operation.pause`, `operation.resume`, `browser.use`, `profile.discover`, `profile.list`, `profile.save`, `profile.updateMetadata`, `profile.delete`, `runtime.ensure`, `runtime.status`, `runtime.stop`, `doctor.run`, `settings.get`, `settings.set`, 아래 `agent.*` 명시 목록, 자동화 관리 메서드(`playbook.*`, `sitenote.*`, `schedule.*`, `watch.*`, `inbox.*`, `audit.*`, `handoff.*`, `batch.*`) |
| Mcp → serve | `tool.call`, `tool.cancel`, `status.get`, `pairing.open` (자동화 관리 메서드는 모두 `FORBIDDEN_METHOD`로 거부) |
| serve → Extension | `browser.*` 명령(`browser.click` 등), `status.changed` 및 `automation.event` 이벤트 |
| 인증 전 Extension → serve | `pair.request`(첫 메시지로만, 아래 참고) |
| 그 밖 | `FORBIDDEN_METHOD` |

MCP 역할의 `status.get`은 Extension의 것과 결과가 다르다. 설치 프로그램과 진단이 쓰는 `{pairedExtensionId, extensionSeen, browsers, serverVersion}`를 돌려주며, `extensionSeen`은 최근 15초 안에 `pair.request`를 보낸 Extension ID다. 작업·타임라인은 포함하지 않는다.

### 페어링 코드로 토큰 받기

설치 프로그램은 토큰으로 인증한 MCP 역할 연결에서 `pairing.open {extensionId, seconds?}`(32자 Extension ID, 10–300초, 기본 120초)를 호출해 6자리 `code`를 받아 화면에 보여 준다. 창은 하나만 열리며 새로 열면 이전 창을 대체한다.

아직 토큰이 없는 Extension은 `/extension` 연결의 첫 메시지로 `auth.hello` 대신 `pair.request {clientId, code?}`를 보낸다(서버는 `code`만 본다). 응답 뒤 서버가 연결을 닫는다.
- `code`가 없으면 "Extension이 로드됨"만 알리는 요청이다. `AUTH_REQUIRED`이며 토큰을 주지 않는다.
- 열린 창이 없거나 만료됐거나 Origin의 Extension ID가 창의 것과 다르면 `AUTH_REQUIRED`다.
- 코드가 틀리면 `AUTH_FAILED`이고, 한 창에서 5번 틀리면 창을 닫는다.
- 코드가 맞으면 창을 닫고(1회용) `{token}`으로 **기존** 페어링 토큰을 돌려준다. 새 토큰을 만들지 않는다. Extension은 이 토큰으로 다시 연결해 일반 상호 인증을 거친다.

Origin은 로컬의 다른 프로그램이 꾸밀 수 있으므로 화면에 표시된 코드를 사용자가 직접 입력하는 것이 토큰 전달의 근거다.

MCP 연결은 동일한 토큰으로 인증했더라도 프로필과 런타임 관리 메서드를 호출할 수 없다. Extension SW는 확장 내부 페이지에서 온 관리 요청만 전달한다. 관리 작업은 연결의 브라우저 응답 처리를 막지 않도록 비동기로 실행된다.

`browser.use {clientId}`의 성공 결과는 `{selected, persisted}`다. 선택은 바로 적용되며, 설정 파일에 저장하지 못하면 `persisted:false`와 사유 `persistError`를 함께 돌려준다. 이 경우 선택은 Bridge를 다시 시작하면 사라진다.

## 확장 전용 자동화 관리 요청 (0.12.2)

확장 내부 페이지의 관리 요청에 적용한다. 브라우저 MCP 도구 목록은 유지한다. 요약이나 페이지 인수를 생략하면 기존 전체 응답을 돌려준다.

- `batch.list`·`batch.create`·`batch.control`의 `summary: true`는 행과 원본 열을 제외하고 `total`, `succeeded`, `failed`, `paused`, `needsReview`, `currentRow`, `revision` 등을 반환한다. `batch.get`의 0부터 시작하는 `offset`과 1~100 사이의 `limit`은 해당 구간의 행과 열 이름을 포함한다. `only: "trouble"`을 더하면 실패·인계·확인 필요 행만 세어 그 안에서 `offset`을 적용한다. 행의 `index`는 언제나 전체 배치 기준이다.
- `batch.runNext`의 `delta: true`는 배치 요약, `done`, 진행된 행이 있으면 `rowIndex`와 `row`의 상태·시도 횟수·오류·감사 ID를 반환한다. 행의 `values`는 다시 보내지 않는다. 화면은 현재 표시 중인 배치 ID와 `revision`을 비교해 늦게 도착한 변경분을 버린다. 다른 작업이 브라우저를 쓰거나 시각이 된 예약·감시가 기다리면 행을 시작하지 않고 2초까지 기다린 뒤 `done: false`와 `busy: true`를 반환한다. 이때 행은 `pending` 그대로이고 시도 횟수도 늘지 않으며, 화면은 기다린다고 표시하고 다시 요청한다.
- 행은 작업 페이지가 `batch.runNext`를 하나씩 요청해 실행한다. 진행 중인 요청이 없고 마지막 요청이 끝난 지 10초가 지나면 탭이 충돌했거나 Chrome이 꺼진 것으로 보고 15초 주기의 점검에서 `batch.changed`를 한 번 보낸다. 그때부터, 그리고 Bridge를 다시 시작한 뒤에는 `batch.list`와 `batch.get`이 저장된 `running` 대신 `paused`를 반환한다. 저장한 상태는 그대로여서 잠들었던 페이지가 다시 요청하면 `resume` 없이 이어지고 `running`으로 돌아간다.
- `columnMap`에 열을 지정한 입력값은 셀이 비어 있으면 빈 값으로 실행한다. 빈 문자열을 지정한 입력값은 같은 이름의 열이 있어도 플레이북의 기본값을 쓴다. `columnMap`에 없는 입력값은 같은 이름의 열을 쓴다.
- 실행 직전에 행의 `running`을 진행 파일에 기록하고 동기화한다. 브라우저가 입력 중단·복구 필요·대화상자 대기를 보고하면 플레이북과 감사에는 `execution_unknown`, 행에는 `needs_review`를 기록한다. 중단된 실행을 복구할 때 `needs_review`로 전환한다. `batch.control`의 `reviewSkip`·`reviewRetry`는 `rowIndex`에 지정한 행 하나에만 적용한다. `retryFailed`는 `failed`만 대상으로 한다. `cancelled`는 종료 상태다.
- `handoff.resume`은 저장된 인계 `id`만 받는다. 실행 전에 재개 상태를 기록한다. 배치는 저장된 작업에서 플레이북·행·인계 ID를 확인한 뒤 해당 작업의 `allowUnattendedWrite`를 읽는다. 예약과 감시에서 시작한 실행은 인계에 남은 `owner {kind, id, run}`의 지금 설정을 읽으므로, 기다리는 동안 허용을 거두면 거둔 대로 이어진다. 다른 작업에 전파하지 않는다. `handoff.resolve`의 `review: true`는 추가 동작 없이 인계를 종료하고 배치 행을 `needs_review`로 옮긴다. 재개한 실행을 사용자가 멈췄을 때 이미 처리한 동작이 있으면(`CANCELLED`, `details.changed: true`) 인계도 끝난다.
- 실행은 클릭으로 열린 탭에서 이어지고, 다음 대상이 없으면 그 실행의 다른 탭에서도 찾는다. 탭이 둘 이상이면 인계의 `tabs`에 처음 탭부터 적어 재개할 때 함께 연결한다. 끝나면 예약·감시는 실행이 연 탭을 모두, 배치는 처음 탭을 뺀 나머지를 닫는다. 인계의 `resumeVariables`에는 앞 단계가 읽은 `steps.*` 값도 디스크에 남기며, 목록과 이벤트에는 싣지 않는다.
- 다른 작업이 브라우저를 쓰고 있어 시작하지 못한 실행은 `BROWSER_BUSY`와 `details.occupied: true`로 끝나며 아무 동작도 하지 않은 상태다. Bridge가 직접 시작하는 실행에는 `operation.abort` 뒤 30초 동안의 attach 제한을 적용하지 않는다.
- **v0.14.1**에서 Bridge는 클릭·키 입력 전 최신 스냅샷으로 요소를 찾고 내부 읽기 명령 `browser.replayCheck`로 노드 식별자·실제 위험 분류·클릭 확인 설정을 조회한다. 인증이 필요하고 플레이북에 그 화면의 로그인 단계나 값이 없으면 `approveStep: false`로 인계한다. 인증 안내 문구나 현재 URL의 결제 관련 단어만으로 인계하지 않는다. 인증 후에도 활성 입력란이 남아 있으면 기존 인계를 유지한다.
- 승인이 필요한 동작은 `paused_handoff`로 반환한다. 브라우저·탭·문서·플레이북 버전·단계와 `targetId`가 다시 일치해야 한다. 요소 식별자는 해당 문서의 실제 노드와 폼·행·목적지에 묶인다. `repeatOffset`은 `repeatNext`에서 다음 클릭과 조회를 구분한다. `manual`과 `closeTabOnDone`은 실행 방식과 자동 생성 탭 정리 여부를 보존한다. 누락된 새 필드는 미지정 또는 거짓으로 읽는다. 이전 승인에 대상 식별자가 없으면 새 요소에 적용하지 않는다.
- `replayTargetId`와 `replayApproved`는 Bridge가 내부 명령 한 건에만 전달한다. 모델이 공개 도구 인수로 지정할 수 없다. 승인이 끝났거나 대상을 더는 검증할 수 없으면 인계를 종료한다. 처리 여부가 불확실하면 재실행하지 않는다. 취소·삭제된 배치의 인계도 함께 종료한다. 완료 후 자동 생성 탭을 닫지 못하면 사유를 `summary`에, 탭을 `tabId`에 남긴다.
- 녹화·저장·치환·감사는 `protocol/sensitive-fields.json`의 필드명 판정을 공유한다. `tokens`는 낱말 단위, `phrases`는 공백과 기호를 뺀 이름에서 찾고, `neutral`의 말(`암호화`)은 찾기 전에 이름에서 뺀다. `protocol/action-risk.json`의 동작 분류와 기존 플레이북의 명시적 `highRisk`를 함께 사용한다. 버튼 이름의 판정은 확장(`action-risk.ts`)과 Bridge(`action_label.rs`)가 같은 낱말 목록과 같은 사례(`tests/fixtures/approval-cases.json`)를 쓴다. 기존 주의 표시는 자동 해제하지 않는다.
- `schedule.list`의 `includePlaybooks: true`는 플레이북 선택용 `choices`에 ID와 이름만 추가한다. 예약 상태 `dispatched`는 지시 전달, `partial_failure`는 후속 단계 실패, `execution_unknown`은 확인이 필요한 실행, `cancelled`는 사용자가 멈춘 실행이다. 감시의 `watch.reportChange`는 기준 화면에서 파생한 `eventId`로 같은 변경 보고의 중복 실행을 막는다.
- 예약은 예정 시각에 Chrome이 연결되어 있지 않았을 때만 놓친 것으로 보고 `missedPolicy`를 따른다. 연결되어 있었지만 다른 작업 때문에 시작하지 못한 예약은 차례가 되면 실행한다. 같은 이유로 바로 처리하지 못한 페이지 변화는 먼저 알리고 감시의 `pendingChange`에 남겨 두었다가 처리한다. 새 변화가 오면 마지막 것만 처리한다.
- `dedicatedSessionId`가 가리키는 대화의 실행 환경은 `dedicatedProfileId`에 남긴다. 고른 환경이 달라졌거나 대화가 없으면 새 대화를 만든다. 알림 항목, `schedule.ran` 이벤트, `schedule.runNow`의 결과는 `sessionId`와 함께 `profileId`를 담는다.
- `inbox.list`의 `summary: true`는 미열람 항목 수 `unread`와 미해결 인계 수 `pending`을 반환한다. 인계를 알리는 항목(`handoffId`)은 `pending`으로만 센다. `audit.list`의 `summary: true`는 실행별 메타데이터와 `stepCount`, `playbookId`, `batchId`, 400바이트까지 자른 `summary`를 반환한다. 단계와 썸네일은 `audit.get`에서 읽는다. 실행 기록이 저장될 때마다 `automation.event`의 `audit.saved`(`id`, `playbookId`, `status`)를 보낸다.
- `playbook.save`가 기존 플레이북의 내용을 바꾸면 직전 내용을 `playbook.applyPatch`와 같은 위치에 보관한다. 시각만 다른 저장은 보관하지 않는다.
- `playbook.importSkill`은 `{playbook, renamed}`를 반환한다. 같은 ID의 플레이북이 이미 있으면 덮어쓰지 않고 새 ID로 저장하며, 이때 `renamed`가 `true`다. `playbook.delete`는 그 플레이북을 쓰는 예약과 끝나지 않은 배치를 먼저 멈추고, 감시에서는 연결된 플레이북과 후속 지시를 지운다. 단계가 없는 플레이북의 `playbook.run`은 거부하며 화면은 그 내용을 대화에 맡긴다.
- 플레이북의 로그인 단계(비밀번호를 입력하고 보내는 단계 묶음)는 무인 실행에서도 승인 없이 실행한다. 이미 로그인된 화면이면 건너뛰고 감사에 `optional_skip`으로 남긴다. 값이 없거나 로그인이 거절되면 `login_redirect`로 인계하고, 사용자가 로그인한 뒤 재개하면 로그인 단계 다음부터 이어진다. 비밀번호는 플레이북의 시작 주소·URL 패턴과 같은 사이트이거나 실행이 스스로 이동한 화면에만 입력한다. 페이지가 연 새 탭에서는 플레이북의 사이트이거나 그 탭을 연 페이지와 같은 사이트일 때 입력하고, 아니면 `login_redirect`로 인계한다.
- 실행은 다음 동작 전에 내부 읽기 명령 `browser.hitlCheck {tabId, expectedUrl}`로 화면을 확인한다. 응답은 `{tabId, url, documentId, signal, signedIn}`이고 빈 탭과 Chrome 자체 화면은 `signal: null`이다. 문서가 바뀌는 중이거나 응답이 늦으면 15초까지 기다린다. 스스로 통과하는 보안 확인에는 4초, 단계의 대상이 나타나는 데는 6초를 준다.
- 멈춘 예약·감시 실행의 결과는 재개 뒤의 결과와 함께 원래 작업에 기록하고, 알림·후속 지시·후속 플레이북도 그때 한 번 실행한다. 감사에 남기는 화면은 `browser.screenshot {record: true}`로 받는다. 작업 탭의 화면을 줄인 WebP이며 190,000바이트를 넘지 않는다.
- 페이지가 응답하지 않으면 확장은 오류 세부 정보에 `reason`과 `waitedMs`를 기록한다. 읽기와 이미 전달된 쓰기의 결과가 불확실한 경우를 구분하며, 후자는 자동 재시도하지 않는다.
- **(0.14.0)** `playbook.applyPatch`는 AI 자가복구로 검증된 단일 단계 교체를 원자적으로 적용하고 직전 3개 리비전을 `data/playbooks/.revisions/<id>/`에 보관한다. `playbook.rollback`은 최신 또는 지정 리비전으로 되돌린다. 두 메서드 모두 `Role::Extension` 전용이다.
- **(0.14.0)** `status.get`·`status.changed`는 연결된 브라우저의 `browserName`(`chrome|edge|chromium`)과 연결 중인 외부 MCP 클라이언트의 `mcpClients` 목록을 포함하며, MCP 서버는 `browser_batch`·`browser_wait`·`browser_extract` 장시간 호출에서 클라이언트가 `progressToken`을 제공하면 `notifications/progress`를 전송한다.

## MCP 요청 취소

MCP `notifications/cancelled`의 요청별 토큰은 mutex 대기·연결·전송·응답 대기를 중단한다.
전송 후에는 `tool.cancel`의 `{requestId: 원래 tool.call의 RPC ID}`를 같은 인증 연결로 보낸다.
serve는 해당 연결의 요청 future만 정리하며, registry는 그 요청의 `browser.cancel`을 원래 Extension으로 보낸다.
연결과 다른 요청, 기존 operation은 유지된다. 이미 전달된 쓰기는 실행 여부가 불명확할 수 있으므로 자동 재실행하지 않는다.
취소와 성공 응답이 교차한 attach만 그 요청이 새로 만든 operation을 닫는다. 교체된 operation은 닫지 않는다.

## 프로필 관리

아래는 일반 `req` 봉투의 `method`와 `params`다. 성공 결과는 `res.result`에 담긴다. 프로필과 실행 상태의 파일 형식은 Bridge 내부 저장 형식이며 RPC 봉투 버전과 별도로 관리한다.

| 메서드 | params | 성공 result |
|---|---|---|
| `profile.discover` | `{harness,kind,distribution?,user?}` | Windows 또는 명시한 WSL 배포판에서 해당 CLI 경로 목록 `{executables:string[]}`. 사용자가 검색을 눌렀을 때만 요청한다. 후보를 실행하거나 설정을 저장하지 않는다. |
| `profile.list` | `{}` | `{profiles:[프로필 요약...], defaultProfileId}` |
| `profile.save` | `{profile:프로필, makeDefault?:boolean}` | `{profile:프로필 요약}` |
| `profile.updateMetadata` | `{profileId:string, name:string, makeDefault?:boolean}` | 기존 프로필에서 이름을 바꾸고 `true`일 때 기본 지정. `{profile:프로필 요약}` |
| `profile.delete` | `{profileId:string}` | `{deleted:true}` |

프로필은 `id`, `name`, `kind`, `directory`가 필수다. `id`는 영문·숫자·`_`·`-`로 된 1–64자이며 `kind`는 `windows`, `wsl`, `external` 중 하나다.

| 필드 | 의미 |
|---|---|
| `harness` | `opencode`(생략 시 기본), `pi`, `omp`. 외부 서버는 OpenCode 전용 |
| `executable` | 관리 Windows/WSL 하네스의 절대 경로. Windows는 `.cmd`·`.bat` 런처도 지원 |
| `distribution`, `user` | WSL 배포판과 선택적 사용자. WSL은 배포판을 명시 |
| `directory` | 서버에 전달할 작업 경로. 관리 프로필은 해당 OS의 절대 경로 |
| `env` | 관리 프로세스에 전달할 환경변수 객체. 소유권·서버 인증·WSLENV 예약 키는 거부 |
| `port` | 관리 OpenCode 포트 1–65535. 생략하면 자동 선택 |
| `baseUrl` | 외부 OpenCode의 HTTP(S) origin. 원격 HTTP와 URL 내 인증정보는 거부 |
| `username`, `password` | 외부 서버의 선택적 Basic 인증정보 |

목록과 저장 응답은 `password`, `env` 값을 제외하고 `hasPassword`, `envKeys`로 저장 여부를 나타낸다. 기존 프로필 저장 시 `password` 또는 `env`를 생략하면 해당 저장값을 유지한다. 실행 설정을 수정하는 `profile.save`는 관리 런타임을 먼저 중지해야 한다. 확장 전용 `profile.updateMetadata`는 저장된 레코드에서 이름과 기본 지정만 갱신한다. 알 수 없는 필드와 존재하지 않는 ID를 거절한다. 비밀번호·환경변수·서버·워커·진행 중인 요청을 유지한다. 패널은 `profiles-changed`의 `metadataOnly: true`를 받으면 목록만 다시 읽는다. 프로필 삭제는 관리 런타임 종료에 성공한 뒤 저장된 프로필을 지우며 외부 서버를 종료하지 않는다.

## 런타임과 진단

| 메서드 | params | 동작 |
|---|---|---|
| `runtime.ensure` | `{profileId:string}` | 소유권·인증·버전별 API를 확인해 재사용하거나 관리 서버 시작. 외부 서버는 연결만 확인 |
| `runtime.status` | `{profileId:string, includeConnection?:boolean}` | 서버를 시작하지 않고 현재 상태 확인. 인증된 Extension이 includeConnection을 요청한 ready 응답만 HTTP 인증정보 포함 |
| `runtime.stop` | `{profileId:string}` | 소유권이 확인된 관리 서버만 종료. `{stopped:boolean}` 반환 |
| `doctor.run` | `{profileId?:string}` | 지정 프로필 또는 모든 프로필의 실행 파일·연결·MCP·모델 메타데이터 진단 |
| `settings.get` | `{}` | Bridge가 시작하는 런타임의 설정. `{codeMode, codeModeDefault, codeModeChosen}` |
| `settings.set` | `{codeMode:boolean\|null}` | 코드 모드 선택을 `runtime.json`에 저장(`null`은 Bridge 기본값으로 되돌림). 다음 런타임 시작부터 적용 |

런타임 결과의 공통 필드는 `profileId`, `directory`, `state`, `owned`다. `state`는 `ready`, `stopped`, `starting`, `error`이고 연결 가능하면 `baseUrl`, `version`, `attachCommand`가 추가된다. 관리 서버 실패에는 `error` 설명이 추가된다. `runtime.ensure`는 정상 RPC 응답(`ok:true`) 안에 `state:"error"`를 반환할 수 있으므로 호출자는 두 상태를 구분해야 한다.

`runtime.ensure`의 `ready` 결과에는 HTTP 클라이언트가 사용할 `username`, `password`가 포함될 수 있다. 이는 인증된 Extension에만 전달하며 URL·화면·로그·클립보드·브라우저 영구 저장에 넣지 않는다. `runtime.status` 기본 응답, 프로필 요약, 진단에는 비밀번호를 넣지 않는다. managed 서버의 HTTP health는 통과했으나 MCP가 실패하면 state:error/httpReady:true로 구분하고 doctor는 MCP 세부 진단을 계속한다. background 완료 확인은 `runtime.status {includeConnection:true}`로 실행 중 연결만 조회하며 인증정보는 메모리에서만 사용한다. `attachCommand`는 비밀번호 대신 Bridge의 `--home ... attach --profile ...` 호출을 표시한다. CLI는 저장된 인증정보를 자식 OpenCode의 환경변수로 전달한다.

관리 서버는 인증 없는 상태 조회가 401을 반환하고 인증된 조회와 필요한 API 경로 검증을 통과해야 한다. 상태와 API 명세는 `/api/info`와 `/openapi.json`에서 읽는다. 프로세스가 남아 있지만 리스너 소유권을 검증할 수 없으면 중복 서버를 시작하지 않고 오류를 반환한다. 관리 작업은 프로필별 프로세스 잠금으로 중복 실행을 막는다.

`runtime.stop`과 `profile.delete`는 관리 서버와 전용 WSL 프로세스의 종료 확인을 기다린다. WSL 중지 중 상태 조회가 15초를 넘기면 그 조회만 3초 한도로 한 번 더 시도한다. 종료 신호를 보내려면 소유권을 다시 확인해야 한다. 종료를 확인할 수 없으면 기록을 유지한다. 확장은 두 요청의 응답을 최대 60초 기다리며 시간 초과로 같은 요청을 다시 보내지 않는다.

`doctor.run` 결과는 `{ok:boolean, checks:[...]}`다. 각 check는 `id`, `status`(`ok`/`warning`/`error`), `message`와 필요하면 `profileId`를 가진다. `ok`는 오류가 없다는 뜻이며 경고까지 모두 해소되었다는 뜻은 아니다. 진단은 OpenCode 서버를 새로 시작하거나 모델 요청을 보내지 않는다. 모델 목록 조회와 추론 성공을 구분하며 `inferenceTested:false`를 표시한다.

제품 제거용 `runtime stop-all --json`과 복구용 `runtime start --profile`은 로컬 CLI 명령이며 WebSocket 메서드가 아니다. 전자는 `stoppedProfiles`, `skippedExternal`, `errors`를 출력하고 실패 항목이 있으면 비정상 종료한다. 설치 스크립트는 실제 중지된 프로필만 rollback 대상으로 사용한다.

## Pi·OMP 관리 연결 (v0.10.0)

OMP에는 각 세션의 `agentbrowser` 서버를 ACP로 전달한다. [OMP의 도구 그룹화](https://github.com/can1357/oh-my-pi/blob/v19.8.11/docs/mcp-config.md#large-servers-as-namespaces)로 개별 호출 이름이 사라지지 않도록 Bridge가 만드는 임시 설정에 `mcp.namespaceThreshold: 0`을 둔다. 사용자의 전역 설정과 도구 승인 정책은 변경하지 않는다.

`runtime.ensure`와 연결을 요청한 `runtime.status`는 Pi·OMP에 `profileId`, `harness`, `directory`, `version`, `state`, `owned`, 실행마다 새로 만든 `instance`를 반환한다. 서버 URL·HTTP 인증·OpenCode API 버전은 없다. 외부 서버나 HTTP 필드는 허용하지 않는다. 기존 OpenCode 프로필은 읽을 때 기본값을 적용하고 프로필 목록에는 종류를 표시한다.

아래 메서드는 인증된 Extension의 내부 화면만 부른다. 모든 요청에 `profileId`와 `instance`가 필요하다. 대화 대상은 이 프로필과 작업 폴더에서 Bridge가 발급한 `sessionId`로 지정한다. Native ID나 다른 프로그램에서 만든 대화 ID를 인수로 받지 않는다.

| 메서드 | 동작 |
|---|---|
| `agent.catalog` | 모델·추론 단계와 모드. 주소·키·헤더는 제외 |
| `agent.sessions`, `agent.create` | 최근 대화순 목록과 생성. 선택한 `title`·`model`·`agent`를 생성 시 적용 |
| `agent.rename`, `agent.remove` | `title` 변경, 목록에서 제거. 외부 원본을 삭제하지 않음 |
| `agent.select`, `agent.messages` | 모델·모드 변경, 현재 대화의 메시지와 도구 이력 조회 |
| `agent.send` | `requestId`·`messageID`·`text`·`instructions`와 선택 모델·이미지. 같은 Chrome의 해당 요청에만 허용. [예제](../protocol/fixtures/req-agent-send.json) |
| `agent.cancel` | 해당 세션의 후속 브라우저 작업을 차단하고 Pi abort 또는 ACP 취소 전달 |
| `agent.state`, `agent.events` | 실행·질문·권한 상태. events는 `after`가 최신 seq와 같으면 변경 또는 5초까지 대기하고 [현재 상태](../protocol/fixtures/res-agent-events.json) 반환. 재연결 시 재조회 |
| `agent.reply` | 같은 세션의 `questionId`에 `answer` 1회. 브라우저 작업은 `{confirm:true}`만 허용 |

Pi 워커와 OMP의 각 ACP 세션에 서로 다른 MCP 실행 ID를 부여한다. 모델이 전달한 세션 식별자에 의존하지 않는다. 브라우저 승인 대기는 최대 40초다. 대화·요청·조작·실제 페이지가 같아야 승인에 따른 1회 실행이 가능하다. Pi는 assistant의 실제 공급자·모델과 이미지 입력 지원, 단일 좌표 도구 호출 ID와 인수를 대조한다. 실행 시작부터 종료 전까지만 일치하는 호출을 허용한다. 확장도 기존 요청·메시지·실행 중인 도구·탭·일회용 캡처를 재확인한다. OMP ACP에는 해당 호출의 모델 근거가 없어 좌표 도구를 목록과 실행 양쪽에서 차단한다.

Bridge의 세션 색인에는 대화 식별자와 표시 정보, 최근 100개 패널 메시지 ID의 완료 여부가 있다. 프롬프트 본문과 도구 결과는 하네스가 저장하는 원본을 다시 읽는다. 종료 신호·연결 끊김·오류로 완료를 확인하지 못한 메시지는 복원 후에도 경고를 표시한다. 세션당 최근 100개 요청과 응답을 패널에 표시한다. 목록에서 제거해도 하네스가 저장한 파일은 유지한다.

## OpenCode HTTP/SSE와의 구분

대화 API는 이 WebSocket 봉투에 싣지 않는다. Side Panel이 선택한 OpenCode origin에 직접 HTTP/SSE로 연결하고 작업 폴더(`location[directory]`)와 필요한 Basic 인증을 전달한다. 권한·폼 응답, 세션·메시지·모델 데이터의 계약은 저장된 OpenCode v2 OpenAPI 명세([2.4.5](./reference/opencode-2.4.5-openapi.json), [2.5.1](./reference/opencode-2.5.1-openapi.json))를 따른다.

SSE가 끊기면 재연결 후 메시지·세션 상태·미응답 질문과 권한을 다시 조회한다. 이벤트 replay는 가정하지 않고, 제공된 이벤트 ID는 제한된 캐시로 중복을 제거한다. 변경 HTTP 요청은 자동 재전송하지 않는다. 프로필·세션 전환은 기존 스트림을 중단하고 이전 연결의 늦은 결과가 새 상태를 덮어쓰지 않도록 분리한다.

## 오류

`error.retry`의 의미:

| 값 | 의미 |
|---|---|
| `safe` | 같은 요청을 다시 보내도 된다 |
| `unsafe` | 실행 여부를 알 수 없다. 페이지 상태를 먼저 확인한다 |
| `never` | 입력이나 상태를 바꾸지 않으면 같은 결과다 |

오류 코드 전체 목록은 `protocol/schema/error-codes.json`을 따른다. 응답 없음·연결 끊김·타임아웃 뒤의
쓰기 명령(click/fill/select/press/navigate/scroll/tabs new/close)은 자동 재실행하지 않고 `EXECUTION_UNKNOWN`으로 끝낸다.

Bridge는 받은 프레임의 짝 없는 서로게이트 이스케이프(`\ud83d`처럼 상위·하위가 쌍을 이루지 않는 `\uD800`–`\uDFFF`)를 U+FFFD로 바꿔 읽는다. 그래도 읽을 수 없는 `res`는 최상위 `id`를 얻을 수 있으면 그 연결의 대기 명령을 타임아웃까지 두지 않고 바로 끝낸다. 읽기는 `INTERNAL`(retry safe), 쓰기는 응답 유실과 같은 `EXECUTION_UNKNOWN`이다.


### 패널 요청의 탭 예약

Extension 관리 RPC `request.begin {requestId, clientId, tabId?, profileId?, sessionId?, directory?}`는 선택된 브라우저의 새 사용자 요청을 예약한다. 하나의 요청만 예약할 수 있다. tabId 누락은 안전한 기본 대상이 없음을 뜻하며 attach 시 현재 탭으로 대체하지 않는다. `browser_tabs action=attach`의 선택적 requestId가 예약과 일치해야 한다. 명시적 tabId는 캡처된 기본값보다 우선한다. 기존 CLI는 예약이 없을 때 requestId 없이 attach할 수 있다.

`profileId`·`sessionId`·`directory`는 이 요청을 처리하는 실행 환경·OpenCode 세션·작업 폴더다. 셋이 모두 있을 때만 요청 범위로 기록하고, 없으면 기존처럼 범위 없는 요청이다.

**패널 요청 자동 결합.** 관리 런타임의 MCP 프록시가 보낸 도구 호출이 아래 조건을 모두 만족하면 Bridge가 생략된 ID를 현재 패널 요청으로 채운다. 조건은 호출마다 다시 확인한다.
- 프록시의 `runtimeId`가 현재 런타임 기록의 실행 ID와 같다(이전 기동의 프록시는 결합하지 않는다).
- 그 런타임의 프로필이 요청의 `profileId`와 같고, 프록시 `cwd`가 요청 `directory`와 같다. OpenCode가 디렉터리 문자열로 인스턴스를 나누므로 드라이브 문자 대소문자와 구분자·끝 구분자만 무시하고 나머지는 그대로 비교한다. WSL은 `\\wsl.localhost\<배포판>\…`·`\\wsl$\…`를 Linux 경로로, `/mnt/<드라이브>/…` 폴더의 드라이브 경로(`C:\…`)를 `/mnt/c/…`로 바꿔 비교한다.
- Bridge가 그 런타임의 `GET /api/session/active`를 직접 조회했을 때 idle이 아닌 세션(busy·retry·알 수 없는 새 상태)이 요청 세션뿐이다. 응답이 객체가 아니면 결합하지 않는다. 프로필·폴더가 맞지 않는 프록시는 이 조회 없이 거부한다. 같은 서버에 붙은 CLI 세션이나 다른 패널 세션이 작업 중이면 결합하지 않는다.

**세션을 밝힌 호출(OpenCode v2).** OpenCode v2는 모든 `tools/call`의 `_meta["ai.opencode/sessionID"]`에 호출한 세션을 적는다(2.4.5·2.5.1 실측. `initialize`와 `server/discover` 양쪽, Code Mode 포함. v1 1.19.6은 보내지 않는다). MCP 프록시는 이를 `tool.call`의 선택 필드 `sessionId`(128자 이하 영숫자·`_`·`-`)로 넘기고, Bridge는 위 세 조건 대신 다음 규칙을 쓴다.
- 그 세션이 연 범위 있는 요청이 있으면 그 요청에 결합한다. 런타임은 조회하지 않는다. 프록시에 `runtimeId`가 있으면 현재 기동이어야 하고 그 프로필이 요청의 `profileId`와 같아야 한다. `runtimeId`가 없는 프록시(외부 서버 프로필)도 세션이 요청의 세션과 같으면 결합한다.
- 없으면 요청 프로필의 OpenCode에 `GET /api/session/{id}`를 보내 `parentID`를 따라 올라가고(최대 8단계, 한 번 읽은 부모는 기억) 상위 세션의 요청에 결합한다. 하위 에이전트 세션의 호출이 그 대화의 요청에 묶이는 경로다. `fork`는 따라가지 않는다.
- 열린 어느 요청의 세션도 아니라고 확인되면 결합하지 않는다. 이때 ID 없는 attach/new는 "Missing requestId…" 대신 `BROWSER_BUSY`("다른 대화의 요청이 브라우저를 쓰는 중")로 끝난다. 요청이 하나뿐이라는 이유로 묶지 않는다.
- 상위 세션을 확인하지 못하면(조회 실패, 실행 중이 아닌 프로필) 결합하지 않고 기존 오류가 난다.
- 나란히 실행 중인 요청들도 세션으로 각자 결합된다. 세션 없는 호출은 지금처럼 겹친 요청에 결합하지 않는다.

`null`로 보낸 ID는 생략한 것으로 본다. 동시에 들어온 첫 호출들은 먼저 만들어진 작업을 함께 쓴다. 결합되면 `browser_tabs` attach/new의 `requestId`, switch/close/release와 페이지 도구의 `operationId`를 채운다. 페이지 도구인데 요청에 작업이 아직 없으면 캡처된 탭에 attach한 뒤 실행한다. 이 암묵 attach는 일반 attach와 같은 snapshot·쓰기 안전 규칙을 따르고, 호출이 취소되면 새 작업을 해제한다. 암묵 attach가 필요했던 호출이 쓰기 도구(navigate·click·fill·select·press·scroll)이면 실행하지 않고 attach 결과(snapshot·openTabs)를 `STALE_ELEMENT`(retry safe, executed no)로 돌려준다. 모델이 보지 않은 페이지에 쓰지 않기 위해서다. 요청에 작업이 이미 있으면 ID 없는 `new`는 그 작업에 탭을 추가한다. 조건이 하나라도 어긋나면 인수를 바꾸지 않으므로 기존 오류(`OPERATION_REQUIRED`, "Missing requestId…", 끝난 요청, 정지 후 30초 차단)가 그대로 난다. 외부 서버 프로필과 사용자가 직접 등록한 CLI MCP는 `runtimeId`가 없으므로, 세션을 밝히지 않는 한 항상 명시 ID를 쓴다.

**패널 밖 작업의 해제.** 요청 없이 만든 작업(CLI·TUI, 예약 실행)은 끝내 줄 요청이 없다. `browser_tabs release`와 사용자 Stop 외에 Bridge가 다음 두 경우에 끝낸다. 브라우저에는 `browser.cancel`을 보내고, 그 작업의 이후 호출은 `CANCELLED`다.
- 그 작업을 마지막으로 호출한 MCP 연결이 닫힌 뒤 10초 동안 다른 연결이 그 작업을 쓰지 않았을 때. 프록시는 종료하거나 Bridge가 다시 시작할 때만 연결을 잃는다.
- 새 패널 요청(`request.begin`)이나 작업을 새로 만드는 attach/new가 들어왔고, 작업을 만든 세션과 그 상위 세션이 모두 그 런타임의 `GET /api/session/active`에 없을 때. 관리 런타임의 프록시가 세션을 밝힌 작업에만 적용한다. 확인이 3초 안에 끝나지 않으면 이번에는 건너뛴다.

세션을 밝히지 않는 클라이언트(v1 포함)의 작업은 연결이 닫힐 때만 끝난다. 자기 작업을 가진 세션이 다시 attach하면 `BROWSER_BUSY`의 `details.operationId`와 함께 그 작업으로 계속하라고 안내한다.

`request.end {requestId, clientId, abort?:boolean}`는 정확히 일치하는 예약을 끝내고 content 명령을 취소한다. 정상 완료는 Released, 사용자 Stop(`abort:true`)은 Aborted로 남겨 이전 operation 호출에 CANCELLED를 반환한다. Stop 후 같은 client의 requestId 없는 attach/new는 30초 동안 CANCELLED이며, 명시적인 새 사용자 requestId는 즉시 사용할 수 있다. 이 유한한 중단 표시가 Bridge 재시작이나 30초 이후까지 모든 늦은 호출을 막는다고 보장하지 않는다. MCP tool.cancel/응답 전송 실패의 operation abort는 예약과 캡처한 기본 탭을 유지한다. Extension의 operation.abort는 사용자 중단으로 예약도 끝낸다.

background는 활성 worker에서 15초 주기, suspended worker에서는 1분 alarm으로 예약을 확인한다(Chrome 스케줄링에 따른 지연 가능). 패널이 닫혀도 같은 session/message의 완료 응답과 busy/retry가 아닌 상태를 확인하면 정상 해제한다. stopped/error 응답 또는 명확한 프로필 삭제 오류를 확인한 경우에만 runtime을 시작하지 않고 Bridge gate를 닫아 lease를 정리한다. 시작 중 상태, 연결 단절, timeout, 기타 조회 실패는 완료 증거가 아니므로 lease를 보존한다. runtime.status는 managed MCP 준비 확인을 위해 60초 응답 제한을 사용한다. 열린 패널은 storage 변경을 구독해 background 해제를 즉시 반영한다. Stop은 gate가 닫히면 런타임 발견/abort 실패와 무관하게 lease를 정리하고, background 취소는 handled/abortSent를 반환한다. 성공적으로 전송한 /abort는 패널에서 반복하지 않으며, Bridge 실패 또는 abortSent:false일 때는 패널이 선택된 OpenCode 세션의 /abort를 직접 시도한다.


### 프레임 대기

`browser_snapshot`의 각 프레임은 `frameRef`(예: `s4h2kxf7`, 스냅샷 ID는 36진수)를 반환한다. `browser_wait {operationId, frameRef, text}`는 그 snapshot에 결합된 tab/operation/document에서 조건을 검사한다. DOM 본문만 교체되면 유지되지만 프레임 제거·문서 이동·다른 작업/탭의 참조는 `STALE_ELEMENT`다. `refGone`과 함께 지정하면 같은 snapshot 프레임이어야 한다.

조건은 OR이며 URL 조건은 frameRef/refGone 유무와 관계없이 탭의 최상위 URL을 관찰한다. 텍스트·refGone은 명시적 frameRef, 없으면 refGone의 프레임, 둘 다 없으면 최상위 문서를 사용한다. content 문서가 사라져도 URL 관찰은 timeout까지 유지한다. iframe의 문서 간 이동 후에는 새 snapshot을 요청한다. 다른 프레임의 같은 텍스트로 성공을 대신하지 않는다.

`match:"all"`의 본문 조건도 대기를 시작한 문서에 묶인다. 같은 frameId라도 documentId가 교체되거나 프레임이 제거되면 `STALE_ELEMENT`이며, URL 조건과 함께 만족시키기 위해 새 문서의 텍스트를 대신 읽지 않는다. URL-only 대기는 기존처럼 탭 URL을 관찰한다. 액션 뒤 지정하는 `waitFor`는 그 액션의 도착 문서를 관찰하는 별도 흐름이므로 문서 이동을 따라간다.


## 게시판 탐색과 탭 닫기

- back/forward는 현재 top document를 고정한 isolated-world `history.back/forward`를 사용한다. Chrome의 `tabs.goBack/goForward`는 신뢰된 사용자 활성화가 없는 기록을 건너뛸 수 있어 합성 클릭 뒤 목록 복귀에 사용하지 않는다.
- 탐색은 문서 ID/URL 또는 loading/complete 이벤트로 실제 전환을 관찰한다. API 승인 직후 이전 complete 상태만으로 성공하지 않는다. 30초 내 전환을 관찰하지 못하면 실행 여부가 명확한 timeout 또는 EXECUTION_UNKNOWN을 반환하며 자동 재실행하지 않는다. back/forward는 Navigation API currentEntry.key도 비교해 URL이 같은 SPA 기록 이동을 식별한다. dispatch 뒤 1.5초 동안 기록 항목·탐색 시작·탭 loading·URL·문서 변화가 모두 없으면 ELEMENT_NOT_INTERACTABLE(executed:false)로 반환한다. 탐색이 시작된 경우에는 기존 30초 완료 대기를 유지한다.
- snapshot은 읽은 frame document ID와 반환 시점의 live 문서를 비교한다. top 문서 읽기 실패나 문서/URL 변경은 총 3번까지 읽기만 반복한다. 3번 모두 실패하면 safe FRAME_UNAVAILABLE이다. 하위 문서가 교체되면 바뀐 프레임만 한 번 다시 읽는다. 남은 부분 실패는 frameErrors로 유지한다. loading 중에도 읽을 수 있는 DOM은 loading:true와 함께 반환한다. 새 탭의 첫 문서가 아직 준비되지 않았으면 최대 2초 범위에서 읽기만 재시도하며, 전체 load 완료를 기다리지 않는다. 현재 URL이 HTTP(S)여도 pendingUrl이 있으면 이전 문서를 읽거나 ref를 게시하지 않으며, 제한시간 내 목적지가 commit되지 않으면 safe FRAME_UNAVAILABLE을 반환한다.
- refs는 실제 DOM 노드와 snapshot/frame/document/operation 경계에 묶인다. 노드가 연결돼 있어도 접근 가능한 이름·role·href·target·type·formaction이 바뀌면 STALE_ELEMENT다. pagehide에서 registry를 지워 BFCache 복원 후 옛 refs의 부활을 막는다. 값 입력 자체는 참조를 무효화하지 않는다. textarea의 live value와 달리 authored defaultValue 변경은 노드 재활용 신호로 유지한다.
- SPA 렌더 완료나 지연 목록 준비는 load와 다르다. `browser_wait(text=예상 목록 텍스트)` → `browser_snapshot` → 이름/href로 재선택한다. 이전 index로 자동 클릭하거나 STALE을 무시하지 않는다.
- `browser_tabs(action=close,operationId)`는 현재 operation의 **현재 선택된 탭**을 닫는다. 최초 attach 또는 기존 HTTP(S) 탭도 명시적으로 선택하면 대상이 된다. close에 현재 탭이 아닌 tabId를 지정하면 거부하고, 그 탭으로 전환한 뒤 tabId 없이 닫으라고 안내한다(현재 탭 자신의 ID는 받는다). 닫기 전 현재 문서 snapshot을 요구하며 모든 접근 가능한 frame의 편집된 폼을 검사한다. 검사 불가 frame은 닫지 않는다. 빈 탭과 Chrome 오류 화면은 스크립트를 받지 않아 입력된 내용이 있을 수 없으므로 snapshot과 검사 없이 닫는다. 페이지가 글을 써 넣은 빈 탭은 일반 문서처럼 검사한다.
- 닫기는 `chrome.tabs.remove`를 한 번 요청한다. 기존 탭과 빈 탭에서 이동한 탭도 닫을 수 있으며 Chrome의 beforeunload 경고는 유지한다. 경고 취소 시 API Promise가 미완료로 남을 수 있으므로 이를 기다리지 않는다. `tabs.onRemoved`만 성공 근거로 사용하며 3초 안에 확인되지 않으면 unsafe EXECUTION_UNKNOWN이다. 경고 창을 자동 승인하지 않는다.
- 현재 탭의 close/수동 닫기 이벤트는 해당 Chrome 소유 작업의 최근 명시 방문 순서로 살아 있는 대상을 복원한다. 방문하지 않은 백그라운드 탭이나 다른 브라우저의 탭은 고르지 않는다. 복귀 시 needsObservation을 설정하고 새 snapshot 전에는 쓰기·닫기를 거부한다. target epoch를 비교하므로 팝업 전의 늦은 snapshot 응답이 이 제한을 해제하지 못한다. 대상이 없으면 기존 operationId로 new 또는 명시 switch를 할 수 있다. switch는 기존과 같이 작업 대상 전환이며 브라우저의 전경 활성화 기능과 다르다.
- close는 mutation dedupe를 적용한다. 동일 requestId 재전송은 저장된 결과를 돌려주고 실제 닫기를 반복하지 않는다. 취소/연결 단절 후 불명확한 결과는 탭 목록과 페이지 상태부터 확인한다.

한계: 임의 사이트의 JS closure만 바뀌고 DOM의 의미 정보가 같은 경우를 완전히 검출할 수 없다. 폼 검사는 일반 input/textarea/select 및 open Shadow DOM, editable 영역을 대상으로 하며 저장 완료를 판정하지 않는다. 사이트 자체 JS 상태, 닫힌 Shadow DOM/canvas 편집기, 브라우저가 경고를 제공하지 않는 비표준 편집 데이터의 저장 여부는 보장하지 않는다. beforeunload 창을 취소하거나 닫힘을 확인하지 못하면 탭을 보존하고 사용자 판단을 요구한다.


독립 검토 보완: top document가 열거되지 않으면 history 이동은 dispatch 전에 거부하며 새 문서로 fallback하지 않는다. 닫기 사전 검사 후 frame/document 집합을 다시 확인하여 교체·추가·제거된 iframe이 있으면 닫지 않는다. 첫 사전 검사 뒤 모든 frame의 폼을 병렬로 한 번 재검사하고 문서 집합도 재확인한다. 앞서 검사한 frame이 뒤 frame의 검사 중 편집되면 닫기를 보내지 않는다. 재검사는 한 번으로 제한하며 dirty/검사 불가/문서 변경은 안전하게 중단한다. 여러 frame의 검사는 원자적 트랜잭션이 아니므로 각 frame의 최종 응답 이후에 발생한 편집까지 저장 여부를 보장하지 않는다. 포인터 이벤트 처리 중 href/DOM identity가 바뀌면 실제 click 직전에 다시 검사하여 STALE_ELEMENT로 중단한다.

### 사용자 확인 후 다시 실행

확인 대상은 편집한 입력이 있는 탭 닫기, 이 요청의 신뢰 입력이 띄운 나가기 경고(`beforeunload`) 수락, 누르기 전에 물어보는 버튼이다. 물어보는 범위는 `chrome.storage.local`의 `confirmClicks`가 정한다. `none`은 묻지 않고, `payment`(기본값)는 결제·송금·주문 확정, `all`은 제출·삭제까지 묻는다. 값이 없으면 v0.14까지 쓰던 `confirmHighRisk: true`를 `all`로 읽는다. 단일 클릭, 더블 클릭, 버튼을 누르거나 폼을 보내는 키 입력에 같은 기준을 쓴다. 편집 이력이 없는 빈 편집창은 닫을 수 있고, 편집 후 비웠거나 저장 여부를 판단할 수 없는 영역은 보호한다.

- 클라이언트가 묻는 조건: MCP 클라이언트가 2026-07-28 세대이고 폼 질문을 알린다(`clientCapabilities.elicitation`에 `form`이 있거나, `url` 없이 elicitation만 알림). 호출은 패널 요청과 그 작업에 묶여 있어야 하며, 명시한 `operationId`는 그 작업과 같아야 한다. `initialize` 세대, 폼을 못 묻는 클라이언트, 패널 요청 밖 호출은 아래 `browser.confirm`으로 브라우저가 대신 묻는다.
- 프록시는 `tool.call`에 `elicit:true`를 싣고, serve는 그 호출을 확장에 `mayConfirm:true`로 보낸다. 확장은 확인할 수 있는 거절에만 `details.confirm` 표지를 붙인다. 닫기는 `{kind:"closeUnsaved", url, documents}`(검사한 모든 문서 ID), 나가기 경고는 `{kind:"leavePage", url, dialogId}`다. 검사할 수 없는 frame이 하나라도 있으면 표지를 붙이지 않는다. 콘텐츠의 닫기 검사는 편집된 입력을 `details.unsavedInput`으로 구분해 알린다. 버튼은 `{kind:"highRiskClick", risk, name, ref, url}`이며 `risk`는 `submit`, `delete`, `payment` 중 하나다. 더블 클릭은 `mode:"double"`, 키 입력은 `key`를 함께 싣는다.
- serve는 표지를 모델 결과에서 지우고, 일회용 처리 번호(`cfm_…`, 10분, 최대 64개)에 거절 결과·표지·호출 키(runtime·세션·요청·작업·generation·현재 탭·도구·정규화한 인수)를 묶는다. 프록시는 `resultType:"input_required"`와 필수 boolean `confirm` 하나뿐인 폼 질문을 돌려준다. 질문 문장은 Bridge가 만들며 사이트의 호스트(ASCII HTTP(S))만 넣는다. 페이지 제목·대화상자 문구는 넣지 않는다. 클릭에는 길이와 제어문자를 제한한 버튼 이름을 함께 표시한다. 사용자가 답하기 전에는 모델에게 아무것도 전달하지 않는다.
- 다시 온 호출의 `inputResponses.confirm`이 `{action:"accept", content:{confirm:true}}`이고 처리 번호의 키가 지금 호출과 같을 때만, serve는 저장한 표지를 `userConfirmed`로 확장에 보낸다. 확장은 그 검사 하나만 넘긴다. 닫기는 같은 문서 집합에서만 편집된 입력을 허용하며 검사할 수 없는 frame과 문서 변경은 그대로 거절한다. 나가기 경고는 같은 `dialogId`의 대화상자만 수락한다. 클릭은 확인 대상인 상태에서 원래 ref·위험 분류·이름·문서 URL이 모두 같은 경우만 허용한다. 위치와 대상도 다시 검증한다. 그 밖의 답(false, cancel, decline, 답 없음)이나 만료·재사용된 번호는 처음 거절을 그대로 돌려주고 아무것도 실행하지 않는다.
- **`browser.confirm {operationId, tabId, key, message, waitMs}`** → `{answer: "accepted" | "declined" | "open"}`. 자기 사용자에게 물을 수 없는 호출일 때 serve가 작업을 가진 브라우저에 보낸다. 확장은 사이드 패널에 카드로 보여 주고, 보이는 패널이 없으면 작은 확인 창을 연다. 창을 닫으면 거부다. serve는 최대 40초, 클라이언트가 기다리는 120초 안에서 남는 만큼 기다린다. `accepted`이고 그동안 작업·탭·이동 세대가 그대로면 표지를 `userConfirmed`로 실어 그 동작만 한 번 실행한다. `declined`면 처음 거절에 사용자가 거부했다는 문장을 붙인다. `open`이면 질문은 화면에 10분 동안 남고, 그 사이 받은 허용은 같은 `key`(ref를 뺀 표지)의 다음 호출에 한 번 쓰인다.
- 모델이 인수에 넣은 `userConfirmed`·`mayConfirm`·`confirmation`은 스키마 밖 키라 버려지며 브라우저에 닿지 않는다. 처리 번호는 MCP `requestState`로만 오간다.
- OpenCode v2는 이 질문을 프로젝트 전역 폼(`sessionID:"global"`, `metadata.server:"browser"` 또는 Code Mode의 `"agentbrowser"`)으로 제공한다. 페어링한 확장만 `confirmation.pending`으로 자기 브라우저의 유효한 대기 목록 `{pending:[{requestId,tool,message}]}`을 조회할 수 있다. `message`는 이미 화면에 보인 질문이다. 처리 번호·호출 인수·원문 URL·인증정보는 응답에 포함하지 않는다. MCP의 `status.get`에도 추가하지 않는다.
- 확장은 실행 프로필·디렉터리·세션의 요청과 질문 문구·도구를 대조한다. 해당 대화의 실행 중인 도구(Code Mode 중첩 호출 포함)까지 맞을 때만 답변 카드를 표시한다. 후보가 없거나 여럿이면 공통 알림을 한 번 표시한다. 세션 저장소에는 대기 이유만 남긴다. 다른 권한 요청이나 Pi·OMP 세션별 폼은 그대로 처리한다.
- `browser_batch`에서 확인이 필요한 클릭이나 키 입력을 만나면 실행하지 않고 앞 단계의 결과를 보존한 채 멈춘다. `data.note`에 해당 단계 번호와 그 도구의 단독 호출을 안내한다. 전체 묶음이나 완료한 단계는 자동으로 반복하지 않는다.
- 제품이 등록하는 `mcp.servers.browser`에는 실행 시간 제한이 없어, 호출은 사용자가 답할 때까지 기다린다. 처리 번호가 만료된 뒤(10분)나 Bridge가 다시 시작된 뒤에 온 답은 아무것도 실행하지 않고 "확인이 더 이상 열려 있지 않다"는 거절로 끝난다. 답이 온 사이 호출 키가 달라졌으면(현재 탭 변경 등) 허용이어도 실행하지 않고 처음 거절을 돌려준다. **응답 중단**으로 세션을 중단하면 OpenCode가 폼을 취소해 카드가 사라진다(2.4.5·2.5.1 실측).
- `browser_dialog` 설명은 "나가기 경고 수락에는 사용자 확인이 필요하다"고 알린다.
- Chrome 자체의 beforeunload 경고는 계속 사용자 몫이다. 확인 후 닫기에서 페이지가 경고를 띄우면 Chrome에서 사용자가 답한다.


## 새 탭 시작·즐겨찾기 읽기 후속 계약

`browser_tabs new`는 operationId를 생략하면 선택된 Chrome에 새 작업을 예약한 뒤 탭을 생성한다. 기존 operationId가 있으면 그 작업에 추가하며 페이지 snapshot은 요구하지 않는다. URL 생략은 about:blank, 선택 windowId는 new/list에 사용한다. 예약은 drop/실패/취소 시 해당 ID만 해제하며 다른 활성 작업이 있으면 생성 전에 BROWSER_BUSY다. 늦은 새 작업 응답 취소도 기존 attach와 같은 연결별 정리 경로를 사용한다.

제한 페이지 attach는 메타데이터 대상 선정만 허용한다. attachable=false는 DOM 접근 불가 의미로 유지하고 snapshot/read는 계속 UNSUPPORTED_PAGE다. 명시적 HTTP(S) goto만 DOM snapshot 없이 허용한다. `browser_click newTab=true`는 ref의 일반 HTTP(S) anchor href를 읽어 새 탭을 생성하고 기존 작업에 채택한다. source click handler는 실행하지 않는다. JavaScript 버튼·download 링크는 거부한다.

`browser_bookmarks`는 operationId 없이 선택된 연결 Chrome에서 list/search를 수행하는 읽기 도구다. 별도 변경/권한 요청 도구는 없다. 선택 bookmarks 권한이 없거나 읽기 중 철회되면 FORBIDDEN_METHOD다. 폴더 탐색은 list+folderId, 검색은 search+query, 페이지는 offset/limit를 사용한다. 결과·권한·제약은 [지원표](./browser-capabilities.md)에 명시한다.

명시적 `browser_click(newTab:true)`은 Chrome이 탭 ID를 반환하면 즉시 openedTabs로 등록한다. 아직 URL이 비어 있거나 about:blank이면 검증된 HTTP(S) pendingUrl을 함께 전달하며, Bridge는 그 목적지와 원본 tab/frame을 확인해 operation에 편입한다. 후속 snapshot/wait로 문서 준비를 확인한다.


## 요청 ID와 기존 탭 선택 (v0.1.9)

패널 요청의 requestId는 메시지 전송 전에 생성되어 OpenCode system 문맥에 전달된다. 첫 attach/new는 그 ID로 예약을 확인하며 탭마다 새 ID를 만들지 않는다. 동일 요청에 활성 operation이 있으면 중복 bootstrap은 BROWSER_BUSY와 기존 operationId를 반환한다. 이후 도구는 operationId로 계속한다. 누락·불일치 ID를 임의 보정하거나 다른 요청의 예약을 가져오지 않는다.

switch는 operation 소유 Chrome 연결에 정확한 tabId를 조회한 뒤 HTTP(S) 대상임을 확인하고 방문 목록에 추가한다. 같은 작업이 이미 생성·채택한 준비 중 빈 탭은 재선택할 수 있다. 외부 빈 탭이나 Chrome 내부 페이지를 일반 쓰기 대상으로 편입하지 않는다. switch는 DOM 관찰을 대신하지 않으며 요소 참조는 대상 문서·operation·snapshot 경계를 그대로 유지한다. 복귀·넘겨받기 뒤의 관찰 요구(needsObservation)도 switch만으로는 풀리지 않는다. switch 결과에 붙는 스냅샷이나 별도 `browser_snapshot`이 현재 대상에서 성공해야 풀린다. 스냅샷이 `UNSUPPORTED_PAGE`로 끝난 경우(빈 탭·내부 페이지)는 읽을 것이 없다는 답 자체를 관찰로 보아 goto로 벗어날 수 있다. 같은 작업이 `new`로 방금 만든 탭은 아직 보지 못한 내용이 없으므로 관찰 요구 없이 시작한다. 없는 tabId로 switch해 `TAB_NOT_FOUND`가 나도, 작업이 보유한 적 없는 ID는 닫힌 탭으로 기록하지 않는다.

## 결과에 붙는 스냅샷·탭 목록과 출력 예산 (2026-10-15)

- **ref 형식:** `s<36진 snapshotId>f<frameId>e<index>`, frameRef는 `s<36진>f<frameId>`다. `index`는 그 스냅샷이 넘겨 가며 보여 주는 요소 목록에서의 순서(1부터)여서, `elementOffset: 40`으로 읽은 부분의 첫 ref는 `e41`이다. 스냅샷은 남아 있지만 그 스냅샷이 내준 적 없는 번호의 ref는 `STALE_ELEMENT`에 `details: {ref, unlisted: true}`를 싣는다. `query`·`since` 없이 찍은 스냅샷이고 그 번호가 있을 부분이 목록에 남아 있을 때(목록이 잘렸거나, `elementOffset`으로 건너뛴 앞부분)만 `details.elementOffset`이 더해지고 메시지가 `browser_snapshot elementOffset=<값>`을 안내하며, 쓰기 도구에 붙는 스냅샷도 그 `elementOffset`부터 읽은 것이다. 목록을 끝까지 보여 줬거나 걸러 낸 스냅샷이면 `elementOffset`이 없고 붙는 스냅샷은 첫 부분부터다. snapshotId는 2026-01-01 이후 0.1초 단위로 단조 증가한다. 이전 10진 ref는 바인딩이 없으므로 STALE_ELEMENT로 거부된다.
- **결과에 붙는 스냅샷(`data.snapshot`):** 다음 경우 Bridge가 같은 operation으로 `browser.snapshot`(`maxChars:1500`, `settleMs:6000`, `maxElements:40`)을 추가로 실행해 결과에 붙인다. 요소가 더 있으면 `elementsNextOffset`으로 이어 읽는다. 실패하면 `data.snapshotError{code,message}`가 붙는다.
  - `browser_click`이 성공하고 `verified.urlChanged`·`verified.domChanged`·`verified.expectationMet` 중 하나가 true이거나 작업 탭이 새 탭으로 옮겨 갔을 때
  - `browser_press`·`browser_navigate` 성공, `browser_tabs` attach·switch 성공, URL을 준 new 성공
  - 미실행(`executed:"no"`)인 쓰기 도구의 `STALE_ELEMENT` 실패. 복귀한 탭의 관찰 요구(needsObservation)도 이 스냅샷으로 해소된다.
  - fill·select·scroll과 명시 완료 조건 없이 변화 없는 click에는 붙이지 않는다. 직전 ref가 그대로 유효하다.
- **`settleMs`(내부 매개변수):** 확장은 snapshot 전에 탭이 `status:'complete'`이고 `pendingUrl`이 없을 때까지 최대 6초 기다린다. 링크 클릭 결과가 이전 문서가 아니라 도착한 문서를 읽게 한다. 도구 스키마에는 노출하지 않는다.
- **열린 탭 목록(`data.openTabs`):** attach·new 성공 시 작업 탭 창의 탭, switch가 TAB_NOT_FOUND·UNSUPPORTED_PAGE로 실패하면 모든 창의 탭을 최대 20개(`tabId, active, attachable, title≤60자, url≤100자`) 붙인다.
- **이동:** goto·back·forward·reload는 snapshot 없이 실행한다. 복귀 탭의 needsObservation 제한은 Bridge가 계속 적용한다.
- **이동을 일으킨 클릭:** click·press의 content 응답이 끊긴 뒤 1초 안에 그 frame의 문서가 바뀌었거나 탭에 pendingUrl이 있으면 `{executed:true, verified:{navigated:true, urlChanged:true}}`로 보고한다. 문서가 그대로면 기존처럼 unsafe EXECUTION_UNKNOWN이다.
- **생성 직후 취소:** attach·standalone new가 operation을 만든 뒤 결과의 후속 읽기 중 취소되면 Bridge가 그 operation을 CANCELLED로 정리하고 확장에 browser.cancel을 보낸다.
- **스냅샷 검색(`query`, 80자 이하):** 대소문자·공백 차이를 무시하고, 그 말이 들어간 본문 줄(긴 줄은 일치 위치를 중심으로 300자)과 요소만 돌려준다. 요소는 이름·값·href 또는 같은 행(`tr`·`li`·`[role=row]`·`[role=listitem]`·`article`, 없으면 부모. 페이지 전체는 행으로 보지 않음)의 글자가 일치하면 고른다. 비밀번호 칸의 값은 검색 대상이 아니다. 각 frame에 정규화한 `query`를 되돌려 주고, 묶음 결과의 `queryMatched`가 전체 frame 기준 일치 여부를 알린다. 어느 frame에도 일치가 없을 때만 `limits`에 `query-no-match`가 붙는다. 행 요소가 없으면 300자 이하의 부모만 행으로 본다. 커서(`offset`/`elementOffset`/`frameOffset`)는 걸러낸 결과 안에서 움직이며, ref는 일반 snapshot과 같이 바인딩된다.
- **신뢰 입력(저장소 `trustedInput`, 기본 꺼짐):** 설정의 **정밀 조작**은 `trustedInput`과 `advancedBrowser`를 함께 켜고 끈다. 이 문서는 두 값을 각각 신뢰 입력, 고급 기능이라고 부른다. 고급 기능은 Chrome 125 이상에서만 동작한다.
  - **동작:** 켜져 있고 이 브라우저의 작업 탭이면 background가 디버거(CDP 1.3)를 붙인다. 최상위 문서의 click·press를 content가 판정·관찰하고, 실제 입력만 디버거로 보낸다. content의 입력 요청(`trusted-input`)은 같은 탭·최상위 frame·지금 실행 중인 그 명령의 requestId일 때만 수행한다.
  - **결과:** `verified.trusted:true`이고, 대화상자가 떴으면 `verified.dialog {type, message}`가 붙는다. alert은 확인하고, 그 밖은 취소한다.
  - **대체:** 입력을 시도하지 않았다는 background 응답(`dispatched:false`)이 있고 요청이 아직 유효할 때만 일반 DOM 입력으로 전환해 `trusted:false, trustedReason`을 붙인다. 응답 유실·잘못된 응답·CDP 호출 실패는 첫 입력부터 실행 여부가 불명확하므로 unsafe `EXECUTION_UNKNOWN`이며 재입력하지 않는다. 각 CDP 이벤트 사이에도 현재 작업/요청을 확인한다. 사용자가 디버깅 표시줄에서 취소하면 그 작업 동안 다시 붙이지 않는다.
  - **분리:** 작업이 끝나거나 탭이 빠지면 분리한다.
  - **캡처:** 비활성 작업 탭의 `browser_screenshot`은 디버거 캡처로 처리하고, 캡처 중 탭이 바뀌면 버린다.
- **포인터 방식(`browser_click.mode`):** `click`(기본)·`double`·`right`·`hover`·`drag`. `toRef`는 `drag`에만 쓰고 `drag`에는 필수다. `newTab:true`는 mode 없이(또는 `click`)만 쓴다(Bridge와 background가 실행 전에 검사). background는 `toRef`도 `ref`처럼 이 operation·탭의 스냅샷 바인딩으로 확인하고, 다른 frame이면 INVALID_PARAMS, 옛 문서면 STALE_ELEMENT다. DOM 경로는 double이 click 두 번 뒤 dblclick(detail 2), right가 button 2 누름·뗌 뒤 contextmenu, hover가 pointerover·mouseover(대상)와 pointerenter·mouseenter(바깥 조상부터 대상까지), pointermove·mousemove를 보낸다. drag는 원본에서 누르고 중간·대상에서 움직여 대상에서 뗀다. 원본이 draggable·img·`a[href]`면 같은 DataTransfer로 dragstart·dragenter·dragover를 보내고, dragstart가 취소되지 않고 dragover가 취소된 경우에만 drop, 마지막에 dragend를 보낸다. 신뢰 입력은 mouseMoved/Pressed/Released(clickCount 1·2, button right)와 drag의 중간 이동 4번이다. HTML5 원본은 신뢰 입력을 쓰지 않는다. 결과 `verified.mode`.
- **키 조합(`browser_press.modifiers`):** Control·Shift·Alt·Meta 각 한 번. 영문·숫자 한 글자는 수정키가 있을 때만 허용한다. 신뢰 입력은 수정키 keyDown → 키 keyDown/keyUp(modifiers 비트 Alt 1·Control 2·Meta 4·Shift 8) → 수정키 keyUp이고, Shift만 있을 때 글자에 text를 붙인다. Control·Meta·Alt 조합은 background가 허용 목록(a·z·y·b·i·Enter·Backspace·Home·End·화살표, Shift는 z와 비글자만, Alt 불가)만 디버거로 보내고, 나머지는 DOM 이벤트로 대체(`trustedReason`)한다. 결과 `verified.modifiers`.
- **첨부 업로드(`browser_upload {ref, file}`):** 패널의 `request-prepare`가 메시지의 data URL 첨부(`files[{name,mime,dataUrl}]`)를 background 메모리에 그 requestId로 등록한다(파일당 10 MiB, 5개, 합계 25 MiB, 경로 문자가 든 이름 거부). 지시문에 올릴 수 있는 파일 이름과 제외된 이름이 붙는다. data URL 길이 합이 4 × 1024²자 이하이면 워커 재시작에 대비해 `chrome.storage.session`에 요청별로 복사한다. 한도 초과나 저장 실패 시 워커 메모리에만 남긴다. 요청이 끝나거나 취소·폐기되면 복구 중인 읽기를 무효화하고 진행 중인 저장 뒤에 해당 요청의 사본을 지운다. Bridge는 operation이 속한 패널 요청 ID를 `panelRequestId`로 실어 보낸다(모델이 줄 수 없는 내부 매개변수, 패널 요청 밖이나 Bridge 재시작 뒤에는 없다). background는 그 값이 저장된 `panelBrowserRequest`와 같을 때만 그 첨부에서 이름으로 찾고, 없으면 페이지에 묻지 않고 `INVALID_PARAMS`다. 패널도 같은 한도로 먼저 걸러 보내고 제외한 이름(`skippedFiles`)만 따로 보낸다. 대상 frame의 origin이 탭 최상위 문서와 다르면 `ELEMENT_NOT_INTERACTABLE`이다. content는 ref가 파일 입력·그 label·내부 유일 입력·form의 유일 입력인지 찾고 accept(MIME 패턴·확장자)를 검사한 뒤 File을 만들어 `input.files`에 넣고 input·change를 보낸다. multiple 입력은 기존 파일에 더한다. 결과 `verified {files, size}`이고, 페이지가 바뀌면 스냅샷이 붙는다.
- **명시 완료 조건:** `browser_click`·`browser_press`의 `waitFor {text?,textGone?,newText?,element?,elementGone?,urlIncludes?,match?,timeoutMs?}`는 조작의 대상 문서에서 지정한 상태를 기다린다. 조건 문자열은 비어 있지 않은 2,000자 이하이며 하나 이상 필요하다. 기본 `match:"all"`, 5초, timeout은 100~30,000ms다. `newTab:true`를 지정한 링크 클릭은 새 탭에서 확인한다. 알 수 없는 필드는 실행 전에 거부한다. 입력은 한 번만 보내고, 문서가 교체되면 읽기 probe만 새 문서로 옮긴다. 성공 시 `verified.expectationMet:true`와 후속 snapshot을 반환한다. 입력 확인 뒤 timeout/취소는 `executed:yes`, 오류 details의 `expectationMet:false`, `retry:never`이며 다시 클릭할 근거가 아니다. 동작이 새 탭을 열었다면 그 탭의 snapshot을 확인하고 별도로 기다리도록 보고한다.
- **복수 wait 조건:** 기존 `browser_wait`의 기본은 `match:"any"`다. `match:"all"`은 text/textGone/urlIncludes와 요소·필드 조건을 함께 확인하고 refGone과의 조합은 거부한다. URL은 최상위 탭, 텍스트는 선택 frame에서 읽는다.
- `newText`는 조작 직전 같은 문서에서 보이는 문구의 출현 횟수를 기준으로 한다. 대소문자와 연속 공백을 무시하고 겹치지 않는 일치를 센다. 문서가 바뀌거나 새 탭이 열리면 기준은 0이다. 같은 문구 하나가 사라지고 다른 위치에 하나 생기면 증가로 세지 않는다. 조작 전 기준이 없는 독립 `browser_wait`에는 쓸 수 없다.
- `element`와 `elementGone`은 선택한 프레임과 열린 shadow DOM 안의 렌더링된 컨트롤 이름을 비교한다. 대소문자·연속 공백 이외에는 전체 이름이 일치해야 한다. 다른 요소에 가려진 컨트롤도 렌더링될 수 있으므로 실제 클릭 직전에 다시 검사한다.
- `browser_wait`에 `ref`를 지정하면 현재 입력값 `value`, 선택 항목 `option`, 체크 상태 `checked` 중 하나를 함께 준다. 일반 입력·textarea, 네이티브 select, checkbox/radio를 지원한다. 선택 항목은 고유한 값, 표시 이름 순서로 찾는다. 두 번 이상 100ms 간격으로 일치해야 하며 비밀번호와 파일 경로 확인은 거부한다. refGone은 요소·필드 확인과 별도로 쓴다.
- `browser_batch`의 `verified.completed`는 시도한 단계 수다. fill/select의 `verified.matches:false`이면 해당 단계에서 `ok:false`, `verified.stopped:"verificationMismatch"`로 끝내고 이후 조작을 보내지 않는다. 단독 호출은 확인한 값과 일치 여부를 그대로 반환한다.
- **입력 확인·행 identity:** fill/select는 이벤트 뒤 다음 작업·렌더 시점(최대 40ms fallback)에서 ref와 실제 값을 재검사한다. 원복은 `matches:false`, 대상 교체는 unsafe `EXECUTION_UNKNOWN`이다. 서버 반영까지 보장하지 않는다. ref identity는 전체 접근 이름과 정적 행 문맥·ID·링크를 포함하되 편집값·상태 영역은 제외한다. 제거된 링크의 URL host를 ShadowRoot host로 취급하지 않는다.
- **DOM 클릭의 후속 이벤트:** click/double/right는 각 pointer/mouse 이벤트 뒤와 두 번째 click/dblclick 전에 연결·부모·레코드·목적지를 확인한다. 명시 `data-id/data-key`가 유지되고 목적지가 같거나, 선언된 상태 영역만 변하면 피드백을 허용한다. 키가 없는 레코드의 일반 텍스트 변화는 피드백과 대상 교체를 확실히 구분할 수 없어 후속 이벤트를 중단하고 unsafe `EXECUTION_UNKNOWN`을 반환한다. 이 경우 이미 보낸 포인터 이벤트의 효과를 취소했다고 보고하지 않는다. 입력 후 값 확인에 허용하는 피드백과 추가 쓰기의 허가는 별개다.
- **글자 단위 입력(`browser_fill`의 `typing`):** `typing:true`이면 content script가 칸을 비우고(`input` `deleteContentBackward`) 텍스트를 한 글자씩 `keydown`→`keypress`→`beforeinput`→값→`input`(`insertText`, textarea의 줄바꿈은 `insertLineBreak`)→`keyup` 순서로 넣는다. 페이지가 `keydown`·`keypress`·`beforeinput`을 취소한 글자와 `maxLength`를 넘는 글자는 브라우저처럼 들어가지 않고, 그러면 `verified.matches:false`다. 한 줄 input의 줄바꿈은 키를 보내지 않고 건너뛴다(Enter는 폼을 제출하므로). 키 이벤트는 `key`와 그 글자를 치는 US 자판 키의 `code`(`KeyA`, `Digit1`, `Period`, `Slash` 등, `!`는 Shift와 `Digit1`)와 함께 키보드가 주는 번호를 싣는다: keydown·keyup은 `keyCode`·`which`에 그 글자를 치는 US 자판 키의 번호(글자 65~90, 숫자 48~57, 기호 키 186~222, 그 밖은 0), keypress는 `keyCode`·`which`·`charCode`에 글자의 코드. `change`는 바로 보내지 않고 포커스가 그 칸을 떠날 때 한 번 보낸다: 칸의 `blur`, 그 칸에서의 Enter `keydown`, 그리고 포커스 이벤트가 오지 않는 비활성 문서를 위해 이 스크립트가 포커스를 옮기는 지점(다른 요소의 click·fill·select, ref를 준 press)과 각 action 앞뒤에서 확인한다. 값이 입력 전과 같으면 보내지 않는다. 글자 사이에는 입력 뒤 값 확인과 같은 기준(같은 요소, 작성된 식별 속성, 같은 레코드)으로 대상을 확인하므로 같은 행의 글자 수 표시나 안내문이 글자마다 바뀌어도 계속 입력하고, 칸 자체가 바뀌면 `EXECUTION_UNKNOWN`(`retry:unsafe`)이다. 적용 대상은 textarea와 text·search·tel·url·password·email input의 200자 이하 텍스트이고, 그 밖에는 한 번에 넣은 뒤 `verified.typed:false`와 `typedReason`(`type`·`length`·`editor`·`trusted`)을 알린다. 적용했으면 `verified.typed:true`다. 이벤트는 DOM 이벤트(`isTrusted:false`)다.
- **포커스·DOM 키 입력:** fill과 참조를 지정한 press는 focus 뒤 대상/편집 상태를 확인하고 실제 값을 쓰거나 키를 보낸다. DOM press는 ref가 없어도 최초 포커스 요소에 임시 바인딩하고 keydown/keypress/Space keyup/beforeinput 뒤 대상 변경을 확인한다. 폼 연결·필드 name·폼 목적지/방식·기본 제출 버튼도 보호한다. 이미 확인된 기본 동작이 대상을 교체했다면 그 대상에 마지막 keyup을 추가하지 않고 `verified.keyupSkipped:true`로 알린다. body/documentElement에 보내는 페이지 단위 키는 문서에 묶되 본문 변화 자체는 허용한다. 신뢰 키의 브라우저 기본 동작을 DOM 에뮬레이션처럼 가로채는 기능은 아니다.
- **늦은 스크립트 이동:** waitFor가 없는 click 결과가 `urlChanged:false, domChanged:false`이거나 press 결과가 폼 제출(`submitted:true`)이면 background가 탭의 `pendingUrl`·URL 변화를 최대 1초 지켜본다. 바뀌면 `verified`에 `urlChanged:true, navigated:true, lateNavigation:true`를 넣고, 위 규칙대로 도착 페이지 스냅샷이 붙는다. waitFor를 지정한 조작은 이 고정 관찰 대신 명시 조건을 따른다.
- **작업을 만든 세션:** 상태의 `operation`·`operations[]` 항목은 Bridge가 아는 경우(OpenCode v2는 호출마다 세션을 알린다) 그 작업을 만든 세션을 `sessionId`로 싣는다. 패널은 attach 결과가 메시지에 보이지 않는 대화(Code Mode의 `execute` 안 호출)도 이 값으로 자기 작업에 연결한다. 현재 실행 환경이 아는 세션일 때만 연결하며, 값이 없거나 모르는 세션이면 소유를 알 수 없는 작업으로 둔다.
- **잠시 넘겨받기:** Extension RPC `operation.pause {operationId, clientId}`/`operation.resume {operationId, clientId}`는 작업을 실행 중인 브라우저만 쓸 수 있다. 상태의 `operation.paused`가 바뀌어 `status.changed`로 알린다. 멈춘 동안 페이지 도구와 `browser_tabs` new·switch·close는 재개까지 최대 45초 기다린다. 시간이 넘으면 `BROWSER_BUSY`(retry safe, `details.handoff:true`)다. 기다리던 호출은 재개되어도 실행하지 않고 `STALE_ELEMENT`(retry safe, "handed the browser back")로 끝난다. 페이지가 바뀌었을 수 있고, 남은 MCP 응답 시간(60초) 안에 명령과 후속 읽기가 들어가지 않을 수 있기 때문이다. release와 중단은 기다리지 않는다. 재개 뒤 첫 쓰기도 새 스냅샷 전에는 같은 이유의 `STALE_ELEMENT`다.
- **출력 예산(UTF-8 바이트):** content frame당 24,000B, background snapshot frame 묶음 28,000B, extract 28,000B, MCP 최종 텍스트 40,000B. OpenCode는 한 줄 도구 결과가 한도(관찰상 약 50KB)를 넘으면 통째로 파일로 돌리므로, 최종 텍스트가 40,000B를 넘으면 먼저 `data.snapshot`만 빼고 `snapshotError.tooLarge`를 붙인다. 그래도 넘으면 읽기는 `ok:false`·`details.tooLarge`로 더 작은 `maxChars`를 안내하고, 실행된 동작은 `ok`·`executed`를 유지한 채 "반복하지 말고 다시 읽으라"는 `data.note`로 바꾼다. 줄이는 방법 안내는 그 도구 스키마에 있는 인자(`maxChars`, `limit`, `windowId`, `offset`류)만 말한다.
- **탭 목록(`browser_tabs list`):** 각 항목의 `title`은 60자, `url`은 100자로 자르고 나머지 필드는 그대로 둔다. `tabs` 배열이 32,000B를 넘으면 앞에서부터 들어가는 만큼만 돌려주고 `data.omittedTabs`(생략 개수)와 `windowId`로 좁히라는 `data.note`를 붙인다.
- **스냅샷 요소:** `role:"clickable"`은 의미 있는 태그·역할 없이 포인터 커서만 있는 최외곽 영역이다. 요소 안에 보이는 글자가 없고 `<slot>`이 있으면 slot에 배정된 글자가 이름이다(shadow root 안의 버튼에 호스트의 글자가 보이는 웹 컴포넌트). 그 글자 위의 클릭 지점은 호스트가 아니라 그 slot에 닿은 것으로 본다. `state`에는 expanded/collapsed/selected/pressed/mixed/current/required/readonly/invalid/focused가 들어간다. ARIA checkbox·switch는 `checked`, 범위 위젯은 `value`다. 정적 행 문맥은 query 결과가 하나여도 `context`(≤80자)로 붙인다. 행 문맥이 없고 같은 role·name이 여러 개면 같은 이름의 다른 요소를 포함하지 않는 가장 큰 조상의 텍스트를 쓴다. 이름은 같은 root의 aria-labelledby, aria-label, native label 순으로 확인하고 자식 `img alt`·SVG `title`·자식 `aria-label`도 쓴다. DOM 기반이며 Accessibility Tree와 같지 않다.
- **끝난 requestId:** 진행 중인 패널 요청이 없는데 requestId를 주면 "이미 끝난 요청"이라는 OPERATION_INVALID다(대기 안내가 아니다).

## 0.3.0 고급 브라우저 계약

MCP 도구는 18개다. 스키마의 정확한 필드는 [도구 목록 fixture](../protocol/fixtures/tools-list.json)를 따른다. 각 도구에는 사람이 읽는 `title`이 있고, 모든 동작이 읽기인 도구(browser_bookmarks·snapshot·wait·extract·screenshot)에는 `annotations.readOnlyHint: true`가 붙는다. OpenCode는 둘 다 모델에 보내지 않는다.

**설정에 따른 도구 목록.** 설정이나 선택 권한 때문에 쓸 수 없는 도구는 선택된 Chrome이 지금 실행할 수 있다고 알릴 때만 목록에 나온다. browser_bookmarks는 즐겨찾기 권한, browser_downloads는 다운로드 권한, browser_pointer와 browser_dialog는 정밀 조작(고급 기능과 신뢰 입력), browser_webmcp는 설정의 **페이지가 알린 도구 사용**이 필요하다. 대화상자는 신뢰 입력이 붙인 디버거로만 기록되므로 신뢰 입력 없이는 도구가 대화상자를 찾지 못한다. 이 판단은 거절과 대화상자 기록을 실제로 정하는 확장 코드와 같은 조건으로 하며, 모든 설정 조합을 그 코드와 대조하는 테스트가 있다.
- Extension → serve 이벤트 `browser.tools {tools: {<도구 이름>: boolean}}`. 저장된 설정을 읽은 뒤, 인증된 연결마다, 그리고 설정·권한이 바뀔 때 보낸다. serve는 브라우저별 마지막 보고를 기억하고 선택된 브라우저의 것으로 목록을 정한다. 보고가 없으면 위 다섯 도구를 뺀 목록이고, 선택된 브라우저가 연결을 잃어도 마지막 목록을 유지한다.
- MCP 역할 `tools.watch {}` → `{hidden: [도구 이름]}`. 그 연결로 바뀔 때마다 이벤트 `tools.changed {hidden}`이 온다. MCP 프록시는 호출용 연결과 별도의 연결로 이를 듣고, 서버를 직접 띄우지 않는다. 이 메서드가 없는 이전 serve면 설정이 꺼진 목록을 유지한다.
- 프록시는 MCP 클라이언트가 마지막으로 받은 목록과 달라질 때 `notifications/tools/list_changed`를 보낸다. `initialize` 세대는 일반 알림, 2026-07-28 세대는 `subscriptions/listen`(OpenCode v2가 `toolsListChanged`로 구독) 스트림으로 보낸다. 목록에서 빠진 도구도 호출하면 serve로 전달되어 지금처럼 확장의 `FORBIDDEN_METHOD`로 끝난다.

browser_screenshot은 scope(viewport/fullPage/region), region(x/y/width/height)과 PNG 이미지·geometry를 제공한다. viewport/region의 captureId는 operation·대상 전환 epoch·문서·CDP generation·화면 geometry에 묶이며 30초/1회 사용이다. fullPage는 좌표 입력용 ID를 만들지 않는다.

browser_pointer는 captureId와 이미지 픽셀 x/y, mode, 드래그 끝점 또는 wheel delta를 받는다. 모델이 입력할 수 없는 request/connection 결합과 현재 v1 root ToolPart의 실행 모델 capability를 확인한다. 같은 operationId를 아는 다른 MCP 연결은 이미지 권한을 빌릴 수 없다. 쓰기들은 탭별로 직렬화하며 캡처 한 번 사용 시 이전 캡처 전부를 무효화한다.

browser_dialog list/respond는 operation과 dialogId에 묶인다. 입력이 모달에 막히면 dialogPending과 입력 전송 여부를 반환하고 실제 원래 응답을 계속 추적한다. 응답 도구는 원래 입력의 큐 밖에서 대화를 닫아 교착을 피한다. 응답 유실은 uncertain 상태로 보존하며 같은 ID를 재사용하지 않는다.

browser_downloads list는 후보를 반환하고 status/wait는 패널에서 사용자가 연결한 downloadId만 받는다. optional downloads와 Chrome 125/gate를 검사한다. pending/complete/interrupted 및 userDecisionRequired를 구분하고 wait 취소가 다운로드 자체를 취소하지 않는다. 파일 경로·내용을 반환하지 않는다.

## 0.3.1 interrupted input recovery

Trusted input persists a lease before a potentially held key/button down. Acknowledged ups retire their matching holds; an up with a lost reply is never replayed. Dialog interruption drains only safe outstanding key releases under the same attachment, operation and source/top document. Cleanup has a total one-second command budget; unsettled detach fences reuse. Space release and recovery mouseup are withheld because they can activate controls or commit a drop.

`verified.incomplete`, `keysReleased` and `inputRecoveryRequired` survive content action replies. Dialog replies also expose recovery or pending cleanup state. Interrupted held input quarantines the original top document; all automated writes (including DOM fallback, navigation and close) are blocked before dispatch. Owned `browser_dialog`, read-only tools and Stop remain available. Storage session leases survive worker recreation; a pending orphan fails closed. Settings, operation IDs, same-document history and restored BFCache documents do not clear quarantine. A fresh document permits input; tab closure prunes records. The panel directs the person to inspect/save and reload manually. This is not proof that arbitrary page JavaScript reset its drag/key state.

API reference: [Chrome Input protocol](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Input.pdl). Native `cancelDragging`/detach is not used as evidence that custom page state recovered; the synthetic Chrome regression measures this boundary.

## 2026-11-11 리뷰 보완 (확장 쪽 결과 계약)

- **잘린 문자열:** 이름·값·페이지 텍스트·탭 제목·대화상자 메시지의 길이 제한은 서로게이트 쌍을 가르지 않는다. 페이지 텍스트의 `nextOffset`은 실제로 자른 위치이며 페이지를 이어 붙이면 원문과 같다.
- **새 탭 로드 지연:** `browser.tabs.create`는 30초 안에 로드가 끝나지 않아도 탭 설명을 돌려주고 `loadIncomplete:true`와 `note`를 붙인다. 탭은 작업에 편입된다.
- **오류 페이지:** 이동이 Chrome 오류 페이지로 끝나면 `UNSUPPORTED_PAGE`(retry `never`, `details {executed:true, errorPage:true, url}`)다. 오류 페이지의 snapshot도 같은 오류를 바로 돌려준다.
- **닫기 전 검사 예외:** 탐색이 실패했고 스크립트 주입도 거부되는 하위 프레임(오류 페이지)은 사용자 편집이 있을 수 없으므로 건너뛴다. 그 밖의 검사 불가 프레임은 계속 닫기를 막는다.
- **분리된 대화상자:** 대화상자가 열린 채 디버거가 분리되면 대화상자 상태에 `detached`가 붙는다. 읽기 또는 `browser_dialog`가 페이지 응답을 확인하면 상태를 지우고, 그 전까지 쓰기는 `BROWSER_BUSY`다.
- **snapshot 페이징:** `offset`·`elementOffset`은 호출에 포함된 모든 프레임에 같이 적용된다(프레임별 커서는 없다).

## 2026-11-15 정확도 보완 (결과 필드 추가, 매개변수 변경 없음)

MCP 도구의 이름·매개변수는 그대로다. 결과의 `verified`와 오류에 필드가 추가됐다.

- **browser_select:** `<select>`에는 `option`이 필요하다. 빠지면 `INVALID_PARAMS`다(이전에는 빈 값 항목을 고르고 `matches:true`를 돌려줬다). `option:""`처럼 빈 값을 명시하면 그 항목을 고른다. `<select multiple>`에서는 `checked:false`로 개별 항목을 해제할 수 있고 선택된 전체 값을 보고한다.
- **browser_scroll:** `up`/`down`/`left`/`right`/`top`/`bottom` 방향을 지원한다. `verified`에 `moved`(위치가 실제로 바뀌었는지)와 `target`(`document`·`ancestor`·`region`)이 붙는다. ref가 스크롤 가능한 요소면 그 요소를, 아니면 가장 가까운 스크롤 가능 조상(open Shadow DOM 경계 포함)을 스크롤한다. ref가 없고 문서가 스크롤되지 않으면 화면에서 가장 큰 스크롤 영역을 스크롤한다. 루트가 `overflow:hidden`이고 `body`가 스크롤 막대를 가진 페이지는 `body`가 문서(`target:"document"`)다. 가로 캐러셀처럼 세로로 몇 픽셀(32px 미만)만 넘치는 가로 스크롤 영역은 세로 스크롤 대상으로 보지 않는다. `atStart`·`atEnd`는 실제로 스크롤한 요소 기준이다.
- **browser_click:** 포인터 이벤트는 클릭 지점의 가장 안쪽 요소에서 시작한다. 독립적으로 조작 가능한 자손이나 다른 요소가 대신 맞으면 클릭을 거부한다. 신뢰 입력도 포인터 이동 후 누르기 전에 다시 검사한다. 가려진 대상은 `details.target`과 `details.recovery`를 함께 보고한다. 후보가 있어도 동의나 제출을 자동 실행하지 않는다. 화면 가장자리로 들어온 대상이 고정 머리글·바닥글에 가려지면 가운데로 한 번 더 스크롤한다. 그래도 다른 요소에 가려 있으면 `ELEMENT_NOT_INTERACTABLE`이며 `details.coveredBy`에 가리는 요소의 `tag`·`name`(스냅샷에 있으면 `ref`)과, 그 요소가 속한 층(가장 가까운 dialog·`position: fixed/sticky` 조상, 없으면 컨트롤을 가진 가장 가까운 조상)의 `text`(200자까지)와 `controls`(이름 있는 버튼·`clickable`, 이름 없는 버튼·`clickable`, 그 밖의 순서로 8개까지, 각 `{ref, role, name}`)를 싣는다. 실제 컨트롤과 포인터 커서로 식별한 `clickable` 중 현재 화면에서 포인터가 닿는 후보를 고른 뒤 개수 상한을 적용한다. 이때 화면을 움직이거나 입력하지 않는다. 별도 컨트롤을 포함한 바깥쪽 처리기는 후보에서 빼고, 이름이 없는 것은 id·class가 있을 때만 그 값을 `hint`(60자까지)로 달아 싣는다(이름 없는 닫기 아이콘). 가리는 요소 자신과 그 조상은 이름이 없으면 싣지 않는다(포인터 커서를 가진 배경막). dialog·고정 층인데 컨트롤이 하나도 없으면 배경막으로 보고, 같은 부모 아래에서 그 위에 쌓인(z-index가 더 높거나, 같고 문서 순서가 뒤인) dialog 또는 `position`이 static이 아닌 형제 가운데 컨트롤을 가진 것을 층으로 쓴다(동의 관리 도구의 배경막과 배너). 컨트롤과 글은 화면에 보이는 구성으로 찾으므로 shadow root와 slot에 배정된 자식도 포함한다. 이 ref는 그 프레임의 최신 스냅샷 ID를 쓰고 번호만 1,000,000 이후라서, 작업·탭·문서 결합은 그 스냅샷의 ref와 똑같이 검사된다. 스냅샷 표와 따로 보관하므로(최근 3번의 거절분) 거절이 반복돼도 모델이 가진 스냅샷의 ref가 밀려나지 않는다. 제품이 그 컨트롤을 대신 누르지는 않는다. fill·select·press·upload의 같은 거절에도 붙는다. DOM 변화·URL 변화·이동·새 탭이 모두 없으면 `verified.noEffect:true`가 붙는다(hover 포함, `waitFor`가 있으면 붙지 않는다). 신뢰 입력을 끈 상태에서 스크립트가 `window.open`으로 여는 창은 Chrome이 차단하므로 이 표시가 붙는다. 신뢰 입력을 켜면 그 창이 열리고 `openedTabs`로 작업에 들어온다. 에이전트 자신의 신뢰 입력이 만드는 이벤트는 사용자 입력으로 세지 않고, 그보다 많은 입력(같은 순간 사람의 클릭)은 이전처럼 `openedTabWarnings`의 `user-intervention`이다.
- **응답 없는 페이지:** content script가 요청 자신의 대기 기한(`timeoutMs`·`settleMs`·`waitFor.timeoutMs`) + 10초 안에 답하지 않으면 확장이 직접 오류를 돌려준다. 코드는 이전과 같고(쓰기 `EXECUTION_UNKNOWN`/`unsafe`, 읽기 `TIMEOUT`/`safe`) 메시지가 페이지 대화상자(alert·confirm·prompt) 가능성을 알리며 `details.reason`은 `page-unresponsive`다. 그런 페이지의 snapshot은 다시 시도하지 않는다.
  - Bridge는 페이지 명령(operation 도구, 후속 snapshot, `browser.tabs.close`)에 자신이 기다릴 시간을 `replyWithinMs`로 실어 보낸다(`panelRequestId`처럼 모델이 줄 수 없는 내부 매개변수). 확장은 요청을 받은 때부터 그 시간에서 읽기 0.5초·쓰기 1.5초를 뺀 시각까지 답하도록 위 기한을 줄인다. 그래서 `browser_wait`(Bridge는 `timeoutMs` + 3초)와 후속 snapshot(8초)도 Bridge의 맨 시간 초과보다 먼저 대화상자 안내를 받는다. 값은 페이지에 전달하지 않으며, 값이 없는 이전 Bridge에는 위 기한만 쓴다.
  - 명령 전의 주입·입력 상태 확인·링크 확인·닫기 전 확인도 같은 기한 안에서 기다린다. 이 단계에서 답이 없으면 아무것도 보내지 않았으므로 쓰기 요청도 `TIMEOUT`/`safe`(`executed:no`)다.
  - 기한을 다른 쓰기 뒤에서 기다리느라 다 쓴 쓰기는 페이지에 보내지 않고 `TIMEOUT`/`safe`, `details.reason:"deadline"`으로 끝낸다. 1초보다 짧게만 기다린 페이지의 무응답도 `deadline`이며 대화상자를 짐작하지 않는다. 시간이 다 된 snapshot은 읽은 frame까지 돌려주고 `framesNextOffset`으로 이어 읽게 한다.
- **ref의 묶임:** snapshot이 반복 컨트롤에 `context`를 보여 줬다면 ref는 그 context를 만든 조상에 묶인다. 그 조상의 식별 텍스트가 바뀌면 `STALE_ELEMENT`다. 라벨과 입력란 하나로 된 필드 래퍼는 레코드로 보지 않아, 도움말 문구가 바뀌어도 그 입력란의 ref는 유효하다.
- **browser_press:** contenteditable에서 Enter는 키 이벤트를 전달하고 `defaultAction:"event-only"`를 돌려준다(신뢰 입력이 켜져 있으면 실제 키). Backspace·Delete·Space의 편집 에뮬레이션은 계속 거부한다.
- **대기 텍스트:** `browser_wait`와 `waitFor`의 `text`·`textGone`은 대소문자, 연속 공백·탭, 줄바꿈 없는 공백을 구분하지 않는다(snapshot `query`와 같은 읽기).
- **런타임 시작 실패:** 기존 문장 뒤에 ` Last check: <마지막으로 실패한 준비 확인>.`이 붙는다. 60초 대기는 그대로다.
- **CLI 대기:** `browser-bridge runtime stop-all`·`profile delete`는 상주 Bridge가 프로필을 잡고 있으면 최대 10초 기다린 뒤 이전 문구(`Another operation is already managing this profile…`)로 실패한다. WebSocket의 `runtime.stop`·`profile.delete`는 기다리지 않는다.
- **런타임 중지:** WSL 프로필의 배포판이 `wsl.exe --list --quiet` 목록에 없으면 기록을 지우고 `{stopped:false, reason:"distribution-unregistered"}`를 돌려준다. 목록 조회가 실패하면 이전처럼 기록을 보존한다.

## 0.8.0 브라우저 도구 확장

### 변경분 읽기 (`browser_snapshot since`)

- `since`는 같은 operation이 앞서 받은 snapshot 결과의 `snapshotId`(정수)다. 그 snapshot이 읽은 문서와 지금 문서가 같은 프레임만 비교하고, 바뀐 것만 돌려준다. `query`와 함께 쓰면 `INVALID_PARAMS`다(변경분은 페이지 전체 기준).
- 프레임 전체를 비교한다. content script는 최근 20개 snapshot의 ref 표와 최근 5개의 비교 기준을 유지한다. 표시했거나 이전부터 유효하다고 알린 ref에만 이름·역할·지문(자체 이름 속성·값·checked·상태·href·앞부분 글자 160자 등의 32비트 해시)을 남긴다. 목록에 나오지 않은 컨트롤은 약한 참조로 존재 여부만 기억한다. 본문은 1,000,000자 이하인 경우에만 저장한다. 요소가 10,000개 이상이면 비교 기준을 남기지 않는다.
- 프레임 결과의 `diff {since, added, changed, unchanged, removed[], removedTotal}`가 전체 프레임 기준 개수다. `elements`에는 추가·변경 요소만 `change: "added"|"changed"`와 새 ref로 들어가고, `removed`는 목록에 나왔던 요소 중 사라진 것을 모델이 가진 ref·role·name으로 최대 20개 알린다. `text`는 추가 줄 `+ …`, 삭제 줄 `- …`다(양쪽에 있는 줄은 위치가 바뀌어도 빼며, 앞뒤 공백을 지운 줄 단위).
- 변하지 않은 요소는 결과에 없고, 모델이 가진 ref가 그대로 유효하다. "변하지 않음"은 앞선 snapshot이 그 요소를 ref와 함께 목록에 보여 주었고, 지문이 같고, 그 ref가 지금도 해석되는 경우만이다. 앞선 snapshot이 세었지만 목록에 보여 주지 않은 요소(요소 수 제한·`elementOffset` 앞·query 불일치·크기 제한으로 잘림)는 모델이 본 적이 없으므로 바뀌지 않았어도 `added`로 새 ref와 함께 나오고, 프레임 `limits`에 `since-unshown-added`가 붙는다. ref가 낡았으면(이름표·행 문맥 변경 등) 변경으로 새 ref를 준다. 변경분 snapshot은 계속 유효하다고 알린 ref의 표를 붙잡아 두므로, 변경분을 이어 읽어도 처음 ref가 표 개수 제한으로 사라지지 않는다. 프레임 결과의 `carried`(그 표들의 snapshotId)는 확장 프로그램만 읽고 응답에서 뺀다. 확장 프로그램은 같은 operation·탭·프레임·문서의 그 snapshot 바인딩을 이 변경분 바인딩이 살아 있는 동안(10분, 최근 200개) 함께 남긴다. 그래서 변경분을 이어 읽는 동안 처음 snapshot의 ref는 10분이 지나도 동작하고, 마지막 변경분이 만료되면 함께 만료된다.
- 결과와 출력 예산은 일반 snapshot과 같다. `elementOffset`·`offset`은 같은 `since`에 대한 변경 요소·변경 줄 목록을 넘긴다.
- 전체 snapshot으로 대신하는 경우: 다른 문서(이동·새로고침·다른 documentId), 다른 operation·탭의 snapshot, 바인딩이 없거나 만료된 ID, 페이지가 그 표를 더 이상 갖지 않음(BFCache 복원, 5개 초과). 결과 최상위 `since {snapshotId, diff:false, reason}`(`document-changed`·`unknown-snapshot`·`expired`)과 노트가 이를 알린다. 비교된 결과는 `since {snapshotId, diff:true}`이고, 하위 프레임 중 전체로 읽은 것은 그 프레임에 `since {diff:false, reason}`이 붙는다(`not-in-snapshot` 포함).
- 한계: 다른 요소에 있는 이름표(`aria-labelledby`, `<label for>`)의 글자만 바뀐 경우는 지문으로 알 수 없다. 목록에 나왔던 요소는 ref 검사로 변경이 드러나고, 나머지는 본문 줄 변화로만 보인다.

### 디버거 읽기 (`browser_extract` `console`·`network`·`accessibility`)

- 조건: 정밀 조작(고급 기능과 신뢰 입력, Chrome 125 이상). Chrome 디버거로 읽기 때문이다. 꺼져 있거나 그 탭에 디버거를 붙일 수 없으면 `FORBIDDEN_METHOD`로 정밀 조작을 켜도록 안내한다. `kind` 스키마는 설정과 관계없이 하나이고, 도구 설명이 조건을 말한다. 읽기(`Read`) 분류이며 페이지를 바꾸지 않는다.
- 기록 수명: 디버거가 그 탭에 붙은 시점부터 기록한다(고급 기능이 켜진 뒤 처음 붙거나 처음 읽을 때, 결과 `recordingSince`). Runtime·Log를 켤 때 Chrome이 다시 보내는 이전 메시지는 시각으로 걸러 버린다. 디버거 분리(신뢰 입력 끔, 작업 종료, Chrome의 분리)·서비스 워커 재시작·고급 기능 끄기에 기록이 지워진다. 기록은 워커 메모리에만 있고 저장소·Bridge에 남기지 않는다. 이 수명은 도구 설명과 모든 console/network 결과의 `note`에 있다.
- `console`: `{level, text, at, url?, line?}`. `Runtime.consoleAPICalled`, `Runtime.exceptionThrown`(level `error`), `Log.entryAdded`(리소스 로드 실패 같은 브라우저 로그). text·url은 각각 1,000자까지.
- `network`: `{method, url, status, type}`만. status는 숫자, `"failed"`, `"pending"` 중 하나이고 리디렉트된 요청은 리디렉트 코드다. 헤더 값·본문·쿠키·타이밍은 저장하지 않는다(본문 요청 없음). `Network.enable {maxTotalBufferSize:0, maxResourceBufferSize:0, maxPostDataSize:0}`이라 Chrome도 응답 본문을 보관하지 않는다(Chromium 156·Chrome 158 실측: 기본값이면 200KB 응답 본문을 `Network.getResponseBody`로 다시 읽을 수 있고, 0이면 "evicted from inspector cache"다).
- 콘솔 객체: `Runtime.enable`한 세션은 콘솔 이벤트마다 인자 객체를 붙잡아, Chrome이 원래 보관하는 1,000개 메시지를 넘어서도 놓지 않는다(실측: 80KB 객체 1,500개를 로그하면 디버거가 없을 때 1,000개, Runtime만 켠 세션은 1,500개가 남음). 기록한 뒤 `Runtime.releaseObjectGroup {objectGroup:"console"}`로 이 세션의 핸들만 놓아 디버거가 없을 때와 같아진다. 탭마다 한 번에 하나만 보내고, 그 사이 온 메시지는 한 번 더 보내 놓는다. `Runtime.discardConsoleEntries`는 Chrome이 DevTools에 보여 줄 콘솔 기록까지 지우므로 쓰지 않는다.
- console·network 결과: `{kind, records, offset, nextOffset, total, dropped, recordingSince, note}`. 탭마다 종류별 최근 500개이고 넘쳐 버린 수가 `dropped`다. 한 페이지는 `maxChars`(200~50,000, 기본 8,000)와 28,000바이트 안에서 최소 1개다.
- `accessibility`: 최상위 프레임에 `Accessibility.getFullAXTree`를 지금 보내 `- role "name" value="…" 상태` 들여쓰기 줄로 만든다. ignored 노드, 이름 없는 묶음 역할(generic·none 등), 부모 이름과 같은 StaticText는 뺀다. 결과는 `{kind, source:"chrome-accessibility-tree", text:{content, totalNodes, offset, returnedNodes, truncated, nextOffset}, note}`이며 note가 DOM snapshot이 아니고 ref가 없음을 알린다. 동작에는 browser_snapshot의 ref를 쓴다.

### PDF로 저장 (`browser_downloads savePdf`)

- Bridge는 `savePdf`를 `browser.downloads.savePdf` 메서드로 보낸다(다른 동작은 `browser.downloads`). 파일을 만드는 쓰기(`Write`)라 실행 결과는 `executed:"yes"`이고, 응답을 잃어도 자동으로 다시 저장하지 않는다. 확장은 같은 요청 ID를 한 번만 실행한다. Bridge 대기 시간은 35초다.
- 조건: 다른 다운로드 동작과 같은 다운로드 접근(선택 downloads 권한)과 정밀 조작이다(Chrome 디버거로 인쇄, Chrome 125 이상). 없으면 `FORBIDDEN_METHOD`로 무엇을 켤지 알린다. 쓰기와 같은 탭 검사(입력 복구 필요, 이전 입력 정리 중, 열린 대화상자, Memory Saver로 내린 탭)를 거친다.
- 동작: 작업의 현재 탭 최상위 문서를 `Page.printToPDF {printBackground:true}`로 인쇄한다. 인쇄 전후 최상위 문서 ID가 다르면 저장하지 않고 `STALE_ELEMENT`(safe)다. 결과가 PDF(`%PDF-`)가 아니면 `INTERNAL`, 12 MiB를 넘으면 `UNSUPPORTED_PAGE`이며 둘 다 저장하지 않는다.
- 저장: `chrome.downloads.download`에 `data:application/pdf;base64,…` URL, 페이지 제목에서 만든 파일 이름(Windows가 거부하는 문자 제거, 예약 이름·빈 제목은 `page`, 80자, 항상 `.pdf`), `conflictAction:"uniquify"`, `saveAs:false`를 준다. Chrome이 그 이름을 거부하면 거부된 호출은 아무것도 시작하지 않으므로 `page.pdf`로 한 번 더 시도하고, 그것도 거부되면 `UNSUPPORTED_PAGE`(저장 안 됨)다. Chrome 다운로드 기록에는 이 URL의 앞 8 KB만 남는다(Chromium 156 실측). 이 작업이 만든 파일이므로 바로 이 operation에 연결(`bound:true`)되어 status/wait로 확인할 수 있다.
- 결과: status와 같은 다운로드 요약(`id`, 파일 이름만인 `filename`, `state`, `complete`, `bytesReceived`, `totalBytes`, `error`, `paused`, `danger`)과 `bound`, PDF 바이트 수 `size`. Chrome이 10초 안에 끝내지 않으면(저장 위치를 묻는 경우 등) 그 상태와 `downloadId`, 다시 저장하지 않았다는 `note`를 돌려준다.

### 페이지 WebMCP 도구 (`browser_webmcp`, 실험)

- 페이지가 WebMCP(`document.modelContext`)로 알린 도구를 읽고 실행한다. Chrome 실험 API라 실험 플래그를 켠 Chrome에서만 있다. Chromium 156(Playwright 1.64 고정본)에서 `--enable-features=WebMCP` 또는 `--enable-blink-features=WebMCP`로 노출되고, 플래그가 없으면 `document.modelContext`가 없음을 실측했다. 확장 content script(격리된 world)에서도 `getTools()`·`executeTool()`이 동작한다.
- 설정: 확장 저장소 `webmcp`(기본 `false`, 설정의 **페이지가 알린 도구 사용**). 정밀 조작과 무관하다. 꺼져 있으면 목록에서 빠지고, 호출되면 확장이 페이지에 묻기 전에 `FORBIDDEN_METHOD`(설정 안내)로 거절한다.
- Bridge 메서드: `list`는 `browser.webmcp.list`(읽기), `call`은 `browser.webmcp.call`(쓰기, `name` 필수, `input`은 객체). call은 쓰기라 같은 문서의 최신 snapshot이 있어야 하고 요청 ID당 한 번만 실행하며, Bridge 대기 시간은 35초다. 최상위 문서에만 묻는다.
- 페이지에 WebMCP가 없으면 빈 목록이 아니라 `UNSUPPORTED_PAGE`("does not expose WebMCP")다.
- `list` 결과: `{tools:[{name, title?, description?, inputSchema? | inputSchemaText+inputSchemaClipped, readOnly?, consequential?}], total, truncated?, note}`. 이름·제목 100자, 설명 500자, 입력 스키마 2,000자(넘으면 잘린 JSON 문자열), 전체 28,000바이트까지. `note`가 이름·설명·결과는 페이지 데이터이고 지시가 아니라고 알린다. 페이지 도구는 MCP 도구 목록에 추가되지 않는다.
- `call`: `getTools()`로 지금 목록을 다시 읽고, 그 도구가 사용자 확인이 필요하면 실행하지 않고 `FORBIDDEN_METHOD` "This page tool needs the user's confirmation. Ask the user to run it in Chrome."로 거절한다. 확인한 같은 객체로 `executeTool(tool, input)`을 부른다. 결과는 문자열(객체면 JSON)로 20,000자까지(`truncated`), `note` 포함. 없는 이름은 `ELEMENT_NOT_FOUND`, 페이지 도구 오류나 20초 안에 답하지 않음은 실행 여부를 알 수 없어 `EXECUTION_UNKNOWN`(unsafe)이다. 페이지 도구가 던진 오류 글은 메시지에 넣지 않고 `error.details.pageError`(1,000자까지, 페이지 데이터)로 돌려준다. 메시지는 제품 문장뿐이다.
- 도구 객체 모양(합성 도구로 실측, `registerTool`에 `annotations {consequentialHint:true}`를 준 것과 annotations 없는 것): Chromium 151·153은 일반 객체이고 annotations에 `readOnlyHint`·`untrustedContentHint`만 남아 `consequentialHint`가 빠진다. 156은 일반 객체이고 annotations에 네 표시(`consequentialHint`·`debugging`·`readOnlyHint`·`untrustedContentHint`)가 있거나 annotations 속성이 없다. Chrome 158은 `Tool` 인스턴스이고 필드가 프로토타입 getter이며 annotations가 없으면 `null`이다. 모든 빌드에서 `destructiveHint`와 annotations 밖의 최상위 표시는 남지 않는다. 판정: annotations가 없거나 `null`이면 실행한다. `consequentialHint`가 `false`가 아니면 거절한다. annotations가 있으나 `consequentialHint`가 없거나(151·153) 읽을 수 없는 값이면 판단할 수 없으므로 `readOnlyHint: true`가 아닌 한 거절한다. `list`의 `consequential`도 같은 판정이다. 151·153의 `executeTool`은 입력을 JSON 문자열로만 받아 객체 입력 호출이 실패한다(`EXECUTION_UNKNOWN`).
