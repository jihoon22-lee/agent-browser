# OpenCode v2.4.5 지원 및 리치 이벤트 UX · A2UI 고도화 (`v0.7.0`)

상태: Phase 1–3 구현·로컬 및 라이브 검증 완료 (2026-12-06). 설계 결정 8건 확정 완료. 요구사항 원장은 [handoff.md](../handoff.md), 호환성 실측은 [opencode-v1-compatibility.md](../opencode-v1-compatibility.md)·[opencode-v2-compatibility.md](../opencode-v2-compatibility.md), 검증 기록은 [status.md](../status.md)를 따른다.

## 확정된 설계 결정

1. **호환성:** v1/v2 자동 감지 듀얼 어댑터(기존 v1.18~1.19 유지 + v2.4+ 지원).
2. **서버 실행·수명 관리:** 기본은 Bridge가 프로필별 `opencode serve` 직접 관리 + `External` 프로필로 기존 `opencode service` 연결 지원.
3. **MCP 전송·설정:** Bridge MCP stdio 유지. 감지 버전에 따라 v2는 `mcp.servers.browser`(`disabled: false`), v1은 `mcp.browser`(`enabled: true`) 생성.
4. **`experimental` API 정책:** `/openapi.json` 기능 감지 + 안전 폴백 하이브리드(`instructions/entries` → `synthetic`, `session/:id/log` → `/api/event`+`resync`, `job`/`skill`/`usage/limits`/`artifacts` 감지 시 활성화).
5. **v2 리치 이벤트 UX:** `LiveActivityDock` v2 정밀 시각화(TTFT·도구 인자 프리뷰·`tool.progress`·압축 라이브·v2 하단 인박스/작업), 실행 중 `Steer`/`Queue` 인박스 UI, 백그라운드 `Job` 트레이 + `[백그라운드로 보내기]`, 3단계 `Revert` 스테이징 배너, 저장 권한(`permission/saved`) 관리 + Git(`vcs`) 배지 + 실시간 비용/예산 게이지.
6. **A2UI & `Form` 통합:** `Form` ↔ A2UI 통합 렌더러(`when` 조건부 분기 포함) + `instructions/entries`·네이티브 스킬 + 선별 신규 위젯(`DiffPreview`, `ArtifactEmbed`, `StepList` — 기본 프롬프트 경량 유지).
7. **A2UI 액션 회신:** `POST /api/session/:id/prompt` + `metadata({ source: "a2ui", ... })`, 패널 내 컴팩트 A2UI 액션 칩 표시, 실행 중 기본 `steer`.
8. **PR·릴리스 단위:** Phase 1(`feat/v2-core`), Phase 2(`feat/v2-rich-ux`), Phase 3(`feat/v2-a2ui`) 각각 독립 PR·CI(Linux+Windows) 후 `main` 순차 병합, Phase 3 완료 후 `v0.7.0` 1회 Release 게시.

## Phase 1: OpenCode v2 코어 호환 (`feat/v2-core`)

- [x] `docs/reference/opencode-2.4.5-openapi.json`, `docs/opencode-v2-compatibility.md`, 본 계획 문서 작성 및 `AGENTS.md`/`docs/handoff.md` 정합 갱신
- [x] Bridge v1/v2 자동 감지·실행(`--pure` 분기, `--server` attach)·헬스(`/api/info`, `/openapi.json`)·MCP(`/api/mcp` 배열, `mcp.servers.browser`)·활성 세션(`/api/session/active`)·진단
- [x] Installer(`Discovery.cs`, `InstallerEngine.cs`, `Jsonc.cs`) & PowerShell(`installer-common.ps1`, `setup.ps1`) v2 버전 감지 및 `mcp.servers.browser` 병합/제거
- [x] Extension `AgentClient` 추상화 + `OpenCodeV1Adapter` + `OpenCodeV2Adapter` (`/api/*`, `location[directory]`, `/api/event`, `capabilities`, `model`/`agent` 전환, `instructions/entries`+`synthetic` 폴백)
- [x] Service Worker(`panel-requests.ts`, `vision-evidence.ts`) & Side Panel(`use-workbench.ts`, `workbench-state.ts`, `Workbench.tsx`, 기본 `Form` 카드) `AgentClient` 전환
- [x] Phase 1 검증(Bridge/Extension TDD, 합성 v2 E2E, 실제 격리 WSL `opencode v2.4.5` API/스트림 통합 테스트, 기존 v1 회귀) → PR #1 → CI → `main` 병합

## Phase 2: 리치 v2 이벤트 UX · 디자인 (`feat/v2-rich-ux`)

- [x] Durable Session Log (`/api/experimental/session/:id/log?after=seq&follow=true`) 무손실 재연결 및 폴백
- [x] `LiveActivityDock` v2 정밀 시각화(TTFT, `tool.input.delta`, `tool.progress`, `compaction` 라이브, v2 하단 인박스/작업) + Bridge MCP `notifications/progress` 연동 검증
- [x] 실행 중 `Steer` / `Queue` 인박스 UI (컴포저 전송 모드·대기 칩 전환/취소)
- [x] 백그라운드 작업(`Job`) 트레이 + `[백그라운드로 보내기]` (`POST /background`)
- [x] 3단계 `Revert` 스테이징 미리보기 배너 (`stage`/`commit`/`clear`)
- [x] 저장된 권한(`permission/saved`) 관리 서랍 + 작업 공간 Git(`vcs`) 배지 + 실시간 비용/예산(`usage.updated`/`usage/limits`) 게이지
- [x] Phase 2 검증(Vitest, Playwright E2E, 320/440px × Latte/Mocha WCAG 4.5:1 대비 & PNG 육안 확인) → PR #2 → CI → `main` 병합

## Phase 3: A2UI v2 심화 통합 & `v0.7.0` 릴리스 (`feat/v2-a2ui`)

- [x] `Form` ↔ A2UI 통합 렌더러 (6종 필드, `when` 조건부 분기, `external` 보안 가드, A2UI 토큰·라이트 DOM 공유)
- [x] `instructions/entries` 기반 A2UI/브라우저 컨텍스트 관리 + 네이티브 스킬 활성화(`POST /experimental/session/:id/skill`, `session.skill.activated`)
- [x] A2UI 액션 회신(`POST /prompt` + `metadata({ source: "a2ui" })` + 컴팩트 액션 칩 + 실행 중 `steer`)
- [x] 선별 신규 A2UI 위젯 3종(`DiffPreview`, `ArtifactEmbed`, `StepList`) + `SKILL.md` 및 서버 이벤트 자동 카드 연동
- [x] 버전 `0.7.0` 승격, 실제 WSL `opencode v2.4.5` + Zen 무료 모델 라이브 검증, 문서 갱신 → PR #3 → CI → `main` 병합 → `v0.7.0` GitHub Release 게시·검증·정리
