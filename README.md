# AgentBrowser

Windows Chrome에서 **OpenCode, Pi, OMP**에 작업을 맡기고 사이드 패널에서 결과를 확인하거나 중단할 수 있습니다. 지금 쓰는 Chrome 탭과 기존 로그인 환경을 그대로 사용합니다. Windows와 WSL의 에이전트를 같은 Windows Bridge에 연결합니다.

## 처음 사용하기

[GitHub Releases](https://github.com/jihoon22-lee/agent-browser/releases)에서 Windows x64 ZIP과 같은 버전의 체크섬을 받습니다.
해시를 확인하고 임시 폴더에 전체 압축을 푼 뒤 **AgentBrowser-Setup.exe**를 실행합니다.
기본 설치 위치는 `%LOCALAPPDATA%\AgentBrowser`입니다. Chrome에는 실제 설치 폴더 아래 `extension`을 로드합니다.
업데이트는 새 ZIP의 설치 관리자에서 기존 설치를 선택하고, 완료 후 Chrome 확장을 새로고침합니다.

설치만 마쳤다면 **Chrome 확장 로드 → 토큰 페어링 → 패널의 실행 환경 선택 → 새 세션** 순서로 진행합니다.
실행할 버튼과 명령은 [설치·첫 연결 안내](README-install.md)와 [사용 안내](docs/user-guide.md)에 있습니다.
세 하네스 중 하나를 설치하고 해당 CLI에서 먼저 모델과 인증을 설정하세요. Pi 또는 OMP만 있어도 됩니다. AgentBrowser 자체에는 별도 Node.js·Rust·Python 설치가 필요하지 않습니다.

| 필요한 정보 | 문서 |
|---|---|
| 설치 위치, Chrome 연결, 업데이트·제거 | [설치 안내](README-install.md) |
| 첫 작업, 세션·모델, 첨부·질문·권한·중단·내보내기 | [사용 안내](docs/user-guide.md) |
| 하네스별 공식 기준선·지원 기능·버전 변경 이력 | [호환성 매트릭스](docs/compatibility.md) |
| 연결/실행/모델 오류와 진단 | [문제 해결](docs/troubleshooting.md) |
| 버전별 변경과 제한 | [CHANGELOG](CHANGELOG.md) |
| 저장·전송되는 데이터와 보안 신고 | [보안 안내](SECURITY.md) |
| 제품 라이선스 | [MIT LICENSE](LICENSE) |

## 지원 범위

- Windows x64 Bridge와 Chrome MV3 확장. 공식 기준선 **OpenCode v2.2+**, **Pi 1.8+**, **OMP 19.8+** 및 런타임 프로토콜 계약 프로브 기반 연속 버전 지원을 제공합니다(OpenCode v1은 v0.13.0에서 지원 종료). 외부 서버와 CLI 연결은 OpenCode v2 전용입니다.
- 탭·페이지 읽기/조작, 작업 탭 고정, 중단과 타임라인, Windows/WSL 자동 실행.
- ARIA 선택 항목 조작, 가린 창의 닫기 후보 안내, 새 문구·요소·필드 상태로 완료 확인 및 중단된 작업의 수동 재개.
- 선택 요소로 커맨드·스킬 초안 작성, 여러 탭의 표를 CSV·Markdown으로 저장, 집계한 진단 정보 내보내기.
- 끝난 답변을 플레이북·예약·페이지 감시로 바로 잇고, 멈춘 자동화를 대화에서 고쳐 다시 저장.
- [누르기 전에 물어보기](docs/user-guide.md#누르기-전에-물어보기): 결제·송금·주문 확정은 기본으로 한 번씩 확인하고, 묻지 않거나 제출·삭제까지 묻도록 바꿀 수 있습니다.
- 같은 Chrome에서 하네스를 섞어 최대 4개 대화를 서로 다른 탭에서 진행합니다. Pi·OMP는 AgentBrowser가 만든 대화만 관리하고 목록에서 지워도 원본은 보존합니다. 압축·파일 변경·자동화 등은 해당 기능이 있는 OpenCode에서 표시합니다.
- 사용자 영역 설치, Startup 등록, 수동 업데이트와 소유 파일·프로세스만 제거.

현재는 시험 배포입니다. 결정적 브라우저·API·설치 검증과 실제 모델 판단은 구분합니다.
실제 모델 작업 수행과 배포 대상 환경은 사용자 검증 대상으로 남아 있습니다. 닫힌 Shadow DOM·canvas 내부의 DOM 탐색, OS 대화상자, 대화형 터미널은 지원하지 않습니다. 이미지와 실제 도구 호출을 확인한 OpenCode·Pi에서는 조건부로 좌표 입력이 가능합니다.
세부 호환성은 [하네스 호환성 매트릭스](docs/compatibility.md)(자동 생성 전체표), [OpenCode v2 심층 노트](docs/opencode-v2-compatibility.md), [Pi·OMP 심층 노트](docs/harness-compatibility.md), 실행 증거는 [상태](docs/status.md)를 확인하세요.

## 개발·검증·배포

[개발 안내](CONTRIBUTING.md)에서 시작하세요. 요구사항은 [handoff](docs/handoff.md), 작업 규칙은 [AGENTS.md](AGENTS.md)입니다.
[아키텍처](docs/architecture.md), [프로토콜](docs/protocol.md), [화면·테마 설계](docs/ui-design.md), [테스트](docs/testing.md),
[패키징·PR·CI·Release 절차](docs/installation.md)를 따릅니다.

`extension/`은 Chrome 확장, `bridge/`는 Windows exe, `protocol/`은 내부 계약,
`scripts/`와 `tests/`는 빌드·설치·검증 도구입니다. CI는 모델을 호출하지 않습니다.
