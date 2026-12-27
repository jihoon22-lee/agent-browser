# 브라우저 작업 지원 범위와 권한

## 하네스별 지원

OpenCode·Pi·OMP 모두 기존 Chrome에서 같은 브라우저 도구를 사용합니다. 여러 대화의 요청 한도와 탭 점유, 신뢰 입력 설정, 업로드 첨부 범위와 다운로드 권한을 공유합니다. Pi는 실제 응답 모델과 현재 도구 호출을 대조한 뒤 좌표 입력을 허용합니다. OMP는 호출별 실행 모델 근거가 없어 좌표 도구가 표시되지 않습니다. 스크린샷, DOM 조작과 PDF 저장은 그대로 지원합니다.

## 이번 후속 보완의 원인

이전 new 도구는 operationId와 일반 웹페이지의 snapshot을 모두 요구하고 HTTP(S) URL만 받았다. Chrome 새 탭 화면에서는 attach도 거부되어 시작 경로가 막혔다. 실제 MCP→Windows Bridge→확장→Chrome에서 작업 없는 new는 OPERATION_REQUIRED, attach 직후 new는 STALE_ELEMENT로 실패함을 확인했다.

이제 `browser_tabs {action:"new",url:"https://…"}`로 기존 페이지를 읽지 않고 작업을 시작할 수 있다. operationId를 주면 해당 작업에 추가하며, URL을 생략하면 about:blank다. 빈 탭에서는 `browser_navigate {operationId,url:"https://…"}`로 이동한 다음 snapshot한다. 동시 standalone new는 BROWSER_BUSY로 차단한다. 새 작업 예약은 실패/취소 시 해제하고, 응답을 잃은 생성은 자동 재실행하지 않는다.

## 기능별 점검

