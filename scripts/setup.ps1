#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$PackageDir,
    [string]$InstallDir = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentBrowser'),
    [string]$StartupDir = [Environment]::GetFolderPath('Startup'),
    [ValidateRange(0,65535)][int]$Port = 0,
    [string]$OpenCodeConfig,
    [ValidateSet('windows','wsl')][string]$OpenCodeKind = 'windows',
    [string]$Distribution,
    [ValidateSet('opencode','pi','omp')][string]$Harness,
    [ValidateSet('windows','wsl')][string]$HarnessKind = 'windows',
    [string]$HarnessExecutable,
    [string]$WorkDirectory,
    [switch]$NoStart,
    [switch]$NoStartup,
    [switch]$RegisterMissing,
    [switch]$V2,
    [switch]$Quiet
)
$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 -File can evaluate advanced-script defaults before $PSScriptRoot is available.
if (-not $PSBoundParameters.ContainsKey('PackageDir')) { $PackageDir = $PSScriptRoot }
. (Join-Path $PSScriptRoot 'installer-common.ps1')
function Resolve-HarnessProfile {
    if (-not $Harness) {
        if ($HarnessExecutable -or $WorkDirectory -or $HarnessKind -ne 'windows') { throw 'Specify -Harness with the harness profile options.' }
        return
    }
    if (-not $WorkDirectory) { throw 'Specify an existing -WorkDirectory for the harness profile.' }
    $name = $Harness.ToLowerInvariant()
    $kind = $HarnessKind.ToLowerInvariant()
    $profile = [ordered]@{
        id = 'managed-' + [guid]::NewGuid().ToString('N')
        name = $name + ' (' + $kind + ')'
        kind = $kind
        directory = $WorkDirectory
    }
    $profile.harness = $name
    $exe = $HarnessExecutable
    if ($kind -eq 'wsl') {
        if (-not $Distribution -or $Distribution.StartsWith('-') -or -not $WorkDirectory.StartsWith('/')) {
            throw 'WSL profiles require -Distribution and an absolute Linux -WorkDirectory.'
        }
        $probe = @'
set -eu
[ -d "$1" ] || exit 2
exe="$2"
if [ "$exe" = auto ]; then
    exe=$(command -v "$3" || true)
    if [ -z "$exe" ]; then
        for bin in "$HOME/.local/bin" "$HOME/.bun/bin" "$HOME/.npm-global/bin" "$HOME/.opencode/bin"; do
            if [ -x "$bin/$3" ]; then exe="$bin/$3"; break; fi
        done
    fi
fi
[ -f "$exe" ] && [ -x "$exe" ] || exit 3
printf '%s' "$exe"
'@
        if (-not $exe) { $exe = 'auto' }
        $wsl = Join-Path ([Environment]::GetFolderPath('System')) 'wsl.exe'
        $argsList = @('--distribution',$Distribution,'--exec','/bin/sh','-c',($probe.Replace([string][char]13,'')),'agent-browser-profile',$WorkDirectory,$exe,$name)
        $check = Invoke-NativeCapture $wsl $argsList ([IO.Path]::GetTempPath()) -ReturnResult
        if ($check.ExitCode -ne 0 -or -not $check.Stdout.StartsWith('/')) {
            throw 'Check the WSL distribution, working directory and executable. You can specify -HarnessExecutable with an absolute Linux path.'
        }
        $exe = $check.Stdout
        $profile.distribution = $Distribution
    } else {
        if ($WorkDirectory -notmatch '^[a-zA-Z]:[\\/]' -or -not (Test-Path -LiteralPath $WorkDirectory -PathType Container)) { throw 'Choose an existing absolute Windows -WorkDirectory.' }
        $profile.directory = [IO.Path]::GetFullPath($WorkDirectory)
        if (-not $exe) {
            $command = Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Where-Object { $_.Path -match '\.(exe|cmd|bat)$' } | Select-Object -First 1
            $exe = $command.Path
            if (-not $exe) {
                foreach ($folder in @('.local\bin','.bun\bin','.opencode\bin','AppData\Roaming\npm',"AppData\Local\Programs\$name")) {
                    foreach ($ext in @('exe','cmd','bat')) {
                        $candidate = Join-Path $env:USERPROFILE "$folder\$name.$ext"
                        if (Test-Path -LiteralPath $candidate -PathType Leaf) { $exe = $candidate; break }
                    }
                    if ($exe) { break }
                }
            }
        }
        if (-not $exe -or $exe -notmatch '^[a-zA-Z]:[\\/].+\.(exe|cmd|bat)$' -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) {
            throw 'Specify -HarnessExecutable with an existing absolute Windows path (.exe, .cmd or .bat).'
        }
        $exe = [IO.Path]::GetFullPath($exe)
    }
    $profile.executable = $exe
    return $profile
}

