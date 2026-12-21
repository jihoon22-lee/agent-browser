#requires -Version 5.1
param([Parameter(Mandatory=$true)][string]$PackageDir,[string]$WslDistribution,[string]$WslPi)
$ErrorActionPreference = 'Stop'
. (Join-Path $PackageDir 'installer-common.ps1')
$root = Join-Path ([IO.Path]::GetTempPath()) ('ab-harness-profile-' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $root '관리 폴더'
$oldPath = $env:Path
$oldHome = $env:AGENT_BROWSER_HOME
$null = New-Item -ItemType Directory -Path $root
try {
    $env:Path = "$root;$oldPath"
    $env:AGENT_BROWSER_HOME = Join-Path $install 'data'
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    $listener.Stop()
    $params = @{Port=$port;PackageDir=$PackageDir; InstallDir=$install; NoStartup=$true; NoStart=$true; Quiet=$true}
    Set-Content (Join-Path $root 'pi.cmd') '@echo 1.10.0' -Encoding Ascii
    Set-Content (Join-Path $root 'omp.bat') '@echo omp/19.8.0' -Encoding Ascii
    $setup = Join-Path $PackageDir 'setup.ps1'
    $failed=$false
    try { $null = & $setup @params -Harness pi -HarnessExecutable (Join-Path $root 'missing.exe') -WorkDirectory $root } catch { $failed=$true }
    if (-not $failed -or (Test-Path $install)) { throw 'A missing harness left an installation.' }
    $null = & $setup @params -Harness pi -WorkDirectory $root
    $state = Read-InstallState $install
    $pi = (Invoke-BridgeCapture $state @('profile','list','--json') | ConvertFrom-Json)
    if ($pi.profiles.Count -ne 1 -or $pi.profiles[0].harness -ne 'pi' -or $pi.profiles[0].directory -ne $root -or $pi.profiles[0].id -ne $pi.defaultProfileId) { throw 'Pi profile was not saved.' }
    $null = & $setup @params -Harness pi -WorkDirectory $root
    $activeDir = Join-Path $state.DataDir 'agents'
    $null = [IO.Directory]::CreateDirectory($activeDir)
    $active = [IO.File]::Open((Join-Path $activeDir 'active.lock'),'OpenOrCreate','ReadWrite','ReadWrite')
    try {
        $busy = $false
        try { $null = & $setup @params } catch { $busy = $_.Exception.Message.Contains('Pi') }
        if(-not $busy){ throw 'An update was allowed during an active prompt.' }
        $busy = $false
        try { $null = & (Join-Path $PackageDir 'uninstall.ps1') -InstallDir $install -Quiet } catch { $busy = $_.Exception.Message.Contains('Pi') }
        if(-not $busy -or -not (Read-InstallState $install)){ throw 'An uninstall was allowed during an active prompt.' }
    } finally { $active.Dispose() }
    $null = & $setup @params -Harness omp -WorkDirectory $root -HarnessExecutable (Join-Path $root 'omp.bat')
    $list = (Invoke-BridgeCapture $state @('profile','list','--json') | ConvertFrom-Json)
    if ($list.profiles.Count -ne 2 -or @($list.profiles | Where-Object { $_.harness -eq 'omp' -and $_.id -eq $list.defaultProfileId }).Count -ne 1) { throw 'Expected exactly two profiles with OMP as default.' }
    $openCode = Join-Path $root 'opencode.cmd'
    Set-Content $openCode '@echo 2.6.3' -Encoding Ascii
    $first = & $setup @params -Harness opencode -HarnessExecutable $openCode -WorkDirectory $root
    $again = & $setup @params -Harness opencode -HarnessExecutable $openCode -WorkDirectory $root
    if(-not $first.ProfileId -or $first.ProfileId -ne $again.ProfileId) {throw 'An OpenCode profile was duplicated.'}
    if ($WslDistribution) {
        $first = & $setup @params -Harness pi -HarnessKind wsl -Distribution $WslDistribution -WorkDirectory /tmp
        $again = & $setup @params -Harness pi -HarnessKind wsl -Distribution $WslDistribution -WorkDirectory /tmp -HarnessExecutable $WslPi
        if(-not $first.ProfileId -or $first.ProfileId -ne $again.ProfileId) {throw 'WSL discovery and explicit paths did not match.'}
    }
    $null = & (Join-Path $PackageDir 'uninstall.ps1') -InstallDir $install -Quiet
    if (-not (Test-Path (Join-Path $root 'pi.cmd')) -or -not (Test-Path (Join-Path $root 'omp.bat')) -or -not (Test-Path (Join-Path $state.DataDir 'runtime.json'))) {throw 'Uninstall did not preserve the harness and profile data.'}
    Write-Output 'PASS Pi/OMP discovery, duplicate registration, profile preservation and uninstall'
} finally {
    $env:Path = $oldPath
    $env:AGENT_BROWSER_HOME = $oldHome
    if (Test-Path (Join-Path $install '.agent-browser-install.json')) { $null = & (Join-Path $PackageDir 'uninstall.ps1') -InstallDir $install -Quiet }
    Remove-Item -LiteralPath $root -Recurse -Force
}