| 표준 작업 | 현재 지원과 사용법 | 남은 제약/권한 |
|---|---|---|
| 새 탭 생성 | new 단독으로 작업 시작, 또는 operationId로 추가. snapshot 불필요. URL 생략은 빈 탭 | HTTP(S)/about:blank만 허용. 자동 재시도 없음 |
| 탭 목록 | list, windowId 필터. tabId/windowId/index/openerTabId/status/pinned/active 메타데이터 | 선택된 연결 Chrome 프로필 범위 |
| 창별 대상 선택 | windows로 일반 창과 팝업형 창의 ID·focused·state·type 확인, list/new에 windowId 지정. 패널의 **대상**에서 팝업 창 탭을 요청 대상으로 지정 | 팝업형 창에는 탭을 만들 수 없어 Chrome이 일반 창에 만든다(작업 편입은 같음). | 창 생성·닫기·크기 변경 도구는 이번 범위 밖. 새 권한 없음 |
| 기존 탭 연결 | attach에 tabId 지정. 제한 페이지도 메타데이터 연결 후 일반 URL로 이동 가능. 이미 작업을 가진 대화가 다시 attach하면 새 작업을 만들지 않고 그 작업 안에서 switch한다(아래 "작업 식별") | chrome:// 등의 DOM/스크린샷 접근은 허용하지 않음. 다른 대화의 작업이 브라우저를 쓰는 중이면 BROWSER_BUSY |
| 작업 탭 전환 | 같은 Chrome에서 조회·검증한 HTTP(S) tabId로 명시 switch | 기존 탭과 새 탭을 오가며 사용자 전경 포커스는 바꾸지 않음 |
| 탭 닫기 | close로 현재 명시 선택한 웹 탭. tabId를 주면 그 작업이 연결·생성·편입·전환한 다른 탭을 닫고 현재 탭은 그대로 둔다 | 작업에 속하지 않은 탭은 닫지 않고 그렇다고 알린다. 다른 탭도 그 작업이 현재 문서를 읽은 적이 있어야 닫는다(아니면 전환해 snapshot하라고 안내). snapshot·폼 확인, beforeunload 유지. 편집된 입력만 걸리면 OpenCode v2에서 사용자에게 묻고 허용 시 같은 문서일 때만 닫는다. about:blank는 Chrome의 DOM 접근 거부로 검사할 수 없어 안전한 close 대상에서 제외한다. 전용 오류가 웹 페이지로 이동 후 검사하거나 그대로 열어 두도록 안내. 강제 닫기 없음 |
| 링크를 새 탭으로 | browser_click의 newTab=true + 최신 ref. 출발 페이지의 click handler를 실행하지 않고 href를 새 탭으로 엶 | 일반 HTTP(S) anchor만. download 속성, JavaScript 버튼·링크를 추측하지 않음 |
| back/forward/reload/goto | browser_navigate. history는 정확히 한 항목 이동, 완료 관찰. 결과에 도착 페이지 snapshot 포함 | 이동 전 snapshot 불필요. 링크 클릭으로 인한 이동은 navigated:true로 성공 보고 |
| 신뢰 입력(설정에서 켬) | 최상위 문서의 클릭·더블·오른쪽 클릭·마우스 올리기·끌어다 놓기·키 입력을 Chrome 디버거로 보냄. 고급 기능 off에서는 alert 확인·confirm 취소 후 결과 알림; on에서는 명시 응답 지원. 비활성 작업 탭 캡처 | 기본 꺼짐. 고급 기능 off의 하위 frame과 디버거를 쓸 수 없을 때는 일반 입력(`trusted:false`, 이유 포함). 작업이 끝나면 바로 분리. Control·Meta·Alt 조합은 전체 선택·실행 취소·다시 실행·굵게·기울임·Enter·Backspace·Home·End·화살표만 디버거로 보내고, 붙여넣기·탭 닫기 같은 그 밖의 조합은 일반 입력으로 보낸다. HTML5 끌어다 놓기 원본(draggable·이미지·링크)은 항상 일반 입력 |
| 작업 탭 묶음(선택 권한) | 작업 탭을 "AgentBrowser" 탭 그룹으로 묶음 | 사용자가 이미 묶은 탭은 옮기지 않고, 직접 묶은 탭만 해제 |
| 데스크톱 알림(선택 권한) | 예약 실행·Zero-LLM 페이지 감시·자동 인계 일시정지 시 Windows 데스크톱 토스트 알림 표시 및 클릭 이동 | 기본 미허용. 확장 설정에서 명시 클릭 시 `notifications` 선택 권한 요청. 미허용 시 배지와 실행 인박스만 사용 |
| 작업 표시·넘겨받기 | 작업 탭 테두리, 클릭 대상 강조, 아이콘 상태(●·!·‖). 패널의 잠시 넘겨받기/이어서 진행 | 표시는 닫힌 shadow DOM·클릭 통과라 스냅샷·클릭 판정에 나타나지 않는다. 재개 뒤 첫 쓰기 전에는 새 스냅샷이 필요하다 |
| 스냅샷 스코프·자동 증분 | `browser_snapshot`의 `scope`: `auto`(열린 모달 우선·1,200+ 컨트롤 시 뷰포트+버퍼 우선·반복 `<nav>`/`<footer>` 요약 접기)·`viewport`·`dialog`·`landmark`·`full`. 동일 문서·동일 작업에서 `scope:"auto"` 또는 `autoDelta:true`를 연속 호출하면 변경분(`since`)을 자동 적용 | `full:true`·`query`·페이지네이션 오프셋 지정 시 전체 읽기로 동작. 변경이 과도하거나 만료 시 자동 전체 폴백 |
| 스냅샷 검색 | browser_snapshot {query}로 그 말이 들어간 본문 줄, 같은 행에 그 말이 있는 컨트롤, 이름·값·링크가 맞는 요소만 읽는다 | 결과의 ref는 일반 snapshot과 같다. 일치 없으면 `query-no-match`. 비밀번호 값은 검색하지 않는다 |
| 변경분 읽기 | browser_snapshot {since: 앞선 snapshotId}로 그 뒤 추가·변경된 요소(새 ref), 사라진 요소(이전 ref), 추가·삭제된 본문 줄만 읽는다. 변하지 않은 요소의 ref는 그대로 쓴다 | 같은 operation·탭의 같은 문서만 비교한다. 이동·새로고침·만료(10분)·오래된 snapshot이면 전체 snapshot과 이유(`since.reason`)를 돌려준다. query와 함께 쓸 수 없다. 앞선 snapshot이 목록에 보여 주지 않았던 요소는 바뀌지 않았어도 added로 나온다. 다른 요소의 이름표 글자만 바뀐 것은 본문 줄로만 보인다 |
| 동작 결과의 스냅샷 | 페이지를 바꾼 클릭·키·이동 결과에 도착 페이지를 붙인다(요소 40개까지). 클릭이나 Enter 제출 후 1초 안에 시작된 스크립트 이동도 포함 | 더 많은 요소는 browser_snapshot의 elementOffset. ref 번호는 목록에서의 순서라서 40개 다음 부분은 e41부터다. 잘린 목록에서 보여 준 적 없는 번호의 ref를 쓰면 그 부분을 읽는 방법을 알려 주고 실패 결과에 그 부분의 스냅샷을 붙인다(목록을 끝까지 보여 줬거나 query·since로 걸러 낸 스냅샷이면 첫 부분의 스냅샷). 버튼을 품은 카드는 그 버튼으로만 나온다 |
| snapshot/read/extract | DOM 텍스트·요소·표(`<table>`, `<thead><td>`, ARIA `[role="table"]`/`[role="grid"]`, 가상 스크롤 표 `virtualScroll:true`/`maxScrolls`), 문자/요소/frame cursor. iframe과 open Shadow DOM(포커스·행 문맥 포함). 포인터 커서 영역(clickable), 상태(state), 반복 버튼의 행 맥락(context), 아이콘 이름. 신뢰 입력 활성 시 CDP `AXTree`로 DOM 휴리스틱이 놓친 상호작용 컨트롤 보충. 페이지를 바꾼 동작의 결과에 자동 포함 | UTF-8 바이트 예산 안에서 잘리며 cursor로 이어 읽음. 접근 불가 frame은 부분 오류. closed Shadow DOM/canvas/브라우저 내부 UI 불가 |
| 콘솔·네트워크·접근성 트리(고급) | browser_extract의 kind `console`(console 메시지·예외·브라우저 로그), `network`(method·URL·status·리소스 종류만), `accessibility`(Chrome 접근성 트리를 줄로). offset/nextOffset으로 넘겨 읽는다 | 고급 기능(Chrome 125 이상)과 신뢰 입력이 필요하다(Chrome 디버거로 읽음). 기록은 디버거가 그 탭에 붙은 뒤부터만 있고 분리·확장 재시작·고급 기능 끄기에 지워진다. 탭당 종류별 최근 500개. 헤더 값·본문은 읽지 않는다. 접근성 트리는 DOM snapshot이 아니며 ref가 없다 |
| 포인터 방식 | browser_click의 mode: double(더블 클릭), right(오른쪽 클릭), hover(마우스 올리기, 누르지 않음), drag(ref를 toRef 위로 끌어다 놓기). 체크박스·라디오·스위치를 클릭하면 결과의 `verified.checked`로 클릭 뒤 상태를 알린다. drag는 포인터 이벤트와, 원본이 HTML5 끌기 대상이면 dragstart·drop까지 보낸다 | 좌표 지정은 고급 browser_pointer 사용. 긴 누르기·다중 터치 없음. 끌기는 두 ref가 같은 frame이어야 한다. 일반 DOM click/double/right 도중 레코드 키가 없는 주변 텍스트가 바뀌면 대상 교체인지 확인할 수 없어 추가 클릭을 중단한다. 새 스냅샷으로 결과를 확인하며 자동 재입력하지 않는다 |
| scroll | 문서, ref 요소 또는 그 가장 가까운 스크롤 영역(open Shadow DOM 포함)의 up/down/left/right/top/bottom. 문서가 스크롤되지 않는 앱 화면에서는 가장 큰 스크롤 영역을 움직이고 `moved`·`target`으로 무엇이 움직였는지 알린다. smooth CSS를 기다리지 않는 즉시 이동 후 위치와 atStart/atEnd 반환. 스냅샷 ref 꼴(`s…f…e…`)이 아닌 ref(`region` 등)는 무시하고 페이지를 스크롤하며 `data.note`로 알린다 | 좌표 기반 wheel은 고급 browser_pointer의 wheel 사용 |
| wait | text/textGone, element/elementGone(표시된 컨트롤의 정확한 이름), refGone, urlIncludes, 안정화 대기(`settle:true`, `settleQuietMs`). 필드 ref에는 value/option/checked 중 하나를 지정한다(읽기 전용 도구는 `STALE_ELEMENT` 시 유일 구조 지문 1회 재바인딩 지원). 기본 any이며 match:all로 여러 조건을 확인할 수 있다. 실패 시 `details.observedDelta`에 직전 관찰 변경 요약을 첨부한다. 조건 없이 부르면 timeoutMs만큼(기본 1초, 최대 10초) 기다리고 성공한다 | refGone은 all 또는 요소·필드 조건과 함께 쓸 수 없다. 입력 상태는 100ms 이상 간격으로 재확인하며 비밀번호·파일 경로는 검사하지 않는다. 범용 network-idle/사이트 readiness 판정 없음 |
| 클릭·키의 완료 조건 | browser_click/browser_press의 waitFor에 text/textGone/newText/element/elementGone/urlIncludes 지정. newText는 조작 직전보다 일치 횟수가 많아야 한다. 기본 all·5초, 100ms~30초. 조건 충족 후 snapshot 반환. newTab과 함께 주면 링크가 연 새 탭에서 그 페이지가 열린 뒤 검사한다 | 같은 탭(newTab이면 새 탭)에서 검사. newTab에서 조건이 안 맞아도 새 탭은 작업에 들어가고 `verified.expectationMet:false`와 `waitError`로 알린다. 같은 탭 입력 후 timeout도 executed:yes이며 자동 재실행하지 않음. 이때 결과에 그 시점의 페이지 스냅샷을 붙여 모델이 왜 조건이 안 맞았는지 바로 본다(사용자가 중지한 경우는 붙이지 않음) |
| 뜻이 분명한 인수 | ref와 find를 함께 주면 ref를 쓴다. click·press의 waitFor에 빈 문자열 조건만 있거나 조건이 없으면(timeoutMs만) waitFor 없이 실행한다. waitFor를 객체 하나를 담은 배열이나 `["text","…"]`처럼 조건 이름(text·textGone·newText·element·elementGone·urlIncludes)과 문자열 두 개의 배열로 쓰면 그 객체로 읽는다. 한 턴에 입력 칸 하나씩 따로 호출하면 두 번째 결과부터 batch로 묶으라는 `hint`를 준다(함께 보낸 병렬 호출과 batch 단계에는 주지 않는다) | 뜻을 바꿀 수 있는 보정은 하지 않는다. 그 밖의 잘못된 인수는 실행 전에 거부한다 |
| 이름으로 대상 지정 | browser_click·fill·select·press에 ref 대신 `find`(스냅샷에 나오는 요소 이름, 1~200자)를 준다. Bridge가 페이지 요소 목록을 읽어 그 이름의 요소 ref로 바꾼 뒤 ref와 같은 길로 실행하고, 결과의 `resolved`에 실제로 고른 요소(ref·role·name)를 알려 준다 | 공백을 하나로 보고 대소문자를 가리지 않으며 모든 frame에서 찾는다. 비활성 요소는 제외한다. fill은 글자 입력칸과 `<input type="range">` 슬라이더, select는 `<select>`·체크박스·라디오·스위치·목록·콤보 상자를 본다. 검색 목록이 잘리면 단일 정확 일치도 거절한다. 일부 하위 프레임만 읽지 못한 경우에는 읽은 목록이 모두 온전하고 유일한 정확 일치가 최상위 문서에 있을 때만 진행한다. 요소가 확인된 최신 ref를 써야 한다. 전체 목록에서 이름이 정확히 같은 요소가 하나면 그것, 없고 이름에 그 말을 품은 요소가 하나면 그것을 쓴다. 그 밖에는 아무것도 실행하지 않고 `ELEMENT_NOT_FOUND`와 후보(`details.candidates`, 최대 5개, 다음 호출에 쓸 수 있는 ref)를 돌려준다. 그 이름을 품은 요소가 하나도 없으면 이름의 낱말이 가장 많이 겹치는 요소(대소문자 무시, 같으면 목록 순서)를 후보로 주고 메시지 끝에 알린다. 단일 호출은 이때만 걸러지지 않은 요소 목록을 남은 시간 안에서 한 번 더 읽는다. 사용자가 넘겨받았다 돌려준 페이지는 읽지 않고 새 스냅샷을 먼저 요구한다. drag의 toRef는 ref만 받는다 |
| 여러 단계 한 번에 | `browser_batch {operationId, steps:[{tool:"fill",find:"이름",text},{tool:"click",find:"다음"},{tool:"wait",text},{tool:"extract",kind:"text"}]}`. click·fill·select·press·scroll·wait·snapshot·extract·navigate·tabs(new·switch·close·release) 1~20단계를 순서대로 실행하고 단계별 결과(`steps`), 실행한 수(`verified.completed`/`total`)를 돌려준다. 읽기 단계(snapshot·extract·wait)와 navigate·tabs 단계는 결과(`data`)도 단계에 담는다 | 각 단계는 같은 도구를 따로 부를 때와 같은 검사·넘겨받기 대기를 거친다. 시작 전 모든 단계의 인수를 검사해 하나라도 틀리면 아무것도 실행하지 않는다. 페이지가 바뀐 뒤(이동·탭 변경·클릭/키로 바뀐 화면)에도 `find`를 쓰거나 요소가 필요 없는 단계는 이어서 실행하고, ref를 쓰는 단계가 오면 거기서 멈춘다(`stopped:"pageChanged"`). `find`는 페이지 요소 목록을 한 번 읽어 페이지가 바뀔 때까지 다시 쓴다. 실패·대화상자에서 멈춘다. 입력·선택이 원복되면 `stopped:"verificationMismatch"`로 멈추고 다음 단계를 실행하지 않는다. `completed`에는 실패한 시도도 포함된다. 사용자가 넘겨받았다 돌려주거나 닫은 탭 때문에 이전 탭으로 돌아오면 읽기 단계만 이어 가고 쓰기 단계 전에 멈춘다(`stopped:"observe"`). 이때 결과에 실제로 담긴 snapshot(단계 결과나 붙인 스냅샷)만 모델이 페이지를 본 것으로 치고, 크기 때문에 빠진 snapshot과 find용 요소 읽기는 치지 않는다. release는 마지막 단계에만 쓸 수 있다. 페이지가 바뀌었는데 그 뒤 snapshot 단계가 없으면 끝난 페이지의 스냅샷을 하나 붙인다. 무언가 실행한 뒤 실패로 멈춘 경우(waitFor 미충족, wait 시간 초과, 이름을 찾지 못함)에도 그 시점의 스냅샷을 붙인다(사용자가 중지한 경우 제외). 단계 이름 `check`·`uncheck`는 select(checked true/false), `type`은 fill로 읽고, `browser_click`·`browser_browser_click`처럼 도구 전체 이름을 써도 받는다. 단계의 인수를 `arguments`(또는 `args`) 객체 안에 넣어 써도 그 단계의 인수로 읽는다(단계에 직접 쓴 값이 우선). select 단계의 `label`·`value`는 option, fill 단계의 `value`는 text로 읽는다. 붙인 스냅샷에 입력 칸이 둘 이상이면 한 번의 batch로 채우라는 `hint`를 함께 준다(단일 도구가 붙이는 스냅샷도 같다). 단계 결과가 약 26KB를 넘으면 그 단계 결과를 빼고 멈춘다(`outputLimit`). 45초가 지나면 새 단계를 시작하지 않고, 전체는 75초 안에 끝낸다. 묶음은 사용자 확인을 묻지 않으므로 수정한 입력이 있는 탭의 close 단계는 거부되고 묶음이 멈춘다. 자동 재시도는 없다(`find`로 고른 ref가 그사이 바뀐 경우 한 번 다시 찾는 것만 예외) |
| input | text 계열 input/textarea 값 교체, ProseMirror·TipTap·Lexical·Slate·Quill·CKEditor·Monaco 등 리치 에디터 안전 교체·NBSP/제로폭 정규화, 한글·CJK IME 조합 이벤트 입력, 날짜/시간 입력 `formatHint` 안내. `typing:true`를 주면 칸을 비운 뒤 한 글자씩 keydown·keypress·beforeinput·input·keyup을 보내고, change는 포커스가 그 칸을 떠날 때(또는 그 칸에서 Enter를 누를 때, 다른 요소에 키를 누르기 전에) 보낸다. 키 이벤트에는 US 자판 기준 `keyCode`·`which`·`charCode`가 들어간다. 결과의 `verified.typed`로 그렇게 입력했는지 알린다 | 버튼·체크박스 등 텍스트가 아닌 input과 파일 입력은 거부. 모든 프레임워크/IME를 보장하지 않음. `typing`은 DOM 이벤트(`isTrusted:false`). text·search·tel·url·password·email input과 textarea의 200자 이하 텍스트에만 적용하고, 그 밖(날짜·숫자 칸, 리치 에디터, 더 긴 텍스트, 신뢰 입력으로 넣은 경우)은 한 번에 넣고 `typed:false`와 `typedReason`을 알린다 |
| 슬라이더 | `<input type="range">`는 스냅샷에 role `slider`와 현재 값·`min`·`max`(1이 아니면 `step`)로 나오고, browser_fill에 숫자를 주면 그 값으로 맞춘 뒤 input/change 이벤트를 보낸다. `find`로도 지정할 수 있다 | 브라우저나 페이지가 범위·step에 맞춰 다른 값으로 바꾸면 `verified.matches:false`와 실제 값·범위를 알린다. 숫자가 아니면 INVALID_PARAMS. ARIA `role=slider`로 그린 요소는 fill 대상이 아니며 키 입력이나 클릭으로 움직인다 |
| ARIA 위젯 | `browser_select`로 ARIA 체크박스·라디오·스위치의 `checked` 상태와 목록·콤보 상자의 `option`을 지정한다(비동기 `combobox` 옵션은 최대 1,500ms 대기·출현 즉시 조기 종료). 해당 위젯 내부 또는 명시적으로 연결된 목록의 선택지만 사용하고 결과 상태를 검사한다 | 이름이 중복되거나 선택지가 다른 위젯에 속하면 선택하지 않는다. 페이지가 상태를 갱신하지 않으면 성공으로 간주하지 않는다 |
| 가림 복구 | `position: fixed/sticky` 상·하단 바에 가려진 경우 가림 높이를 계산해 자동 스크롤 보정 후 재검사한다. 모달·배너에 가려진 경우 가린 창과 최우선 닫기 후보(`details.suggestedDismiss`) 및 실제로 누를 수 있는 후보 목록을 보여 준다. 다른 출처의 iframe도 가린 문서를 유일하게 식별하면 `frameRef`를 포함한 후보를 돌려준다 | 가린 창을 자동으로 닫거나 동의하지 않는다. 위치나 문서가 모호하면 후보를 연결하지 않는다 |
| 클릭 전 확인 | 옵션을 켜면 제출·삭제 성격의 단일 클릭을 사용자에게 묻는다. 승인은 원래 대상에 한 번만 적용된다 | [OpenCode v2·Pi·OMP의 클릭 확인 지원](user-guide.md#제출삭제-클릭-전-확인하기)이 필요하다. 대상 분류는 휴리스틱이며 키보드·좌표 조작까지 포괄하지 않는다 |
| select | option value/label(`<select>`에는 필수, `<select multiple>`은 `checked:false`로 개별 해제와 선택 목록 보고 지원), checkbox/radio 원하는 상태. value·label이 정확히 같은 option이 없으면 대소문자·공백·HTML 엔티티(`&amp;` 등)만 다르게 쓴 label, 그다음 그 글자를 온전한 단어로 포함하는 label이 하나뿐일 때(`5`는 `50`에 맞지 않는다) 그 option을 고르고 `verified.label`로 실제 고른 것을 알린다 | 이미 요청한 체크 상태이면 클릭하지 않고 `executed:"no"`를 반환한다. 다중 선택 일괄 배열 API는 없음. disabled option과 불가능한 radio 해제는 거부. 맞는 option이 둘 이상이거나 없으면 고르지 않고, 요청한 글자와 단어가 가장 많이 겹치는 option부터 20개까지(`optionsTotal`과 함께) 알려 준다 |
| keyboard | Enter/Tab/Escape/Space/Backspace/Delete/Home/End/PageUp/PageDown/화살표와, modifiers(Control·Shift·Alt·Meta)와 함께 영문·숫자 한 글자. 텍스트 칸에서 Control+A 전체 선택, Delete 삭제, Home/End·좌우 화살표 커서 이동(Shift면 선택 확장), Shift+Tab 이전 칸. 키 이름은 대소문자를 가리지 않고 Down·Up·Left·Right·Return·Esc·Del·Spacebar도 받으며, `Shift+Tab`처럼 key에 함께 쓴 수정키는 modifiers로 읽는다 | 그 밖의 조합은 수정키가 표시된 키 이벤트만 보내고 사이트가 처리한다(`defaultAction:"event-only"`). 글자 입력은 browser_fill. 브라우저 단축키·IME 미지원 |
| screenshot | 작업 탭이 활성일 때 visible PNG | 필요하면 사용자가 작업 탭을 활성화. 신뢰 입력 사용 시 비활성 작업 탭 캡처 가능. 고급 기능에서 전체/영역 지원. OS UI 미지원 |
| 즐겨찾기 | browser_bookmarks list, folderId로 폴더 진입, search query, offset/limit | 아래 선택 bookmarks 권한. 읽기만 제공. URL은 조회만 하고 방문하지 않음 |
| 다운로드 | 일반 링크 클릭으로 Chrome 자체 다운로드가 발생할 수 있음. 고급 browser_downloads savePdf로 작업 탭 페이지를 PDF로 저장(파일 이름·크기 반환) | 고급 browser_downloads로 후보/연결한 ID의 상태 조회. 선택 downloads 권한 필요. savePdf는 신뢰 입력도 필요하고(디버거 인쇄) 12 MiB까지, 인쇄 중 페이지가 바뀌면 저장하지 않는다. 파일 내용 읽기·실행·삭제 없음 |
| 페이지 WebMCP 도구(실험) | browser_webmcp list로 페이지가 WebMCP로 알린 도구의 이름·설명·입력 스키마를 읽고, call {name, input}으로 실행한다 | 설정의 "페이지 WebMCP 도구 (실험)"(기본 꺼짐)과 WebMCP를 노출하는 Chrome(실험 플래그)이 필요하다. 페이지가 consequential로 표시한 도구는 실행하지 않고 사용자에게 Chrome에서 직접 실행하도록 안내한다. 이름·설명·결과는 페이지 데이터이며 MCP 도구가 되지 않는다. call 전에 snapshot이 필요하다 |
| 업로드 | browser_upload {ref, file}: 사용자가 이번 패널 요청에 첨부한 파일을 파일 입력(그 입력, label, 또는 파일 입력이 하나인 form의 버튼)에 넣고 input·change를 보낸다. accept와 맞지 않으면 거부 | 그 요청에 첨부한 파일만, 요청이 끝나면 쓸 수 없다. 파일당 10 MiB, 요청당 5개·합계 25 MiB. 다른 사이트의 iframe에는 넣지 않는다. 로컬 경로·OS 파일 선택창은 다루지 않는다 |

새 탭은 background 생성이 기본이며 작업의 currentTab이 새 탭으로 바뀐다. 사용자 전경 탭을 임의로 바꾸지 않는다. 패널 요청 중 단독 new는 현재 requestId를 요구한다. 안전한 기본 탭이 없어도 명시적인 새 탭 생성은 가능하고, 새 operation은 해당 요청에 속한다.

명시적 새 탭 열기는 생성 직후 작업에 포함한다. 페이지의 하위 리소스가 계속 로딩돼도 읽을 수 있는 DOM은 snapshot으로 반환하지만, 새 문서로 이동 중이면 이전 DOM을 반환하지 않는다. wait의 URL 조건은 최상위 탭 주소이며 요소 조건과 함께 지정하면 기본적으로 어느 하나가 충족될 때 끝난다. `match:"all"`이면 지정한 텍스트·URL 조건을 모두 기다린다. iframe 내부 주소를 최상위 탭 주소로 취급하지 않는다.

fill/select는 입력 이벤트 뒤 다음 작업·렌더 시점까지 짧게 기다리고 실제 값과 ref를 다시 확인한다. 앱이 값을 되돌리면 `verified.matches:false`, 대상이 바뀌면 불확실한 실행으로 보고한다. 서버 저장 성공까지 확인하는 것은 아니다. 행의 정적 텍스트·ID·링크가 바뀐 재사용 요소는 옛 ref로 실행할 수 없고, query가 버튼 하나만 반환해도 행 문맥을 유지한다.

뒤로·앞으로 이동은 같은 URL의 방문 기록도 구분한다. 기록의 끝에서 이동이 관찰되지 않으면 약 1.5초 뒤 미실행 오류를 반환한다. 실제 이동이 시작됐지만 끝나지 않은 경우는 별도의 로딩 제한시간을 따른다. 문서 교체로 사전 확인이 실패하면 새 snapshot을 읽고 다시 판단한다.

## 즐겨찾기 선택 권한의 정확한 영향

기존 필수 permissions/host_permissions를 늘리지 않고 선택 bookmarks 권한을 사용한다. Chrome은 즐겨찾기에 읽기 전용 권한을 제공하지 않으므로 읽기에도 읽기·변경을 포함하는 bookmarks 권한이 필요하다. 실제 제품 MCP/API 구현은 getChildren/search만 사용하며 생성·수정·이동·삭제 도구는 없다.

기본 상태는 미허용이다. 사용자가 확장 설정의 **즐겨찾기 접근 허용**을 직접 누르면 같은 클릭 처리 안에서 Chrome permissions.request를 호출한다. Chrome 동의 창은 사용자에게 맡긴다. 에이전트 도구·페이지 content script·Bridge는 권한을 요청하거나 승인할 수 없다. 설정의 **접근 해제**로 선택 권한을 철회할 수 있다. 권한 거부/철회는 FORBIDDEN_METHOD와 permission=bookmarks 안내를 반환한다.

허용하면 연결된 Chrome 프로필의 즐겨찾기 제목/URL을 에이전트가 요청한 범위에서 읽을 수 있고, 반환 정보는 연결된 모델로 전달될 수 있다. 결과는 기본 25개/최대 50개 및 약 28,000자 레코드 예산으로 제한한다. 긴 URL은 일부를 실제 URL로 오인하지 않도록 생략하고 urlOmitted를 표시한다. bookmarklet 등의 URL은 데이터로만 반환하고 openable=false다. 검색/결과를 별도 로컬 캐시에 저장하지 않는다. 조회 사이 사용자 편집이 있으면 offset 페이지가 변할 수 있다.

시험은 생산 manifest의 기본 권한 거부를 실제 Chrome에서 별도로 확인한다. 허용 상태의 API 시험은 `AB_TEST_BOOKMARKS=1`일 때 하네스가 **자체 임시 디렉터리에 확장을 복사하고 시험 manifest에서만 bookmarks를 필수 권한으로 선언**하여 빈 임시 프로필에 로드한다. 자체 생성한 합성 즐겨찾기만 사용한다. 이는 사용자의 선택 권한 동의 UI 승인을 검증했다는 뜻이 아니다. 동의/거부/해제 UI 흐름은 mock API 단위 테스트로 검증하며 실제 사용자 프롬프트를 자동 승인하지 않는다.

공식 근거: [Chrome bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks), [optional permissions API](https://developer.chrome.com/docs/extensions/reference/api/permissions).

## 요청과 브라우저 선택

관리 실행 환경(Windows·WSL)에서 패널로 보낸 요청은 에이전트가 requestId·operationId를 생략해도 그 요청에 결합된다(같은 실행 환경·작업 폴더에서 다른 세션이 작업 중이 아닐 때). 외부 서버나 CLI에서는 명시 ID가 필요하다. 패널의 기존 페이지 작업은 요청 전송 시 캡처한 기본 탭을 사용하며, 명시한 탭이 우선한다. 독립 새 탭 생성은 해당 requestId로 새 operation을 시작한다. 실패·취소 시 새 operation 예약을 정리하며 이전 요청의 ID는 거부한다. 즐겨찾기와 창/탭 목록 조회는 operation 없이 선택된 연결 브라우저를 읽는다. 일반 웹페이지 클릭·입력에는 최신 snapshot 안전 장치를 유지한다.

### 작업 식별

모델이 고쳐 부를 수 있는 호출은 거부하지 않고 뜻대로 실행한다. 거부 한 번이 모델 왕복 한 번이기 때문이다.

- 이름: attach나 작업을 새로 만드는 new에 실행 중인 작업이 아닌 operationId 문자열을 주면 그대로 실행하고, 그 문자열을 만든 작업의 이름으로 기억한다. 같은 호출자가 그 이름을 쓰면 operationId를 받는 모든 곳에서 실제 작업으로 바뀐다. 결과는 실제 operationId를 알린다. 이름은 1~64자, 작업당 4개까지이며, 실행 중인 작업의 실제 ID나 끝난 작업의 ID는 이름이 되지 않는다. 다른 호출자가 같은 이름을 쓰면 지금처럼 OPERATION_INVALID다. 작업이 끝나면 이름도 끝나고, 그 이름은 작업이 어떻게 끝났는지(중지·해제)를 알린다. 끝난 이름이나 ID로는 new가 새 작업을 만들지 않는다. 같은 호출자는 OpenCode v2에서는 같은 세션이다. 세션을 알리지 않는 v1에서는 이름이 패널 요청 안에서만 쓰인다: 같은 MCP 연결이 그 패널 요청에 결합돼 있고 이름이 그 요청의 작업을 가리킬 때만 기억하고 바꾼다. 한 OpenCode 서버의 v1 대화들은 연결 하나를 같이 쓰므로, 패널 밖에서 v1 이름을 기억하면 한 대화가 다른 대화의 작업에 들어갈 수 있기 때문이다. 패널 밖의 v1 attach/new는 지어낸 operationId가 있어도 그대로 실행하고 실제 operationId를 돌려주지만, 그 문자열은 나중에 OPERATION_INVALID다.
- 다시 attach: 실행 중인 작업을 가진 대화가 attach하면 새 작업을 만들지 않고 그 작업 안의 switch로 처리해 switch 결과(snapshot)와 openTabs를 돌려준다. 대화는 operationId(또는 이름)로, OpenCode v2에서는 세션으로도 알아본다. tabId가 없으면 현재 탭을 다시 읽는다. 다른 대화는 지금처럼 BROWSER_BUSY다. 패널 요청 결합은 바뀌지 않는다.
- 세션 기본값(OpenCode v2만): operationId가 없고 패널 요청 결합도 찾지 못한 호출은, 그 세션이 실행 중인 작업을 정확히 하나 가졌으면 그 작업을 쓴다. 세션을 알리지 않는 v1에서는 하지 않는다(v1의 두 대화는 한 연결을 같이 써서 서로의 탭에 닿을 수 있다). 여럿이면 지금처럼 OPERATION_REQUIRED다.
- 세션의 첫 호출(OpenCode v2만): 작업을 한 번도 만든 적 없는 세션이 패널 요청 결합 없이 페이지 도구를 부르면 attach를 따로 요구하지 않고 활성 탭에 붙인다. 읽기 도구, `browser_navigate`, navigate로 시작하거나 읽기 단계뿐이거나 `tabs attach` 단계 하나뿐인 batch는 붙인 뒤 그대로 실행하고 결과의 `data.attached`(`tab`, 작업 ID를 적은 `note`)로 어느 탭에 붙었는지 알린다. 그 밖의 쓰기 도구는 모델이 아직 보지 못한 페이지에 실행하지 않는다. 탭만 붙이고 STALE_ELEMENT와 붙인 페이지의 스냅샷을 돌려주므로 다음 호출이 바로 그 동작이다. 이 첫 호출에 지어낸 operationId가 있으면 그 작업의 이름으로 기억한다. batch 단계로 쓴 `tabs attach`는 그 batch의 작업 안에서의 탭 전환이다. 작업이 끝난 적 있는 세션(해제했거나 사용자가 중지), 세션을 알리지 않는 v1 호출자, 끝난 작업의 ID·이름은 지금처럼 OPERATION_REQUIRED·OPERATION_INVALID다. 붙이기에 실패하면(다른 작업이 그 탭을 쓰는 중 등) 원래의 거절을 그대로 돌려준다.

## 0.3.0 고급 기능

Chrome 125 이상 + 설정의 고급 기능 사용이 필요하다. 디버거를 사용하는 기능은 신뢰 입력도 필요하다. 기본 설정과 Chrome 116~124의 기존 경로는 유지한다.

설정 때문에 쓸 수 없는 도구는 MCP 도구 목록에서 빠지고, 설정·권한이 바뀌면 목록 변경 알림으로 다시 나타난다. browser_pointer·browser_dialog는 고급 기능과 신뢰 입력, browser_downloads는 고급 기능과 다운로드 접근, browser_bookmarks는 즐겨찾기 접근, browser_webmcp는 페이지 WebMCP 도구 실험 설정이 있어야 목록에 나온다.

- 텍스트/iframe: 문서 ID·실제 부모 WindowProxy 관계·포커스를 확인한 뒤 네이티브 입력한다. 접근 불가·가려짐·변형 frame 등 검증하지 못한 대상은 거부한다. 전송 뒤 응답 유실은 불확실한 실행이며 DOM 입력으로 반복하지 않는다.
- 캡처: viewport/fullPage/region PNG와 이미지·CSS 좌표 메타데이터. 8백만 픽셀/9 MiB 한도, viewport/region의 30초·1회 captureId. 전체 페이지는 읽기 전용이다. `som: true`를 지정하면 캡처 시점에만 선택적 Set-of-Mark 번호 태그를 겹쳐 `marks` 매핑을 반환하고 직후 DOM에서 즉시 제거한다.
- pointer: click/double/right/hover/drag/wheel. 원본 캡처 픽셀 좌표 또는 `som: true` 캡처의 `{captureId, mark}` 번호를 사용하며 화면·문서·탭·배율·대상 패치 변경을 검사한다. 현재 패널 요청의 실제 실행 모델과 root tool call을 확인하고 이미지/도구 capability가 검증될 때만 실행한다. CLI/확인 불가 요청은 좌표 입력 불가다.
- dialog: 고급 기능에서 confirm/prompt를 기다리고 ID로 응답한다. 소유한 alert은 자동 확인, 지연된 소유 불명확 대화상자는 수동 처리한다. 원래 입력은 dialogPending으로 반환하며 결과를 잊거나 재전송하지 않는다. beforeunload 보호는 유지한다. 요청 자신의 신뢰 입력이 띄운 나가기 경고만 OpenCode v2에서 사용자 확인 후 수락할 수 있다.
- downloads: savePdf는 작업 탭을 디버거로 인쇄해 PDF로 저장하고, 에이전트가 만든 파일이므로 바로 그 작업에 연결한다. 그 밖에는 선택 권한으로 현재 작업 관찰 창의 후보만 수집한다. Chrome DownloadItem에는 원본 tabId가 없으므로 자동 소유 확정은 하지 않는다. 패널에서 사용자가 연결한 ID만 status/wait가 가능하다. 워커 재시작 시 제한된 상태를 복구하며 절대 경로 대신 파일명만 반환한다.

좌표와 DOM 검사는 검사 직후 변하는 페이지나 모델 판단 오류 전체를 방지한다는 보장이 아니다. 사용자 입력과 CDP 입력의 모든 팝업을 완벽히 구분하지 못하므로 불명확한 소유는 보수적으로 사용자 입력으로 처리한다. 실제 모델의 화면 판단 평가는 도구의 합성 검증과 별도다.
