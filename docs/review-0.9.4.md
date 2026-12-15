# v0.9.4 코드 리뷰와 검증 기록

기준은 v0.9.3의 제품 코드가 있는 `eeb69d7`이다. 검토 범위는 MCP 입력 검증과 묶음 실행, Windows Bridge와 Chrome 확장 사이의 명령 전달, DOM 및 신뢰 입력, 스냅샷·추출, 패널의 작업 표시·재개·저장, 설치·업데이트다. 변경된 동작은 [프로토콜](./protocol.md)과 [사용 안내](./user-guide.md)에 정리했다.

## 조작을 잘못 전달할 수 있었던 지점

먼저 이벤트가 실제로 발생했는지, 원래 값이 보존됐는지, 도구의 응답이 페이지 상태와 일치하는지를 따로 검사했다. 대상과 이벤트를 고정한 합성 화면은 결함이 발생하는 조건을 확인하는 용도다. 이 화면에서의 재현율로 일반 웹사이트에서 오조작할 확률을 추정할 수 없다.

### 우선 수정 · 독립된 하위 버튼 클릭

부모 중앙에 별도 버튼이 겹치면 신뢰 입력이 그 버튼에 전달됐다. 기존 실패 200/200회, 후보 실패 0/200회. 마우스 이동 뒤에도 실제 대상을 다시 검사하고 하위 컨트롤이면 누르지 않는다.

[extension/src/content/actions.ts](../extension/src/content/actions.ts) · [Windows 회귀 G01 · G01b](../tests/e2e/action-guards.spec.ts)

### 우선 수정 · 입력 원복 뒤 이전 값 제출

페이지가 입력값을 되돌릴 때 묶음의 다음 클릭이 이전 값을 제출했다. 기존 실패 100/100회, 후보 실패 0/100회. 실제 값이 맞지 않으면 해당 단계와 묶음을 실패로 표시하고 멈춘다.

[bridge/src/server/router/batch.rs](../bridge/src/server/router/batch.rs) · [Windows 회귀 G02](../tests/e2e/action-guards.spec.ts)

### 우선 수정 · 부분 목록에서 동명 대상 선택

목록의 첫 부분에 후보가 하나뿐이면 화면의 다른 동명 항목을 놓쳤다. 기존 실패 100/100회, 후보 실패 0/100회. 검색을 끝까지 확인하지 못하면 실행을 거절하고 최신 참조 선택을 요구한다.

[bridge/src/server/router/find.rs](../bridge/src/server/router/find.rs) · [Windows 회귀 G03](../tests/e2e/action-guards.spec.ts)

### 우선 수정 · 비활성화된 선택란 변경

직전 입력의 change 처리로 잠긴 선택란에 값이 들어갔다. 기존 실패 100/100회, 후보 실패 0/100회. 직전 입력을 확정한 뒤 대상의 연결과 활성 상태를 다시 확인한다.

[extension/src/content/actions.ts](../extension/src/content/actions.ts) · [Windows 회귀 G04](../tests/e2e/action-guards.spec.ts)

### 우선 수정 · 선택 항목의 제출값 교체

모양과 이름이 같을 때 체크박스나 라디오 버튼의 제출값이 바뀌어도 이전 참조가 유효했다. 기존 실패 200/200회, 후보 실패 0/200회. 제출값을 항목 식별에 사용해 변경 전 참조를 거절한다.

[extension/src/content/refs.ts](../extension/src/content/refs.ts) · [Windows 회귀 G05 · G05b](../tests/e2e/action-guards.spec.ts)

### 우선 수정 · 유니코드 숫자가 긴 번호의 일부인데도 선택됨

`𝟭`을 요청하면 번호 `2𝟭`을 고르는 문제가 있었다. 보조 평면 문자는 UTF-16 두 단위가 한 글자를 나타낸다. 첫 단위만 검사해 숫자를 구분 기호로 오인했다. 단어 양쪽의 문자를 온전히 읽어 의도하지 않은 선택을 100/100회에서 0/100회로 줄였다. 매번 전체 문자열을 복사하던 비용도 없앴다.

