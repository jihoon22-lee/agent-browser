<!-- 표준 릴리스 양식(v0.13.0 기준 통일). 제목은 `AgentBrowser v{{version}}`으로 고정하고 `Windows preview` 표기는 쓰지 않는다. -->
# AgentBrowser v{{version}}

{{한 문단 변경 요약. 확장 권한·기본 설치 경로 변경 여부를 함께 명시한다.}}

## 주요 변경

- **{{영역 1}}**: {{사용자에게 달라지는 동작과 핵심 수치}}
- **{{영역 2}}**: {{사용자에게 달라지는 동작과 핵심 수치}}

## 검증 요약

- **CI · 자동 회귀**: {{PR·main CI 링크 및 Linux/Windows 검증 결과}}
- **실측 · 평가**: {{실제 Windows·WSL·성능·모델 평가 결과(합성과 실제 모델을 구분)}}
- **미검증 · 제한**: {{실행 파일 Authenticode 미서명 및 미검증 항목}}

## 설치 및 업데이트 확인

1. `agent-browser-{{version}}-windows-x64.zip`과 `SHA256SUMS`를 함께 내려받고 압축을 풀기 전에 체크섬을 확인하세요.
   ```powershell
   Get-FileHash -Algorithm SHA256 -LiteralPath .\agent-browser-{{version}}-windows-x64.zip
   ```
   - SHA-256: `{{sha256}}`
   - 참고: 실행 파일에는 Authenticode 서명이 없습니다.
2. ZIP 전체를 기존 설치와 다른 임시 폴더에 풀어 `AgentBrowser-Setup.exe` 또는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1 -InstallDir <설치경로>`로 설치·업데이트하세요.
3. 업데이트 후 Chrome(`chrome://extensions`) 또는 Microsoft Edge(`edge://extensions`)에서 확장이 `{{version}}`으로 새로고침되었는지 확인하고, 사이드 패널 또는 `diagnose.cmd`로 연결을 점검하세요.

자세한 내용은 [변경 기록](https://github.com/jihoon22-lee/agent-browser/blob/v{{version}}/CHANGELOG.md), [검증 상태](https://github.com/jihoon22-lee/agent-browser/blob/v{{version}}/docs/status.md), [설치 안내](https://github.com/jihoon22-lee/agent-browser/blob/v{{version}}/README-install.md)를 참고하세요.