# Never rewrite a summary from profile list. It intentionally omits environment values.
function Save-HarnessProfile($State,$Profile) {
    $list = Invoke-BridgeCapture $State @('profile','list','--json') | ConvertFrom-Json
    $comparison = if ($Profile.kind -eq 'wsl') { [StringComparison]::Ordinal } else { [StringComparison]::OrdinalIgnoreCase }
    foreach ($existing in $list.profiles) {
        if ($existing.kind -ne $Profile.kind -or $existing.harness -ne $Profile.harness -or $existing.user) { continue }
        if ($existing.distribution -ne $Profile.distribution) { continue }
        if ([string]::Equals($existing.executable,$Profile.executable,$comparison) -and [string]::Equals($existing.directory,$Profile.directory,$comparison)) { return $existing.id }
    }
    $file = Join-Path $State.DataDir ('.installer-profile-' + [guid]::NewGuid().ToString('N') + '.json')
    Write-Utf8Atomic $file (ConvertTo-Json $Profile) 'missing'
    try { $null = Invoke-BridgeCapture $State @('profile','save','--file',$file,'--default','--create-only') }
    finally { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
    return $Profile.id
}

$manifest = Read-VerifiedPackage $PackageDir
$requestedProfile = Resolve-HarnessProfile
$root = Assert-InstallRoot $InstallDir
$packageFull = Get-FullPath $PackageDir
if ($packageFull -eq $root -or $packageFull.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Extract the release to a separate directory, then install into the dedicated AgentBrowser directory.' }
$old = Read-InstallState $root
if ($old -and @($old.Mcps).Count -gt 1) { throw 'This installation has multiple MCP targets. Use AgentBrowser-Setup.exe to update or remove all owned registrations safely.' }
# A file the user modified is renamed beside the original and the update goes on; see Move-TransactionKeep.
$check = Get-OwnedFileCheck $root $old
$modifiedPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($file in $check.Modified) { $null = $modifiedPaths.Add((Join-SafePath $root $file.Path)) }
$writtenPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$keepPlan = New-Object 'System.Collections.Generic.List[object]'
$skipped = New-Object 'System.Collections.Generic.List[object]'
$kept = New-Object 'System.Collections.Generic.List[object]'
if ($Port -eq 0) { if ($old) { $Port = [int]$old.Port } else { $Port = 4317 } }
$dataDir = Join-Path $root 'data'
$installId = [guid]::NewGuid().ToString('N')
if ($old) { $installId = $old.InstallId }
elseif (Test-Path -LiteralPath (Join-Path $dataDir '.agent-browser-data-owner.json')) {
    $dataOwner = (Read-Utf8Text (Join-Path $dataDir '.agent-browser-data-owner.json')) | ConvertFrom-Json
    if ($dataOwner.Product -ne $script:AgentBrowserProduct) { throw 'Existing data directory is not an AgentBrowser installation.' }
    $installId = $dataOwner.InstallId
}
$exeInfo = @($manifest.Files | Where-Object { $_.Path -eq 'browser-bridge.exe' })[0]
$tag = $manifest.Version + '-' + $exeInfo.Sha256.Substring(0,12)
$exeRelative = 'app/' + $tag + '/browser-bridge.exe'
$setupExeRelative = $null
$owned = [ordered]@{}
if ($old) { foreach ($file in $old.OwnedFiles) { $owned[$file.Path] = $file.Sha256 } }
$copies = New-Object 'System.Collections.Generic.List[object]'
foreach ($file in $manifest.Files) {
    $relative = $file.Path
    if ($relative -eq 'browser-bridge.exe') { $relative = $exeRelative }
    elseif ($relative -eq 'AgentBrowser-Setup.exe') { $setupExeRelative = 'app/' + $tag + '/AgentBrowser-Setup.exe'; $relative = $setupExeRelative }
    $target = Join-SafePath $root $relative
    if (-not $owned.Contains($relative) -and (Test-ForeignFile $target $file.Sha256)) { throw "An unowned file blocks installation: $target" }
    if ($modifiedPaths.Contains($target)) { $current = Get-FileSha256 $target; if ($current -ne $file.Sha256.ToLowerInvariant()) { $keepPlan.Add([pscustomobject]@{ Path=$target; Sha256=$current; Directory='' }) } }
    $null = $writtenPaths.Add($target)
    $copies.Add([pscustomobject]@{ Source=(Join-SafePath $PackageDir $file.Path); Target=$target; Relative=$relative; Sha256=$file.Sha256.ToLowerInvariant() })
    $owned[$relative] = $file.Sha256.ToLowerInvariant()
}
$state = [pscustomobject][ordered]@{
    Product=$script:AgentBrowserProduct; SchemaVersion=1; InstallId=$installId; InstallDir=$root; DataDir=$dataDir;
    Version=$manifest.Version; CurrentExe=(Join-SafePath $root $exeRelative); SetupExe=$(if ($setupExeRelative) { Join-SafePath $root $setupExeRelative } else { $null }); Port=$Port;
    InstalledAt=$(if ($old) { $old.InstalledAt } else { [DateTime]::UtcNow.ToString('o') }); UpdatedAt=[DateTime]::UtcNow.ToString('o');
    Startup=$null; Mcp=$null; OwnedFiles=@()
}

$startupPath = $null
if (-not $NoStartup) {
    if (-not $StartupDir) { throw 'Windows Startup folder is unavailable. Specify a user Startup directory or -NoStartup.' }
    Assert-PlainPath $StartupDir
    $startupPath = Join-Path (Get-FullPath $StartupDir) 'AgentBrowser.lnk'
    if ((Test-Path -LiteralPath $startupPath) -and (-not $old -or -not $old.Startup -or $old.Startup.Path -ne $startupPath)) { throw 'An unowned AgentBrowser Startup shortcut already exists. Retry with -NoStartup to preserve it, then use start-bridge.cmd for manual start.' }
}
# A modified owned shortcut is left exactly as it is when this update would rewrite it; the old record stays
# so the next run still recognises it. When this update drops or moves the shortcut, the modified one is kept
# in the installation folder instead (everything in the Startup folder runs at logon).
$leaveStartup = $false
if ($old -and $old.Startup -and $check.StartupModified) {
    if ($startupPath -and $old.Startup.Path -eq $startupPath) { $leaveStartup = $true; $skipped.Add([pscustomobject]@{ Item=$startupPath; Reason='The Startup shortcut was modified; it was left unchanged.' }) }
    else { $keepPlan.Add([pscustomobject]@{ Path=$old.Startup.Path; Sha256=(Get-FileSha256 $old.Startup.Path); Directory=$root }) }
}
$useV2 = [bool]$V2
if ($old -and $old.Mcp) {
    if ($OpenCodeConfig -and (Get-FullPath $OpenCodeConfig) -ne (Get-FullPath $old.Mcp.Path)) { throw 'A different OpenCode config is already registered. Uninstall its owned registration before changing targets.' }
    $OpenCodeConfig = $old.Mcp.Path; $OpenCodeKind = $old.Mcp.Kind; $Distribution = $old.Mcp.Distribution
    if ($old.Mcp.PSObject.Properties['Schema'] -and $old.Mcp.Schema -eq 'v2') { $useV2 = $true }
}
$nativeEntry = New-BrowserMcpEntry $state 'windows' -V2:$useV2
$selectedEntry = $nativeEntry
if ($OpenCodeKind -eq 'wsl') { $selectedEntry = New-BrowserMcpEntry $state 'wsl' $Distribution -V2:$useV2 }
$mcpPlan = $null
if ($OpenCodeConfig) {
    $settingsPath = [IO.Path]::GetFullPath($OpenCodeConfig)
    Assert-PlainPath $settingsPath
    $existed = Test-Path -LiteralPath $settingsPath
    $original = '{}'; $originalHash = $null
    if ($existed) { $original = Read-Utf8Text $settingsPath; $originalHash = Get-FileSha256 $settingsPath }
    $expected = $null; if ($old -and $old.Mcp) { $expected = $old.Mcp.EntryHash }
    $edit = $null
    try { $edit = Edit-BrowserMcp -Text $original -Entry $selectedEntry -ExpectedEntryHash $expected -RegisterMissing:$RegisterMissing -V2:$useV2 }
    catch {
        # An entry that was never this installation's is still refused. One it wrote and the user then changed
        # or deleted is left as it is; the old record keeps it recognisable next time.
        $conflict = Get-McpConflictKind $_
        if (-not $conflict -or -not $expected) { throw }
        $reason = 'The browser MCP entry was modified; it was left unchanged.'
        if ($conflict -eq 'removed') { $reason = 'The registered browser MCP entry was removed; it was not recreated. Run setup with -RegisterMissing to register it again.' }
        $skipped.Add([pscustomobject]@{ Item=$settingsPath; Reason=$reason })
        $state.Mcp = $old.Mcp
    }
    if ($edit) {
        # The target may already contain mcp.servers without an explicit -V2.
        # The record and both examples must agree with the schema actually written.
        if ($edit.UseV2 -and -not $useV2) {
            $useV2 = $true
            $nativeEntry = ConvertTo-BrowserMcpV2 $nativeEntry
            $selectedEntry = ConvertTo-BrowserMcpV2 $selectedEntry
        }
        $backups = @(); if ($old -and $old.Mcp) { $backups = @($old.Mcp.Backups) }
        $backupPath = $null
        if ($edit.Changed -and $existed) {
            $backupPath = Join-Path (Join-Path $dataDir 'settings-backups') ([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8) + '.bak')
            $backups += $backupPath
        }
        $retainCreation = ($old -and $old.Mcp -and -not $edit.ReRegistered)
        $state.Mcp = [pscustomobject]@{ Path=$settingsPath; Kind=$OpenCodeKind; Distribution=$Distribution; Schema=$(if ($useV2) { 'v2' } else { $null }); EntryHash=$edit.EntryHash; CreatedMcp=($edit.CreatedMcp -or ($retainCreation -and $old.Mcp.CreatedMcp)); CreatedFile=((-not $existed) -or ($retainCreation -and $old.Mcp.CreatedFile)); Backups=$backups }
        $mcpPlan = [pscustomobject]@{ Path=$settingsPath; Existed=$existed; OriginalHash=$originalHash; Edit=$edit; Backup=$backupPath }
    }
}
$nativeFrag = if ($useV2) { @{ mcp=@{ servers=@{ browser=$nativeEntry } } } } else { @{ mcp=@{ browser=$nativeEntry } } }
$fragments = [ordered]@{ 'examples/mcp-windows.json'=(ConvertTo-Json $nativeFrag -Depth 30) }
if ($OpenCodeKind -eq 'wsl') {
    $wslFrag = if ($useV2) { @{ mcp=@{ servers=@{ browser=$selectedEntry } } } } else { @{ mcp=@{ browser=$selectedEntry } } }
    $fragments['examples/mcp-wsl.json'] = ConvertTo-Json $wslFrag -Depth 30
}
foreach ($relative in $fragments.Keys) {
    $target = Join-SafePath $root $relative
    $fragmentHash = Get-TextHash $fragments[$relative]
    if (-not $owned.Contains($relative) -and (Test-ForeignFile $target $fragmentHash)) { throw "An unowned generated fragment already exists: $target" }
    $owned[$relative] = $fragmentHash
    if ($modifiedPaths.Contains($target)) { $current = Get-FileSha256 $target; if ($current -ne $owned[$relative]) { $keepPlan.Add([pscustomobject]@{ Path=$target; Sha256=$current; Directory='' }) } }
    $null = $writtenPaths.Add($target)
}
# A modified owned file this package does not write again is kept too and is no longer owned: its name
# stays free, and a later update or uninstall never touches the kept copy.
if ($old) {
    foreach ($file in $old.OwnedFiles) {
        $target = Join-SafePath $root $file.Path
        if (-not $modifiedPaths.Contains($target) -or $writtenPaths.Contains($target)) { continue }
        $keepPlan.Add([pscustomobject]@{ Path=$target; Sha256=(Get-FileSha256 $target); Directory='' })
        $owned.Remove([string]$file.Path)
    }
}
# Owned files the new package no longer ships are removed inside the transaction
# when they still match their recorded hash. Outside app\ this covers data such as
# old hashed extension assets; executables there are left alone. Under app\ the
# current and the previous version stay (a managed OpenCode or a hand-copied MCP
# entry may still point at the previous one), and so does anything that is
# running or referenced by runtime.json.
$shipped = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($copy in $copies) { $null = $shipped.Add($copy.Relative.Replace('\','/')) }
foreach ($relative in $fragments.Keys) { $null = $shipped.Add($relative) }
$pruneCandidates = New-Object 'System.Collections.Generic.List[object]'
if ($old) {
    $versionChanged = (Get-FullPath $old.CurrentExe) -ne (Get-FullPath $state.CurrentExe)
    $keptAppDirs = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $previousExes = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $null = $keptAppDirs.Add([IO.Path]::GetDirectoryName((Get-FullPath $state.CurrentExe)))
    foreach ($prevExe in @($old.CurrentExe, $old.SetupExe)) {
        if ($prevExe) { $fullPrev = Get-FullPath $prevExe; $null = $previousExes.Add($fullPrev); $null = $keptAppDirs.Add([IO.Path]::GetDirectoryName($fullPrev)) }
    }
    foreach ($file in $old.OwnedFiles) {
        $relative = ([string]$file.Path).Replace('\','/')
        if ($shipped.Contains($relative)) { continue }
        $target = Join-SafePath $root $file.Path
        if ($previousExes.Contains($target) -or $modifiedPaths.Contains($target)) { continue }
        $isApp = $relative.StartsWith('app/', [StringComparison]::OrdinalIgnoreCase)
        if ($isApp) { if (-not $versionChanged -or $keptAppDirs.Contains([IO.Path]::GetDirectoryName($target))) { continue } }
        elseif ($relative.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)) { continue }
        $pruneCandidates.Add([pscustomobject]@{ Path=[string]$file.Path; Target=$target; Sha256=[string]$file.Sha256; App=$isApp })
    }
}
$state.OwnedFiles = @($owned.GetEnumerator() | ForEach-Object { [pscustomobject]@{ Path=$_.Key; Sha256=$_.Value } })

New-InstallDirectory $root
$lockPath = Join-Path $root '.agent-browser-install.lock'
$lock = $null; $transaction = $null; $committed = $false; $rollbackOk = $true; $stoppedOld = $false; $startedNew = $false
try {
    try { $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
    catch { throw 'Another installer is using this directory. Wait for it to finish.' }
    # Re-check after taking the installer lock.
    $lockedState = Read-InstallState $root
    if (($old -and -not $lockedState) -or ($old -and $lockedState.UpdatedAt -ne $old.UpdatedAt) -or (-not $old -and $lockedState)) { throw 'Installation changed while setup was preparing; run setup again.' }
    # Under the lock: every modified file must be one this run plans to keep (or already equal to the new
    # package file), so nothing edited meanwhile is overwritten.
    $lockedCheck = Get-OwnedFileCheck $root $old
    $keepSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($item in $keepPlan) {
        $null = $keepSet.Add($item.Path)
        if (-not (Test-Path -LiteralPath $item.Path -PathType Leaf) -or (Get-FileSha256 $item.Path) -ne $item.Sha256) { throw 'Installation changed while setup was preparing; run setup again.' }
    }
    foreach ($file in $lockedCheck.Modified) {
        $path = Join-SafePath $root $file.Path
        if (-not $keepSet.Contains($path) -and -not ($owned.Contains([string]$file.Path) -and (Get-FileSha256 $path) -eq $owned[[string]$file.Path])) { throw 'Installation changed while setup was preparing; run setup again.' }
    }
    if ($lockedCheck.StartupModified -ne $check.StartupModified) { throw 'Installation changed while setup was preparing; run setup again.' }
    Assert-NoActiveHarnessPrompt $old
    $changesRuntime=$old -and ((Get-FullPath $old.CurrentExe) -ne (Get-FullPath $state.CurrentExe) -or [int]$old.Port -ne [int]$state.Port)
    if($changesRuntime){Assert-NoManagedRuntimeForScriptUpdate $old}
    Set-PrivateDataDirectory $dataDir $installId
    $transaction = New-FileTransaction $root
    $null = Save-TransactionFile $transaction (Join-Path $dataDir '.installer-bridge-process.json')
    # Modified files are renamed first, inside the transaction: a rollback renames them back.
    foreach ($item in $keepPlan) { $kept.Add([pscustomobject]@{ Path=$item.Path; KeptPath=(Move-TransactionKeep $transaction $item.Path $item.Sha256 $item.Directory) }) }
    foreach ($copy in $copies) {
        if (-not (Test-Path -LiteralPath $copy.Target) -or (Get-FileSha256 $copy.Target) -ne $copy.Sha256) { Copy-TransactionFile $transaction $copy.Source $copy.Target }
    }
    foreach ($relative in $fragments.Keys) {
        $target = Join-SafePath $root $relative
        if (-not (Test-Path -LiteralPath $target) -or (Get-FileSha256 $target) -ne $owned[$relative]) { Set-TransactionText $transaction $target $fragments[$relative] }
    }
    if ($old -and $old.Startup -and $old.Startup.Path -ne $startupPath -and (Test-Path -LiteralPath $old.Startup.Path)) { Remove-TransactionFile $transaction $old.Startup.Path }
    if ($leaveStartup) { $state.Startup = [pscustomobject]@{ Path=$old.Startup.Path; Sha256=$old.Startup.Sha256 } }
    elseif ($startupPath) {
        $shortcutSource = Join-Path $transaction.Stage 'startup.lnk'
        New-StartupShortcut $shortcutSource $root
        $shortcutHash = Get-FileSha256 $shortcutSource
        Copy-TransactionFile $transaction $shortcutSource $startupPath
        $state.Startup = [pscustomobject]@{ Path=$startupPath; Sha256=$shortcutHash }
    }
    if ($mcpPlan -and $mcpPlan.Edit.Changed) {
        if ((Test-Path -LiteralPath $mcpPlan.Path) -ne $mcpPlan.Existed -or ($mcpPlan.Existed -and (Get-FileSha256 $mcpPlan.Path) -ne $mcpPlan.OriginalHash)) { throw 'OpenCode settings changed while setup was preparing; no settings were overwritten.' }
        if ($mcpPlan.Backup) {
            $backupParent = [IO.Path]::GetDirectoryName($mcpPlan.Backup)
            if (-not (Test-Path -LiteralPath $backupParent)) { $null = New-Item -ItemType Directory -Path $backupParent -Force }
            [IO.File]::Copy($mcpPlan.Path, $mcpPlan.Backup, $false)
        }
        Set-TransactionText $transaction $mcpPlan.Path $mcpPlan.Edit.Text $(if ($mcpPlan.Existed) { $mcpPlan.OriginalHash } else { 'missing' })
    }
    $prunedFiles = New-Object 'System.Collections.Generic.List[string]'
    if ($pruneCandidates.Count) {
        $referencedApp = $null; $referencedResolved = $false
        foreach ($candidate in $pruneCandidates) {
            if ($candidate.App) {
                if (-not $referencedResolved) { $referencedApp = Get-ReferencedAppDirectories $old; $referencedResolved = $true }
                if ($null -eq $referencedApp -or $referencedApp.Contains([IO.Path]::GetDirectoryName($candidate.Target))) { continue }
            }
            if (Test-Path -LiteralPath $candidate.Target -PathType Leaf) {
                # A file the user changed, or one that is in use, stays on disk and in the record.
                if ((Get-FileSha256 $candidate.Target) -ne $candidate.Sha256) { continue }
                try { Remove-TransactionFile $transaction $candidate.Target }
                catch {
                    # Nothing was removed: forget the journal entry so rollback does not rewrite a file in use.
                    $lastEntry = $transaction.Journal.Count - 1
                    if ($lastEntry -ge 0 -and $transaction.Journal[$lastEntry].Path -eq $candidate.Target -and (Test-Path -LiteralPath $candidate.Target -PathType Leaf)) {
                        $transaction.Journal.RemoveAt($lastEntry); $null = $transaction.Seen.Remove($candidate.Target)
                    }
                    continue
                }
                $prunedFiles.Add($candidate.Target)
            } elseif (Test-Path -LiteralPath $candidate.Target) { continue }
            $owned.Remove($candidate.Path)
        }
        $state.OwnedFiles = @($owned.GetEnumerator() | ForEach-Object { [pscustomobject]@{ Path=$_.Key; Sha256=$_.Value } })
    }
    Set-TransactionText $transaction (Join-Path $root $script:AgentBrowserStateName) (ConvertTo-Json $state -Depth 40)
    $running = $null
    if($changesRuntime) {
        Assert-NoManagedRuntimeForScriptUpdate $old
        $stoppedOld=Stop-OwnedBridge $old $transaction
        Assert-NoManagedRuntimeForScriptUpdate $old
    }
    if (-not $NoStart) {
        $running = Start-OwnedBridge $state -Transaction $transaction
        $startedNew = -not $running.reused
    }
    $profileId = if ($requestedProfile) { Save-HarnessProfile $state $requestedProfile }
    $committed = $true
    try {
        $regKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\AgentBrowser\Installations\' + $state.InstallId)
        try { if ($regKey) { $regKey.SetValue('Path', $root) } } finally { if ($regKey) { $regKey.Dispose() } }
    } catch { Write-Warning ('Could not register installation location: ' + $_.Exception.Message) }
    # Folders emptied by the cleanup above; user files keep their folder.
    foreach ($pruned in $prunedFiles) {
        try {
            $parent = [IO.Path]::GetDirectoryName($pruned)
            while ($parent -and $parent.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $parent) -and @(Get-ChildItem -LiteralPath $parent -Force).Count -eq 0) {
                Assert-PlainPath $parent
                Remove-Item -LiteralPath $parent -Force
                $parent = [IO.Path]::GetDirectoryName($parent)
            }
        } catch { Write-Warning ('An emptied folder was left in place: ' + $_.Exception.Message) }
    }
    if (-not $Quiet) {
        Write-Host ('Installed AgentBrowser ' + $state.Version + ' in ' + $root)
        Write-Host ('Chrome: load the unpacked extension from ' + (Join-Path $root 'extension'))
        Write-Host ('Pairing: powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $root 'show-pairing.ps1') + '"')
        Write-Host ('Bridge URL: ws://127.0.0.1:' + $state.Port + '/extension')
        if ($profileId) { Write-Host ('Harness profile: ' + $profileId) }
        else { Write-Host 'Choose OpenCode, Pi or OMP and a Windows or WSL working directory in Options.' }
        Write-Host 'Existing model/provider/auth/session settings are preserved. No harness installation or model request was performed.'
        if ($old) { Write-Host 'Reload AgentBrowser in chrome://extensions (or edge://extensions for Microsoft Edge) after this update.' }
        Write-KeptSummary $kept $skipped
    }
    [pscustomobject]@{ Installed=$true; ProfileId=$profileId; Version=$state.Version; InstallDir=$root; ExtensionDir=(Join-Path $root 'extension'); Startup=$startupPath; Running=$running; McpFragment=(Join-Path $root 'examples\mcp-windows.json'); Kept=$kept.ToArray(); Skipped=$skipped.ToArray() }
} catch {
    $failure = $_
    if ($transaction -and -not $committed) {
        $rollbackErrors = New-Object 'System.Collections.Generic.List[string]'
        # Through the transaction: a marker cleaned up here must still roll back cleanly.
        if ($startedNew) {
            try { $null = Stop-OwnedBridge $state $transaction }
            catch { $rollbackOk = $false; $rollbackErrors.Add('stop new bridge: ' + $_.Exception.Message) }
        }
        try { Undo-FileTransaction $transaction }
        catch { $rollbackOk = $false; $rollbackErrors.Add('restore files: ' + $_.Exception.Message) }
        if ($stoppedOld) {
            try { $null = Start-OwnedBridge $old }
            catch { $rollbackOk = $false; $rollbackErrors.Add('restart previous bridge: ' + $_.Exception.Message) }
        }
        if ($rollbackErrors.Count -gt 0) {
            Write-Warning ('Rollback needs inspection: ' + $transaction.Stage + '. ' + ($rollbackErrors -join '; '))
        }
    }
    throw $failure
} finally {
    if ($transaction -and ($committed -or $rollbackOk)) {
        try { if (Test-Path -LiteralPath $transaction.Stage) { Remove-Item -LiteralPath $transaction.Stage -Recurse -Force } }
        catch { Write-Warning ('Could not remove temporary stage folder ' + $transaction.Stage + ': ' + $_.Exception.Message) }
    }
    if ($lock) {
        try { $lock.Dispose() } catch { }
        try { if (Test-Path -LiteralPath $lockPath) { Remove-Item -LiteralPath $lockPath -Force } } catch { }
    }
}
