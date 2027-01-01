#requires -Version 5.1
param([string]$InstallDir = $PSScriptRoot)
$ErrorActionPreference='Stop'

function ConvertTo-SafeDiagnostic($Doctor,[string]$Version) {
    $profiles=New-Object 'System.Collections.Generic.Dictionary[string,int]' ([StringComparer]::Ordinal)
    $checks=@()
    $reasons=@('query_timeout','query_authentication_failed','query_failed','invalid_response','registration_missing','connected','disabled','authentication_required','executable_missing','permission_denied','connection_timeout','connection_failed','port_refused','unknown_status',
        'WSL_PROCESS_STILL_RUNNING','WSL_PROCESS_STOPPED_KEEPER_UNVERIFIED','WSL_PROBE_TIMEOUT','WSL_LAUNCH_UNAVAILABLE','WSL_START_PENDING','WSL_OWNER_FILE_MISSING','WSL_OWNER_FILE_UNREADABLE','WSL_OWNER_RECORD_INVALID','WSL_OWNER_NONCE_MISMATCH','WSL_KEEPER_UNVERIFIED','WSL_DIRECTORY_UNAVAILABLE','WSL_EXECUTABLE_UNAVAILABLE','WSL_DATA_ACCESS_DENIED','WSL_REQUIRED_TOOL_MISSING','WSL_PROC_ACCESS_DENIED','WSL_WINDOWS_EXECUTION_FAILED','WSL_INTEROP_REGISTRATION_UNAVAILABLE','WSL_PROCESS_OR_KEEPER_UNVERIFIED','WSL_PROBE_RECORD_UNAVAILABLE','WSL_CONTROL_FAILED','WSL_PREREQUISITES_AVAILABLE','WSL_VSOCK_TRANSIENT','PANIC_LOG_PRESENT','PROFILE_OPERATION_IN_PROGRESS','OVERLAY_OUTDATED')
    foreach($check in $Doctor.checks) {
        $number=$null
        if($check.profileId) {
            $key=[string]$check.profileId
            if(-not $profiles.ContainsKey($key)){$profiles[$key]=$profiles.Count+1}
            $number=$profiles[$key]
        }
        $id=if($check.id -cin @('bridge','extension','wslPrerequisites','opencode','apiVersion','profiles','model','mcp','executable','runtime','harness','logs')){[string]$check.id}else{'unknown'}
        $status=if($check.status -cin @('ok','warning','error')){[string]$check.status}else{'unknown'}
        $item=[ordered]@{check=$id;profile=$number;status=$status}
        if($check.harness -is [string] -and $check.harness -cin @('opencode','pi','omp')){$item.harness=$check.harness}
        if($check.version -and ([string]$check.version).Length -lt 40 -and $check.version -match '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$'){$item.version=[string]$check.version}
        $reason=$check.reason; $code=$check.exitCode
        if($check.runtime.wslProbe){$reason=$check.runtime.wslProbe.reason;$code=$check.runtime.wslProbe.exitCode}
        if($reason){$item.reason=if($reason -cin $reasons){[string]$reason}else{'unknown'}}
        $parsed=0
        if($null -ne $code -and [int]::TryParse([string]$code,[ref]$parsed)){$item.exitCode=$parsed}
        $checks+=[pscustomobject]$item
    }
    $safeVersion=if($Version.Length -lt 40 -and $Version -match '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$'){$Version}else{'unknown'}
    [pscustomobject]@{schema=1;version=$safeVersion;ok=($Doctor.ok -eq $true);checks=$checks}
}

# Dot sourcing exposes only the report formatter to its synthetic regression test.
if($MyInvocation.InvocationName -eq '.'){return}
$failureCode='DIAG_INSTALLATION_UNVERIFIED'
try {
    . (Join-Path $PSScriptRoot 'installer-common.ps1')
    if(-not (Test-Path -LiteralPath (Join-Path $InstallDir '.agent-browser-install.json')) -and -not $PSBoundParameters.ContainsKey('InstallDir')) {
        Add-Type -AssemblyName System.Windows.Forms
        $dialog=New-Object Windows.Forms.FolderBrowserDialog
        $dialog.Description='Select the installed AgentBrowser folder (contains data and extension).'
        $dialog.ShowNewFolderButton=$false
        $dialog.SelectedPath=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentBrowser'
        try {
            if($dialog.ShowDialog() -ne [Windows.Forms.DialogResult]::OK){exit 0}
            $InstallDir=$dialog.SelectedPath
        } finally {$dialog.Dispose()}
    }
    $root=Assert-InstallRoot $InstallDir
    $state=Read-InstallState $root
    if(-not $state){Write-Output 'DIAG_NOT_INSTALLED: Run diagnose.cmd from the installed AgentBrowser folder.';exit 1}
    # Files changed after installation are a finding, not a failure. Only install-relative names are shown.
    $check=Get-OwnedFileCheck $root $state
    if(@($check.Modified).Count){Write-Output ('DIAG_MODIFIED_FILES: '+@($check.Modified).Count+' installed file(s) differ from the installed package: '+((@($check.Modified)|ForEach-Object{[string]$_.Path}) -join ', ')+'. The next update keeps them under new names and restores the package files.')}
    if($check.StartupModified){Write-Output 'DIAG_STARTUP_MODIFIED: The Startup shortcut was changed after installation. Updates leave it as it is.'}
    # A verified package can diagnose an older installation even when updating
    # is blocked by its retained runtime. Keep its data home and port unchanged.
    $packageVerified=$false
    if(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'package-manifest.json')) {
        $failureCode='DIAG_PACKAGE_UNVERIFIED'
        $package=Read-VerifiedPackage $PSScriptRoot
        $state.CurrentExe=Join-Path $PSScriptRoot 'browser-bridge.exe'
        $state.Version=$package.Version
        $packageVerified=$true
    } else {
        # The installed Bridge runs only when it is the exact owned executable.
        Assert-OwnedBridgeExe $state
    }
    $failureCode='DIAG_QUERY_FAILED'
    Write-Output 'Collecting diagnostics (up to 3 minutes)...'
    $doctor=(Invoke-BridgeCapture $state @('doctor','--json') -TimeoutMs 180000 -PackageVerified:$packageVerified) | ConvertFrom-Json
    $report=ConvertTo-SafeDiagnostic $doctor ([string]$state.Version)
    $text=$report | ConvertTo-Json -Depth 8
    $reportPath=Join-Path $state.DataDir 'diagnostic-report.json'
    Write-Output $text
    $saved=$false
    try {
        Write-Utf8Atomic $reportPath $text
        $saved=$true
    } catch {
        Write-Output 'DIAG_REPORT_WRITE_FAILED: Could not save data\diagnostic-report.json (report printed above).'
    }
    if($saved){Write-Output 'Report saved: data\diagnostic-report.json'}
    Write-Output 'No model request or browser operation was performed.'
    if(-not $report.ok -or -not $saved){exit 1}
} catch {
    # Native errors can contain a private command, path, or environment. Do not dump them.
    Write-Output ($failureCode + ': Could not complete diagnostics. No runtime was started or stopped.')
    exit 1
}
