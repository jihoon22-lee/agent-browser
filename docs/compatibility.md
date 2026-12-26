<!-- AUTO-GENERATED from protocol/compatibility.json by scripts/generate-compatibility-doc.mjs — DO NOT EDIT DIRECTLY -->

# 하네스 버전 호환성 및 지원 기능 매트릭스

> 기준 매니페스트: `protocol/compatibility.json` (갱신일: 2026-12-26) · 자동 생성 스크립트: `scripts/generate-compatibility-doc.mjs`

AgentBrowser는 특정 버전 번호에 고정되지 않고, 실행 시점에 각 하네스의 **필수 프로토콜 계약(OpenAPI · Pi RPC · OMP ACP)** 을 직접 프로브해 공식 기준선 이후의 신규 버전도 연속 지원합니다.
사용 중인 버전과 기능 지원 여부는 Chrome 사이드 패널 상단의 호환성 배지, 확장 설정, 또는 `diagnose.cmd` / `browser-bridge.exe doctor --json`에서 바로 확인할 수 있습니다.
설치·사용 안내와 문제 해결은 [사용 가이드](./user-guide.md), [브라우저 기능 안내](./browser-capabilities.md), [문제 해결](./troubleshooting.md)을 참고하세요.

## 1. 하네스별 공식 기준선 및 실측 검증 라인

| 하네스 | 프로토콜 | 공식 기준선 | 실측 검증 마이너 라인 | 최근 실측 스냅샷 | 비고 |
| --- | --- | --- | --- | --- | --- |
| **OpenCode** | OpenCode v2 HTTP/SSE + MCP | `2.2.0+` | `2.2.x` ~ `2.6.x` | `2.6.7` (2026-12-26) | OpenCode v1은 v0.13.0부터 지원이 종료되었습니다. OpenCode v2.2 이상으로 업그레이드하세요. |
| **Pi** | Pi RPC (stdio) + Extension API + MCP | `1.8.0+` | `1.8.x` ~ `1.12.x` | `1.12.0` (2026-12-26) | 필수 계약 충족 시 신규 버전 연속 호환 |
| **OMP** | OMP ACP v1 (stdio) + MCP | `19.8.0+` | `19.8.x` | `19.8.14` (2026-12-26) | 필수 계약 충족 시 신규 버전 연속 호환 |

## 2. 4상태 호환성 판정 기준

| 상태 | 패널 배지 | 판정 조건 | 동작 방식 |
| --- | --- | --- | --- |
| **검증됨** (`verified`) | `검증됨` | 공식 기준선 이상 + 실측 검증 마이너 라인 + 필수 계약 통과 | 정상 실행. 선택 기능은 런타임 프로브 결과에 따라 자동 활성화 |
| **호환 · 미검증** (`compatible`) | `호환` | 공식 기준선 이상 + 미검증 신규 마이너/메이저 + 필수 계약 통과 | 정상 실행. 사이드 패널·진단에서 신규 버전 호환 상태 표시 |
| **지원 종료 구버전** (`legacy`) | `구버전` | 공식 기준선 미만 + 필수 계약 통과 | 경고와 함께 실행 허용. 일부 최신 기능은 제한·미지원 |
| **미지원** (`incompatible`) | `미지원` | OpenCode `1.x` 또는 필수 프로토콜 계약 누락 | 차단하고 누락된 계약 또는 업그레이드 경로를 명시 |

## 3. 전체 기능 지원 매트릭스 (19개 기능)

사이드 패널 기본 화면에는 현재 하네스가 지원하는 컨트롤만 표시되며, 상단 호환성 배지를 열면 아래 전체 기능의 지원 상태와 미지원 사유를 확인할 수 있습니다.

### 브라우저 제어