[extension/src/content/choices.ts](../extension/src/content/choices.ts) · [Windows 회귀 G11](../tests/e2e/action-guards.spec.ts)

### 정합성 · 선택 결과의 잘못된 성공과 동명 처리

삭제된 선택 결과를 성공으로 보거나 표시 이름을 놓치고 같은 이름의 첫 항목을 골랐다. 기존 실패 300/300회, 후보 실패 0/300회. 실제 선택 목록과 표시 이름을 확인하고 같은 우선순위에서 둘 이상이면 멈춘다.

[extension/src/content/choices.ts](../extension/src/content/choices.ts) · [Windows 회귀 G06 · G07 · G08](../tests/e2e/action-guards.spec.ts)

### 정합성 · 슬라이더 변경 누락

최댓값만 바뀌면 변경분에 표시되지 않았다. 기존 실패 100/100회, 후보 실패 0/100회. 범위 속성을 변경 비교에 포함한다.

[extension/src/content/snapshot.ts](../extension/src/content/snapshot.ts) · [Windows 회귀 G09](../tests/e2e/action-guards.spec.ts)

### 정합성 · 긴 이모지 표를 줄일 때 무한 반복

표의 글자 수 제한에 맞추기 위해 긴 제목을 반으로 줄일 때, 한 글자짜리 이모지가 계속 같은 길이로 남아 추출이 끝나지 않을 수 있었다. 문자를 자를 때마다 길이가 줄거나 반복이 끝나도록 수정했다. 수정 후 100회 모두 추출을 마쳤다.

[extension/src/content/extract.ts](../extension/src/content/extract.ts) · [Windows 회귀 G10](../tests/e2e/action-guards.spec.ts)

## 패널과 런타임에서 발견한 문제

### 정합성 · 시도와 검증 완료를 같은 상태로 표시

묶음의 실패 단계도 시도 횟수에 포함되므로 실제로 검증되지 않은 항목까지 완료로 보였다. 단계별 응답에 따라 검증·실행 보고·실패·불확실·미실행을 구분한다.

[extension/src/sidepanel/browser-activity.ts](../extension/src/sidepanel/browser-activity.ts)

### 우선 수정 · 뒤이은 조회가 중단된 클릭의 경고를 덮어씀

묶음의 클릭이 이미 전달됐을 수 있는데, 다음 조회가 시간 초과로 실패하면 재개 카드에 조회 실패만 남았다. 나중에 같은 조회가 성공하면 카드가 사라질 수도 있었다. [패널 집계](../extension/src/sidepanel/browser-activity.ts)에서 같은 요청 안의 수동 복구 안내와 불확실한 실행을 우선 표시한다. 새 사용자 요청에서 이 경고를 초기화한다. [회귀 검사](../tests/e2e/panel-tools.spec.ts)는 조회 실패 뒤에도 클릭 경고와 그 직전의 검증 단계가 유지되고 이어갈 지시가 정확한 단계를 가리키는지 확인한다.

### 정합성 · 이전 미리 보기가 편집 후 다시 표시됨

이름 충돌 확인 중 편집하면 뒤늦게 온 응답이 예전 미리 보기를 복구할 수 있었다. 미리 보기 요청 후 편집됐으면 오래된 확인 결과를 버린다.

[extension/src/sidepanel/SaveAsPanel.tsx](../extension/src/sidepanel/SaveAsPanel.tsx)

### 정합성 · 취소한 백그라운드 작업이 다시 표시됨

이전 목록 응답과 지연된 실행 이벤트가 종료 상태를 덮어쓸 수 있었다. [상태 갱신](../extension/src/sidepanel/workbench-state.ts)은 같은 작업의 시작 시각과 종료 여부를 비교해 과거 상태로 되돌리지 않는다. [목록 조회](../extension/src/sidepanel/use-workbench.ts)는 현재 세션의 마지막 요청만 받아들이고, 본문 없는 취소 응답 뒤 새로 읽는다. [취소 알림 유실과 지연 이벤트](../tests/e2e/workbench-v2.spec.ts)도 Chrome에서 재현했다.

