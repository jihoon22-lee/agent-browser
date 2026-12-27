#requires -Version 5.1
<#
.SYNOPSIS
Samples a running browser-bridge.exe process (RSS, handles, CPU, log files) over time
to verify long-running resident stability without unbounded memory, handle, or log growth.
#>
param(
    [int]$BridgePid = 0,
    [string]$DataDir = (Join-Path (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentBrowser') 'data'),
    [int]$DurationSeconds = 30,
    [int]$IntervalSeconds = 5,
    [double]$MaxRssGrowthMb = 40.0,
    [int]$MaxHandleGrowth = 200,
    [long]$MaxLogBytes = 16777216
)
$ErrorActionPreference = 'Stop'

if ($BridgePid -le 0) {
    $pidFile = Join-Path $DataDir 'serve.pid'
    if (Test-Path -LiteralPath $pidFile) {
        $raw = (Get-Content -LiteralPath $pidFile -Raw).Trim()
        [void][int]::TryParse($raw, [ref]$BridgePid)
    }
}
if ($BridgePid -le 0) {
    $proc = Get-Process -Name 'browser-bridge' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($proc) { $BridgePid = $proc.Id }
}
if ($BridgePid -le 0) {
    Write-Error 'No running browser-bridge process found. Specify -BridgePid or ensure serve.pid exists.'
    exit 1
}

$samples = New-Object System.Collections.ArrayList
$iterations = [Math]::Max(2, [int][Math]::Ceiling($DurationSeconds / [Math]::Max(1, $IntervalSeconds)) + 1)
$logDir = Join-Path $DataDir 'logs'

for ($i = 0; $i -lt $iterations; $i++) {
    $p = Get-Process -Id $BridgePid -ErrorAction Stop
    $logBytes = 0L
    $panicPresent = $false
    if (Test-Path -LiteralPath $logDir) {
        $serveFiles = Get-ChildItem -LiteralPath $logDir -Filter 'serve.log*' -File -ErrorAction SilentlyContinue
        foreach ($f in $serveFiles) { $logBytes += $f.Length }
        $panicFile = Join-Path $logDir 'panic.log'
        if ((Test-Path -LiteralPath $panicFile) -and ((Get-Item -LiteralPath $panicFile).Length -gt 0)) {
            $panicPresent = $true
        }
    }
    [void]$samples.Add([ordered]@{
        at = (Get-Date).ToUniversalTime().ToString('o')
        rssMb = [Math]::Round($p.WorkingSet64 / 1MB, 2)
        privateMb = [Math]::Round($p.PrivateMemorySize64 / 1MB, 2)
        handles = [int]$p.HandleCount
        cpuSec = [Math]::Round($p.TotalProcessorTime.TotalSeconds, 3)
        logBytes = $logBytes
        panicPresent = $panicPresent
    })
    if ($i + 1 -lt $iterations) { Start-Sleep -Seconds ([Math]::Max(1, $IntervalSeconds)) }
}

$first = $samples[0]
$last = $samples[$samples.Count - 1]
$rssGrowthMb = [Math]::Round(([double]$last.rssMb - [double]$first.rssMb), 2)
$handleGrowth = [int]$last.handles - [int]$first.handles
$cpuDeltaSec = [Math]::Round(([double]$last.cpuSec - [double]$first.cpuSec), 3)
$maxRssMb = ($samples | ForEach-Object { [double]$_.rssMb } | Measure-Object -Maximum).Maximum
$maxHandles = ($samples | ForEach-Object { [int]$_.handles } | Measure-Object -Maximum).Maximum
$maxObservedLogBytes = ($samples | ForEach-Object { [long]$_.logBytes } | Measure-Object -Maximum).Maximum
$anyPanic = ($samples | Where-Object { $_.panicPresent }).Count -gt 0

$ok = ($rssGrowthMb -le $MaxRssGrowthMb) -and ($handleGrowth -le $MaxHandleGrowth) -and ($maxObservedLogBytes -le $MaxLogBytes) -and (-not $anyPanic)
$result = [ordered]@{
    ok = $ok
    pid = $BridgePid
    sampleCount = $samples.Count
    durationSeconds = $DurationSeconds
    initialRssMb = $first.rssMb
    finalRssMb = $last.rssMb
    maxRssMb = $maxRssMb
    rssGrowthMb = $rssGrowthMb
    initialHandles = $first.handles
    finalHandles = $last.handles
    maxHandles = $maxHandles
    handleGrowth = $handleGrowth
    cpuDeltaSec = $cpuDeltaSec
    maxLogBytes = $maxObservedLogBytes
    panicLogPresent = $anyPanic
    samples = $samples
}
$result | ConvertTo-Json -Depth 6
if (-not $ok) { exit 1 }