| 기능 | 설명 | OpenCode | Pi | OMP |
| --- | --- | --- | --- | --- |
| **브라우저 읽기·조작·일괄 실행** | 탭 연결, 스냅샷, 클릭·입력·드래그·업로드, 표 추출, 일괄 실행, 플레이북·감시(Bridge 내장) | ✓ 지원 (`v2.2.0+`) | ✓ 지원 (`v1.8.0+`) | ✓ 지원 (`v19.8.0+`) |
| **시각 좌표 조작 (Pointer)** | 이미지 입력 가능 모델과 실행 중인 호출을 대조해 캔버스·좌표 입력을 허용 | ✓ 지원 (`v2.2.0+`) | ✓ 지원 (`v1.8.0+`) | — 미지원 |
| **고위험·미저장 브라우저 확인 폼** | 미저장 탭 닫기, 페이지 이탈 경고, 고위험 클릭 전 사용자 확인 요청 | ✓ 지원 (`v2.2.0+`) | ✓ 지원 (`v1.8.0+`) | ✓ 지원 (`v19.8.0+`) |
| **Code Mode 도구 실행 (선택)** | 여러 브라우저 도구를 단일 execute 스크립트로 조합 실행(기본 꺼짐) | ✓ 지원 (`v2.2.0+`) | — 미지원 | — 미지원 |

<details>
<summary>브라우저 제어 상세 사유 및 버전별 변경 참고 (3)</summary>

- **시각 좌표 조작 (Pointer) (OMP)**: OMP ACP 프로토콜은 도구 호출별 실제 실행 모델 정보를 제공하지 않아 시각 좌표 입력을 허용하지 않습니다.
- **Code Mode 도구 실행 (선택) (Pi)**: Pi는 확장 API로 브라우저 도구를 직접 노출하며 OpenCode 전용 Code Mode를 사용하지 않습니다.
- **Code Mode 도구 실행 (선택) (OMP)**: OMP는 ACP 세션의 직접 MCP 도구를 사용하며 OpenCode 전용 Code Mode를 사용하지 않습니다.

</details>

### 대화 · 실행

| 기능 | 설명 | OpenCode | Pi | OMP |
| --- | --- | --- | --- | --- |
| **모델·추론 강도(Variant) 선택** | 하네스에 연결된 모델 목록과 추론 강도/Variant를 패널에서 전환 | ✓ 지원 (`v2.2.0+`) | ✓ 지원 (`v1.8.0+`) | ✓ 지원 (`v19.8.0+`) |
| **에이전트·실행 모드 전환** | 세션에서 사용할 에이전트 또는 실행 모드를 선택·전환 | ✓ 지원 (`v2.2.0+`) | — 미지원 | ✓ 지원 (`v19.8.0+`) |
| **실행 중 추가 지시 (Steer / Queue)** | 응답 진행 중 추가 지시를 즉시 끼워 넣거나 대기열에서 관리·취소 | ✓ 지원 (`v2.2.0+`) | — 미지원 | — 미지원 |
| **무손실 세션 로그 재생** | 네트워크·패널 재연결 시 durable.seq 기준으로 누락된 스트림 이벤트를 재생 | ✓ 지원 (`v2.2.0+`) | — 미지원 | — 미지원 |

<details>
<summary>대화 · 실행 상세 사유 및 버전별 변경 참고 (6)</summary>

- **에이전트·실행 모드 전환 (Pi)**: Pi RPC는 별도의 에이전트·실행 모드 전환 API를 제공하지 않습니다.
- **실행 중 추가 지시 (Steer / Queue) (Pi)**: Pi RPC는 실행 중 인박스 대기열(steer/queue) 관리 UI를 제공하지 않습니다.
- **실행 중 추가 지시 (Steer / Queue) (OMP)**: OMP ACP는 실행 중 인박스 대기열(steer/queue) 관리 UI를 제공하지 않습니다.
- **무손실 세션 로그 재생 (OpenCode 폴백)**: 미지원 시 /api/event + 메시지 재조회로 폴백
- **무손실 세션 로그 재생 (Pi)**: Pi는 재연결 시 RPC get_messages로 전체 대화 이력을 복원합니다.
- **무손실 세션 로그 재생 (OMP)**: OMP는 재연결 시 ACP session/load 재생으로 대화 이력을 복원합니다.

</details>

### 질문 · 권한

| 기능 | 설명 | OpenCode | Pi | OMP |
| --- | --- | --- | --- | --- |
| **에이전트 질문·입력 폼** | 에이전트가 요청한 선택·입력·확인 질문에 패널에서 응답 | ✓ 지원 (`v2.2.0+`) | ✓ 지원 (`v1.8.0+`) | ✓ 지원 (`v19.8.0+`) |
| **도구 실행 권한 승인** | 셸·파일 등 도구 실행 전 일회성/항상 허용 또는 거절 응답 | ✓ 지원 (`v2.2.0+`) | ✓ 지원 (`v1.8.0+`) | ✓ 지원 (`v19.8.0+`) |
| **저장된 권한 규칙 조회·삭제** | 세션·워크스페이스에 영구 저장된 권한 규칙 목록을 확인하고 삭제 | ✓ 지원 (`v2.2.0+`) | — 미지원 | — 미지원 |