### 호환성 · WSL 프로필의 홈 폴더가 적용되지 않음

`HOME/u`를 전달해도 WSL이 기본 홈 경로로 덮어쓰는 현상을 관찰했다. [시작 스크립트](../bridge/src/runtime/wsl.rs)는 프로필에 명시된 경로를 별도 환경 변수로 넘겨 WSL 안에서 복원한다. 기본 경로를 쓰는 프로필이나 사용자 전역 설정을 바꾸지 않는다. 실제 OpenCode 2.5.1에서 다섯 경로와 브라우저 MCP 연결을 확인했다.

### 신뢰성 · 일시적인 Windows 실행 실패

WSL에서 Windows Bridge의 버전을 확인하는 첫 시도가 실패하면 프로필을 열 수 없었다. [사전 검사](../bridge/src/runtime/interop.rs)는 기존 연결 검사와 같은 방식으로 읽기 전용 `--version`을 한 번 더 확인한다. 두 번 모두 실패하면 시작을 차단한다. 브라우저의 클릭·입력·제출은 이 경로에서 재시도하지 않는다.

### 신뢰성 · 실제 브라우저 프록시의 첫 연결 실패

Windows Chrome의 사이드 패널과 WSL OpenCode를 연결할 때, 버전 조회는 성공했지만 프록시 실행 시 WSL의 `UtilAcceptVsock` 시간 초과가 발생했다. OpenCode는 실패한 프록시를 그대로 두고, Bridge는 준비 상태를 얻지 못했다. 이 실행에서는 모델 요청과 페이지 조작이 없었다.

[시작 시 연결 검사](../bridge/src/runtime/http.rs)는 방금 띄운 관리 WSL 서버에서 해당 브라우저 등록의 전송 실패를 두 차례 확인하면 한 번만 재연결한다. 다른 등록, 인증 필요, 중지·대기 중, 이미 연결된 서버, 진단과 재사용 경로에는 재연결 요청을 보내지 않는다. 응답 코드만으로 준비 완료를 판단하지 않으며 기존 시간 제한을 유지한다. v1·v2 각각에 대해 [실패 상태와 요청 수](../bridge/src/runtime/mcp_start_tests.rs), [Windows 프록시와 WSL 연동](../bridge/tests/windows-runtime.mjs)을 확인했다.

## 합성 화면에서의 판정 기준

G01·G01b·G02·G03·G04·G05·G05b·G11은 차단해야 하는 이벤트가 실제 페이지에 발생했는지를 센다. 두 버전 모두 사례마다 100회씩 실행해 의도하지 않은 이벤트가 800/800회에서 0/800회가 됐다. G06~G09는 선택 및 변경분의 실제 값과 보고 결과를 대조했다. 종료되지 않던 G10은 기준 빌드의 반복 시험에서 제외했고, 수정 후에는 100회 종료와 행 보존을 확인했다. 이렇게 수정본에서 13가지 조건을 총 1,300회 확인했다. 최초 계획에 없던 G11은 유니코드 검토 후 추가했고, 나머지 7개 오조작 검사는 별도로 봐도 700/700회에서 0/700회다.

## 성능과 복구에 관한 판단