<details>
<summary>질문 · 권한 상세 사유 및 버전별 변경 참고 (2)</summary>

- **저장된 권한 규칙 조회·삭제 (Pi)**: Pi RPC는 영구 저장된 권한 규칙 목록 API를 제공하지 않습니다.
- **저장된 권한 규칙 조회·삭제 (OMP)**: OMP ACP는 영구 저장된 권한 규칙 목록 API를 제공하지 않습니다.

</details>

### 작업 도구 · 자동화

| 기능 | 설명 | OpenCode | Pi | OMP |
| --- | --- | --- | --- | --- |
| **세션 지시문·A2UI 가이드 주입** | 브라우저 대상 탭 정보와 A2UI 생성형 카드 가이드를 키 단위로 주입·갱신 | ✓ 지원 (`v2.2.0+`) | ◐ 제한 지원 (`v1.8.0+`) | ◐ 제한 지원 (`v19.8.0+`) |
| **커맨드·스킬 활성화·셸 실행** | 슬래시 커맨드 실행, 스킬 1급 활성화, 모델 호출 없는 단독 셸 실행 | ✓ 지원 (`v2.2.0+`) | — 미지원 | — 미지원 |
| **커맨드·스킬 파일 직접 저장** | 패널에서 프롬프트·워크플로를 .opencode 커맨드/스킬 파일로 미리보기 후 직접 저장 | ✓ 지원 (`v2.2.0+`) | ◐ 제한 지원 (`v1.8.0+`) | ◐ 제한 지원 (`v19.8.0+`) |
| **변경 Diff·되돌리기·Git 브랜치·프로젝트 전환** | 세션 파일 Diff 확인, 3단계 되돌리기, Git 브랜치 배지, 프로젝트 폴더 전환 | ✓ 지원 (`v2.2.0+`) | — 미지원 | — 미지원 |
| **백그라운드 작업·아티팩트 관리** | 진행 중인 도구 백그라운드 전환, 백그라운드 작업 취소, 세션 아티팩트 조회 | ✓ 지원 (`v2.2.0+`) | — 미지원 | — 미지원 |
| **사용량 한도·컨텍스트 상세 조회** | 토큰·비용 집계, 워크스페이스 예산 한도, 세션 컨텍스트 점유율 상세 조회 | ✓ 지원 (`v2.2.0+`) | ◐ 제한 지원 (`v1.8.0+`) | ◐ 제한 지원 (`v19.8.0+`) |
| **OpenCode 서버 예약 자동화** | 주기·cron·지정 시각 서버 예약 자동화 생성·일시정지·즉시실행·삭제 (내장 플레이북·감시는 전 하네스 공통) | ✓ 지원 (`v2.3.1+`) | — 미지원 | — 미지원 |

<details>
<summary>작업 도구 · 자동화 상세 사유 및 버전별 변경 참고 (20)</summary>

- **세션 지시문·A2UI 가이드 주입 (OpenCode 폴백)**: 미지원 시 POST /api/session/{id}/synthetic (resume=false) 폴백
- **세션 지시문·A2UI 가이드 주입 (Pi)**: 별도 키별 지시문 API 대신 프롬프트 전송 시 브라우저·A2UI 컨텍스트를 함께 전달합니다.
- **세션 지시문·A2UI 가이드 주입 (OMP)**: 별도 키별 지시문 API 대신 프롬프트 전송 시 브라우저·A2UI 컨텍스트를 함께 전달합니다.
- **커맨드·스킬 활성화·셸 실행 (Pi)**: Pi RPC는 OpenCode의 /command·스킬 활성화·단독 /shell API를 제공하지 않습니다.
- **커맨드·스킬 활성화·셸 실행 (OMP)**: OMP ACP는 OpenCode의 /command·스킬 활성화·단독 /shell API를 제공하지 않습니다.
- **커맨드·스킬 파일 직접 저장 (OpenCode 폴백)**: 미지원 시 미리보기와 복사 전용 모드로 전환
- **커맨드·스킬 파일 직접 저장 (Pi)**: 원격 파일 쓰기 API가 없어 미리보기와 클립보드 복사로 저장을 안내합니다.
- **커맨드·스킬 파일 직접 저장 (OMP)**: 원격 파일 쓰기 API가 없어 미리보기와 클립보드 복사로 저장을 안내합니다.
- **변경 Diff·되돌리기·Git 브랜치·프로젝트 전환 (Pi)**: Pi RPC는 세션 Diff·되돌리기·VCS 상태·프로젝트 전환 API를 제공하지 않습니다.
- **변경 Diff·되돌리기·Git 브랜치·프로젝트 전환 (OMP)**: OMP ACP는 세션 Diff·되돌리기·VCS 상태·프로젝트 전환 API를 제공하지 않습니다.
- **백그라운드 작업·아티팩트 관리 (Pi)**: Pi RPC는 백그라운드 작업·아티팩트 목록 API를 제공하지 않습니다.
- **백그라운드 작업·아티팩트 관리 (OMP)**: OMP ACP는 백그라운드 작업·아티팩트 목록 API를 제공하지 않습니다.
- **사용량 한도·컨텍스트 상세 조회 (Pi)**: 메시지별 토큰·비용은 표시하지만 서버별 예산 한도·컨텍스트 상세 API는 제공하지 않습니다.
- **사용량 한도·컨텍스트 상세 조회 (OMP)**: 서버별 예산 한도·컨텍스트 상세 API는 제공하지 않습니다.
- **사용량 한도·컨텍스트 상세 조회 (OpenCode `v2.4.6` 추가)**: GET /api/experimental/session/{id}/context/usage 및 context/raw 추가
- **OpenCode 서버 예약 자동화 (OpenCode)**: OpenCode 2.3.1 미만(2.2.x·2.3.0)에서는 서버 예약 자동화 API가 없어 내장 플레이북·감시만 표시됩니다.
- **OpenCode 서버 예약 자동화 (Pi)**: OpenCode 서버 예약 자동화 API는 OpenCode v2.3.1+ 전용입니다. AgentBrowser 내장 플레이북·감시는 Pi에서도 사용할 수 있습니다.
- **OpenCode 서버 예약 자동화 (OMP)**: OpenCode 서버 예약 자동화 API는 OpenCode v2.3.1+ 전용입니다. AgentBrowser 내장 플레이북·감시는 OMP에서도 사용할 수 있습니다.
- **OpenCode 서버 예약 자동화 (OpenCode `v2.3.1` 추가)**: /api/experimental/automation 경로 최초 도입 (2.2.7·2.3.0 미포함, 2.3.1부터 확인)
- **OpenCode 서버 예약 자동화 (OpenCode `v2.5.1` 변경)**: Automation.Info.running 필드 및 subagent 대상 model 지정 추가

</details>

### 실행 환경

| 기능 | 설명 | OpenCode | Pi | OMP |
| --- | --- | --- | --- | --- |
| **외부 실행 서버 연결 (원격·수동)** | 이미 실행 중인 HTTP/Basic Auth 서버에 URL·인증 정보로 직접 연결 | ✓ 지원 (`v2.2.0+`) | — 미지원 | — 미지원 |

<details>
<summary>실행 환경 상세 사유 및 버전별 변경 참고 (2)</summary>

- **외부 실행 서버 연결 (원격·수동) (Pi)**: Pi는 Bridge가 관리하는 로컬/WSL stdio RPC 프로세스로만 실행합니다.
- **외부 실행 서버 연결 (원격·수동) (OMP)**: OMP는 Bridge가 관리하는 로컬/WSL stdio ACP 프로세스로만 실행합니다.

</details>

## 4. 버전별 기능 변경 타임라인

### OpenCode