- 단어 경계 검사는 `a`를 4,096번 연속 쓴 단일 문자열에서 독립된 `a`가 없음을 확인했다. 두 소스의 `containsWords` 함수를 Node 24.18.0에서 각각 예열한 뒤 번갈아 15번 측정한 중앙값은 243.783ms에서 0.305ms로 줄었다. 수정본은 짧은 실행을 10개씩 묶어 1회당 시간으로 환산했다. 이 수치는 이 함수만 측정한 것이며 옵션을 선택하는 전체 시간은 아니다.
- [클릭 관찰](../extension/src/content/actions.ts)에서 내용이 없는 단순 속성 변화와 실제로 새로 표시된 문구를 구별했다. 명시적 조건이 있으면 그 조건을 우선하고, 일반 클릭은 새 문구가 보일 때만 초기 관찰을 단축한다. [늦은 이동](../extension/src/background/handlers.ts) 대기에서 이미 관찰한 시간을 최대 500ms까지 차감한다. 늦은 팝업과 탐색은 별도 회귀 검사 대상이다.
- [스냅샷](../extension/src/content/snapshot.ts)은 반환하지 않을 요소의 식별 정보 계산을 미루고, 같은 문서에서 이미 설치한 수신기를 재사용한다. 수신기가 사라졌을 때만 읽기용 스크립트를 다시 주입한다. [스냅샷 ID](../extension/src/background/dedupe.ts)는 32개씩 상한을 먼저 저장한다. Worker가 다시 시작되면 사용하지 않은 번호는 건너뛰고, 문서 연결 정보와 쓰기 중복 방지 기록은 개별 저장한다.
- 클릭이 전달됐는지와 원하는 결과가 생겼는지는 다르다. 같은 문구가 원래 보였다면 `waitFor.newText`로 출현 횟수 증가를 확인하고, 필드는 100ms 이상 간격으로 두 번 읽는다. 버튼·입력란은 이름 전체로 출현·소멸을 확인한다. 화면에 표시된 결과만으로 서버 처리가 끝났다고 단정할 수 없다.
- [재개](../extension/src/sidepanel/recovery.ts)는 사용자가 새 지시를 직접 쓰고 확인한 탭·문서를 두 번 더 확인한다. 실제 전송까지 문서가 달라지면 새 예약을 해제한다. 탭·창·문서·주소·제목·본문 앞 320자 이외의 변화까지 모두 감지하지는 못한다. 새 요청은 다시 화면을 읽도록 지시한다.
- [로컬 집계](../extension/src/sidepanel/browser-activity.ts)는 현재 세션에 불러온 호출에 한정한다. 코드 모드의 세부 결과 누락, 대기 시간, 재확인과 최종 성공을 별도로 해석한다. [템플릿](../extension/src/sidepanel/save-as.ts)에 저장한 완료 조건은 에이전트에 대한 지시이며, 실제 조건을 만족했는지는 도구 결과를 확인해야 한다.

## 시험 환경에서 발견한 오류

- Windows가 임시 포트로 배정한 6667을 Chrome이 거부해 다운로드 권한 검사에 도달하지 못했다. [시험 서버](../tests/fixtures/loopback.mjs)가 브라우저에서 사용할 수 있는 포트를 다시 배정받게 했고 브라우저 정책은 유지했다.
- Node에서 v2 API 검사와 스트리밍 검사가 공통 모듈을 찾지 못했다. [클라이언트](../extension/src/agents/opencode-v2/client.ts)에서 파일 확장자를 명시하고 CI에서 Vite 없이 검사 모듈을 불러온다.
- [합성 OpenCode 서버](../bridge/tests/fixtures/opencode-server.cjs)가 실제 프록시 없이 연결 완료라고 응답했다. Windows 런타임 검사에서는 프록시를 실제로 시작해 초기화와 Bridge 연결을 확인한다.
- WSL 시작 기록을 저장하는 데 실패하면 제품은 프로세스 종료 후 소유 파일을 정리한다. 기존 검사는 삭제된 파일을 다시 읽었다. [회귀 검사](../bridge/src/runtime/interop.rs)가 임시 폴더 안에서 소유 식별 정보를 별도로 보존해 종료와 파일 정리를 각각 확인한다.

## 측정과 배포 근거

[단일 릴리스 계획](./plans/094.md)에서 고정한 기준과 [측정 절차](./browser-quality-metrics.md)를 사용한다. 합성 화면의 인위적인 재현율·도구 지연과 공개 과제의 모델 성공 판정은 서로 다른 지표다. [상태 기록](./status.md)에 수치와 제한, 배포 근거를 별도로 남긴다.