| 버전 | 구분 | 요약 | 상세 내용 |
| --- | --- | --- | --- |
| `1.x` | 지원 종료 | **OpenCode v1 지원 종료 (AgentBrowser v0.13.0)** | non-/api 경로(v1.18~1.19) 어댑터를 제거하고 v2.2+ 업그레이드 안내로 차단합니다. 기존 설치의 mcp.browser 설정 이전 경로는 유지합니다. |
| `2.2.0` | 기준선 | **OpenCode v2 공식 기준선** | /api/* v2 HTTP/SSE 계약, 키별 세션 지시문(instructions/entries), Code Mode, MCP 2026-07-28 확인 폼, 파일 직접 저장(fs/write), 무손실 로그, 인박스·작업·아티팩트·권한·VCS 지원 (2.2.7 실측 139 경로) |
| `2.3.1` | 추가 | **서버 예약 자동화(/api/experimental/automation) 도입** | 2.3.0(139 경로)까지 없던 /api/experimental/automation 생성·조회·일시정지·재개·즉시실행·삭제 경로가 2.3.1(142 경로)부터 추가됨 |
| `2.4.6` | 추가 | **컨텍스트 사용량 상세 API 도입** | 2.4.5(166 경로)까지 없던 GET /api/experimental/session/{id}/context/usage·context/raw 경로가 2.4.6(168 경로)부터 추가됨 |
| `2.5.1` | 변경 | **예약 자동화 실행 상태 및 시크릿·MCP App 리소스 확장** | Automation.Info.running 필드, /api/experimental/secret 및 /api/experimental/mcp/{server}/app/* 경로 추가 (171 경로) |
| `2.6.0` | 추가 | **세션 자산·음성·임시 작업 위치 연산 추가** | 기존 v2 계약을 유지하며 세션 자산(session.asset.*), 예약 작업 변경, 음성 연산이 추가됨 (2.6.7 실측 174 경로) |

### Pi

| 버전 | 구분 | 요약 | 상세 내용 |
| --- | --- | --- | --- |
| `1.8.0` | 기준선 | **Pi 공식 기준선** | Pi RPC(--mode rpc), 확장 API registerMcpServer, get_available_thinking_levels, get_messages, agent_settled 계약 (1.8.0~1.9.1 확장 API 34개 실측) |
| `1.10.0` | 변경 | **Pi 확장 API 확장 (34 → 36개)** | 기존 RPC·registerMcpServer 계약을 유지하며 1.10.0~1.12.0에서 확장 API가 36개로 확장됨 (Windows·WSL 실측) |

### OMP

| 버전 | 구분 | 요약 | 상세 내용 |
| --- | --- | --- | --- |
| `19.8.0` | 기준선 | **OMP 공식 기준선** | OMP ACP v1(omp acp), initialize + loadSession, configOptions(모델·추론·모드), elicitation/create 및 session/request_permission (19.8.0·19.8.11·19.8.14 동일 계약 실측) |

## 5. 실측 스냅샷 기록

아래 버전은 격리된 환경에서 LLM 호출 없이(`scripts/compat-probe.mjs`) 프로토콜 계약과 선택 기능을 직접 실측해 매니페스트와 일치함을 확인했습니다.

### OpenCode (10개 스냅샷)

| 버전 | 마이너 라인 | 실측일 | 플랫폼 | 비고 |
| --- | --- | --- | --- | --- |
| `2.2.7` | `2.2.x` | 2026-12-26 | linux | 기준선 2.2.x 실측 (139 경로·511 스키마, automation·context/usage 미포함) |
| `2.3.0` | `2.3.x` | 2026-12-26 | linux | 2.3.0 실측 (139 경로, automation 미포함) |
| `2.3.1` | `2.3.x` | 2026-12-26 | linux | 2.3.1 실측 (142 경로, /api/experimental/automation 최초 도입 확인) |
| `2.3.2` | `2.3.x` | 2026-12-26 | linux | 2.3.x 최신 실측 (142 경로·532 스키마) |
| `2.4.0` | `2.4.x` | 2026-12-26 | linux | 2.4.0 실측 (146 경로) |
| `2.4.5` | `2.4.x` | 2026-12-06 | linux, windows | v2 기준 명세 실측 (166 경로·593 스키마) |
| `2.4.6` | `2.4.x` | 2026-12-26 | linux | 2.4.x 최신 실측 (168 경로·612 스키마, context/usage 최초 도입 확인) |
| `2.5.1` | `2.5.x` | 2026-12-26 | linux, windows | 2.5.x 최신 실측 (171 경로·626 스키마, Automation.Info.running 포함) |
| `2.6.3` | `2.6.x` | 2026-12-19 | linux, windows | 2.6.3 Windows·WSL 명세 일치 및 스트림 실측 |
| `2.6.7` | `2.6.x` | 2026-12-26 | linux | 2.6.x 최신 실측 (174 경로·642 스키마, 세션 자산 포함) |

### Pi (5개 스냅샷)

| 버전 | 마이너 라인 | 실측일 | 플랫폼 | 비고 |
| --- | --- | --- | --- | --- |
| `1.8.0` | `1.8.x` | 2026-12-26 | linux | 기준선 1.8.0 실측 (확장 API 34개, registerMcpServer·thinking_levels 확인) |
| `1.9.1` | `1.9.x` | 2026-12-26 | linux | 1.9.x 최신 실측 (확장 API 34개) |
| `1.10.0` | `1.10.x` | 2026-12-26 | linux, windows | 1.10.0 실측 (확장 API 36개, Windows·WSL E2E 검증) |
| `1.11.0` | `1.11.x` | 2026-12-26 | linux | 1.11.0 실측 (확장 API 36개) |
| `1.12.0` | `1.12.x` | 2026-12-26 | linux | 1.12.0 최신 실측 (확장 API 36개) |

### OMP (3개 스냅샷)

| 버전 | 마이너 라인 | 실측일 | 플랫폼 | 비고 |
| --- | --- | --- | --- | --- |
| `19.8.0` | `19.8.x` | 2026-12-26 | linux, windows | 기준선 19.8.0 실측 (ACP v1, loadSession, configOptions mode/thought_level) |
| `19.8.11` | `19.8.x` | 2026-12-26 | linux | 19.8.11 로컬 설치본 실측 |
| `19.8.14` | `19.8.x` | 2026-12-26 | linux | 19.8.14 최신 실측 |

## 6. 세부 계약 부록 (OpenAPI · Pi RPC · OMP ACP)

### 필수 런타임 계약

#### OpenCode

| 계약 ID | 종류 | 대상 | 역할 |
| --- | --- | --- | --- |
| `api-info` | `openapi` | `GET /api/info` | 서버 버전 및 기본 정보 확인 |
| `session-crud` | `openapi` | `GET/POST /api/session` | 세션 목록·생성 |
| `session-prompt` | `openapi` | `POST /api/session/{sessionID}/prompt` | 프롬프트 전송 |
| `session-messages` | `openapi` | `GET /api/session/{sessionID}/message` | 대화 이력 조회 |
| `session-active` | `openapi` | `GET /api/session/active` | 활성 실행 상태 조회 |
| `session-interrupt` | `openapi` | `POST /api/session/{sessionID}/interrupt` | 실행 중단 |
| `event-stream` | `openapi` | `GET /api/event` | 실시간 SSE 이벤트 스트림 |
| `model-catalog` | `openapi` | `GET /api/provider, GET /api/model` | 공급자·모델 카탈로그 조회 |
| `mcp-status` | `openapi` | `GET /api/mcp` | 브라우저 MCP 서버 연결 확인 |

#### Pi

| 계약 ID | 종류 | 대상 | 역할 |
| --- | --- | --- | --- |
| `ext-register-mcp` | `pi-ext` | `pi.registerMcpServer` | 워커 확장 API로 브라우저 MCP 서버 등록 |
| `rpc-get-state` | `pi-rpc` | `get_state` | 세션 ID 및 현재 모델 상태 조회 |
| `rpc-models` | `pi-rpc` | `get_available_models` | 사용 가능한 모델 목록 조회 |
| `rpc-messages` | `pi-rpc` | `get_messages` | 세션 대화 이력 조회 |
| `rpc-prompt-abort` | `pi-rpc` | `prompt, abort` | 프롬프트 전송 및 중단 |

#### OMP

| 계약 ID | 종류 | 대상 | 역할 |
| --- | --- | --- | --- |
| `acp-init-v1` | `omp-acp` | `initialize (protocolVersion=1, agentInfo.name=omp)` | ACP v1 핸드셰이크 |
| `acp-load-session` | `omp-acp` | `agentCapabilities.loadSession === true` | 대화 이력 복원(session/load) |
| `acp-session-new` | `omp-acp` | `session/new (mcpServers)` | 세션 생성 및 브라우저 MCP 연결 |
| `acp-prompt-cancel` | `omp-acp` | `session/prompt, session/cancel` | 프롬프트 전송 및 취소 |

### 기능별 사용 계약 매핑

| 기능 | OpenCode 계약 | Pi 계약 | OMP 계약 |
| --- | --- | --- | --- |
| **브라우저 읽기·조작·일괄 실행** | `MCP tools/* (browser / agentbrowser)` | `pi.registerMcpServer(agentbrowser) + MCP tools/*` | `ACP session/new\|load mcpServers + MCP tools/*` |
| **시각 좌표 조작 (Pointer)** | `GET /api/model capabilities.input + GET /api/session/{id}/message + GET /api/session/active` | `Pi RPC get_state/get_available_models + 실행 중 tool_execution 이벤트 대조` | `ACP session/update에 호출별 모델 메타데이터 없음` |
| **고위험·미저장 브라우저 확인 폼** | `MCP 2026-07-28 input_required + GET /api/form (sessionID=global)` | `Bridge 확인 폼 + Pi RPC extension_ui_request` | `Bridge 확인 폼 + ACP elicitation/create` |
| **Code Mode 도구 실행 (선택)** | `mcp.servers.agentbrowser.codemode=true + AGENT_BROWSER_CODEMODE=1` | `OpenCode v2 전용 설정` | `OpenCode v2 전용 설정` |
| **모델·추론 강도(Variant) 선택** | `GET /api/provider, GET /api/model, POST /api/session/{id}/model` | `Pi RPC get_available_models, set_model, get_available_thinking_levels, set_thinking_level` | `ACP session/new configOptions(model/thought_level) + session/set_config_option` |
| **에이전트·실행 모드 전환** | `GET /api/agent, POST /api/session/{id}/agent` | `Pi RPC 미제공` | `ACP configOptions(category=mode) + session/set_config_option` |
| **실행 중 추가 지시 (Steer / Queue)** | `GET/PATCH/DELETE /api/session/{id}/inbox, POST /prompt delivery=steer\|queue` | `OpenCode v2 전용` | `OpenCode v2 전용` |
| **무손실 세션 로그 재생** | `GET /api/experimental/session/{id}/log?after=<seq>&follow=true` | `Pi RPC get_messages 스냅샷 복원` | `ACP session/load 이력 재생` |
| **에이전트 질문·입력 폼** | `GET /api/form, POST /api/session/{id}/form/{fid}/reply, DELETE /api/session/{id}/form/{fid}` | `Pi RPC extension_ui_request (input/select/confirm/editor)` | `ACP elicitation/create` |
| **도구 실행 권한 승인** | `GET /api/permission/request, POST /api/session/{id}/permission/{rid}/reply` | `Pi RPC extension_ui_request (confirm)` | `ACP session/request_permission (일회성 허용·거절)` |
| **저장된 권한 규칙 조회·삭제** | `GET/DELETE /api/permission/saved` | `OpenCode v2 전용` | `OpenCode v2 전용` |
| **세션 지시문·A2UI 가이드 주입** | `PUT/DELETE /api/experimental/session/{id}/instructions/entries/{key}` | `Pi RPC prompt 컨텍스트 병합` | `ACP session/prompt 컨텍스트 병합` |
| **커맨드·스킬 활성화·셸 실행** | `GET /api/command, POST /api/session/{id}/command, GET /api/skill, POST /api/experimental/session/{id}/skill, POST /api/session/{id}/shell` | `OpenCode v2 전용` | `OpenCode v2 전용` |
| **커맨드·스킬 파일 직접 저장** | `POST /api/experimental/fs/write (application/octet-stream)` | `미리보기 + 복사 전용` | `미리보기 + 복사 전용` |
| **변경 Diff·되돌리기·Git 브랜치·프로젝트 전환** | `GET /api/session/{id}/diff, POST /api/session/{id}/revert/stage\|commit, GET /api/vcs, GET /api/project` | `OpenCode v2 전용` | `OpenCode v2 전용` |
| **백그라운드 작업·아티팩트 관리** | `GET /api/experimental/job, POST /api/session/{id}/background, GET /api/experimental/artifacts` | `OpenCode v2 전용` | `OpenCode v2 전용` |
| **사용량 한도·컨텍스트 상세 조회** | `GET /api/experimental/usage/limits (2.2+), GET /api/experimental/session/{id}/context/usage (2.4.6+)` | `Pi RPC 메시지 토큰 메타데이터` | `ACP 기본 이력 요약` |
| **OpenCode 서버 예약 자동화** | `GET/POST/DELETE /api/experimental/automation (+ pause/resume/run)` | `OpenCode v2.3.1+ 전용` | `OpenCode v2.3.1+ 전용` |
| **외부 실행 서버 연결 (원격·수동)** | `profile kind=external + HTTP Basic Auth (/api/*)` | `로컬/WSL stdio 전용` | `로컬/WSL stdio 전용` |
