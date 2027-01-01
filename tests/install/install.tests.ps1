#requires -Version 5.1
param(
    [Parameter(Mandatory=$true)][string]$BridgeExe,
    [string]$Scripts,
    [switch]$SkipProcessTests,
    [string]$WslDistribution,
    [switch]$KeepArtifacts
)
$ErrorActionPreference = 'Stop'
if (-not $Scripts) { $Scripts = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) '..\..\scripts' }
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
. (Join-Path $Scripts 'installer-common.ps1')
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('AgentBrowser-install-test-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $testRoot
$passed = 0
$activeInstalls = New-Object 'System.Collections.Generic.List[string]'
function Assert($Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Assert-Throws([scriptblock]$Action, [string]$Message) { $caught=$false; try { $null = & $Action } catch { $caught=$true }; Assert $caught $Message }
# Runs a script as a person does (no -Quiet): what it printed with Write-Host, and the result object after it.
function Spoken([scriptblock]$Action) {
    $all = @(& $Action 6>&1)
    $lines = @($all | Where-Object { $_ -is [Management.Automation.InformationRecord] } | ForEach-Object { [string]$_.MessageData })
    $results = @($all | Where-Object { $_ -isnot [Management.Automation.InformationRecord] })
    if ($results.Count -ne 1) { throw ('Expected one result after the summary, got ' + $results.Count + ': ' + ($lines -join ' / ')) }
    return [pscustomobject]@{ Lines=$lines; Result=$results[0] }
}
function Case([string]$Name, [scriptblock]$Action) { & $Action; $script:passed++; Write-Output ('PASS ' + $Name) }
function New-TestPackage([string]$Name, [string]$Version, [string[]]$ExtraFiles=@()) {
    $package = Join-Path $testRoot $Name
    $null = New-Item -ItemType Directory -Path (Join-Path $package 'extension') -Force
    foreach ($name in @('setup.ps1','uninstall.ps1','installer-common.ps1','start-bridge.ps1','start-bridge.cmd','show-pairing.ps1')) { Copy-Item -LiteralPath (Join-Path $Scripts $name) -Destination (Join-Path $package $name) }
    Copy-Item -LiteralPath $BridgeExe -Destination (Join-Path $package 'browser-bridge.exe')
    Write-Utf8Atomic (Join-Path $package 'extension\manifest.json') (ConvertTo-Json @{manifest_version=3;version=$Version;key='synthetic-test-key';name='Synthetic installer fixture'})
    Write-Utf8Atomic (Join-Path $package 'extension\background.js') ('// synthetic version ' + $Version)
    Write-Utf8Atomic (Join-Path $package 'README-install.md') 'Synthetic installation fixture, not a release package.'
    foreach ($name in @('CHANGELOG.md','LICENSE','SECURITY.md','docs/user-guide.md','docs/troubleshooting.md')) { Write-Utf8Atomic (Join-Path $package $name) 'Synthetic release documentation.' }
    Write-Utf8Atomic (Join-Path $package 'THIRD_PARTY_NOTICES') 'Synthetic installer test only.'
    foreach ($extra in $ExtraFiles) { Write-Utf8Atomic (Join-Path $package $extra) ('// synthetic asset ' + $Version) }
    $files = @(Get-ChildItem -LiteralPath $package -Recurse -File | ForEach-Object { [pscustomobject]@{ Path=$_.FullName.Substring($package.Length+1).Replace('\','/'); Sha256=(Get-FileSha256 $_.FullName) } })
    Write-Utf8Atomic (Join-Path $package 'package-manifest.json') (ConvertTo-Json @{Product='agent-browser';Platform='windows-x64';Version=$Version;Files=$files} -Depth 10)
    return $package
}
# A port that nobody uses and Windows still refuses to open (reserved for Hyper-V, WSL or containers), or 0.
# It also refuses a port that its own web service holds (80, 5985): something answers there.
function Refused-Port {
    foreach ($line in (& netsh.exe interface ipv4 show excludedportrange protocol=tcp)) {
        $number=0; if (-not [int]::TryParse(@($line -split '\s+' | Where-Object { $_ })[0], [ref]$number)) { continue }
        $probe=New-Object Net.Sockets.Socket([Net.Sockets.AddressFamily]::InterNetwork, [Net.Sockets.SocketType]::Stream, [Net.Sockets.ProtocolType]::Tcp)
        $denied=$false
        try { $probe.Bind((New-Object Net.IPEndPoint([Net.IPAddress]::Loopback, $number))) } catch { $denied=$_.Exception.GetBaseException().SocketErrorCode -eq 'AccessDenied' } finally { $probe.Dispose() }
        if (-not $denied) { continue }
        $client=New-Object Net.Sockets.TcpClient
        try { $answers=$client.BeginConnect([Net.IPAddress]::Loopback, $number, $null, $null).AsyncWaitHandle.WaitOne(300) -and $client.Connected } finally { $client.Dispose() }
        if (-not $answers) { return $number }
    }
    return 0
}
function Free-Port { $listener=New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback,0); $listener.Start(); $number=$listener.LocalEndpoint.Port; $listener.Stop(); return $number }
$success = $false
try {

    Case 'rollback preserves concurrent settings and restores unaffected files' {
        foreach($mutation in @('text','copy','remove')) {
            $transaction=New-FileTransaction $testRoot
            $first=Join-Path $testRoot ('rollback-first-' + $mutation + '.json')
            $conflict=Join-Path $testRoot ('rollback-conflict-' + $mutation + '.json')
            $source=Join-Path $testRoot ('rollback-source-' + $mutation + '.json')
            Write-Utf8Atomic $first 'first-original';Write-Utf8Atomic $conflict 'conflict-original';Write-Utf8Atomic $source 'installer-copy'
            Set-TransactionText $transaction $first 'installer-first'
            if($mutation -eq 'text'){Set-TransactionText $transaction $conflict 'installer-text'}
            elseif($mutation -eq 'copy'){Copy-TransactionFile $transaction $source $conflict}
            else {Remove-TransactionFile $transaction $conflict}
            Write-Utf8Atomic $conflict 'concurrent-user-edit'
            Assert-Throws { Undo-FileTransaction $transaction } 'Rollback did not report a concurrent edit'
            Assert ((Read-Utf8Text $conflict) -eq 'concurrent-user-edit') 'Rollback overwrote a user edit'
            Assert ((Read-Utf8Text $first) -eq 'first-original') 'Rollback skipped unaffected earlier changes'
            Assert (Test-Path -LiteralPath $transaction.Journal[1].Backup) 'Recovery backup is missing'
            Assert (Test-Path -LiteralPath (Join-Path $transaction.Stage 'recovery.json')) 'Recovery path/hash journal is missing'
        }
    }
    Case 'rollback waits for a file that a closing program still holds' {
        $source=Join-Path $testRoot 'held-source.txt'; $held=Join-Path $testRoot 'held.txt'; $ready=Join-Path $testRoot 'held-ready.txt'
        Write-Utf8Atomic $source 'installer copy'
        $transaction=New-FileTransaction $testRoot
        Copy-TransactionFile $transaction $source $held
        $hold='$file=[IO.File]::Open("' + $held + '","Open","Read","Read");[IO.File]::WriteAllText("' + $ready + '","");Start-Sleep -Milliseconds 1500;$file.Close()'
        $holder=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-EncodedCommand',[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($hold))) -WindowStyle Hidden -PassThru
        for ($i=0; $i -lt 300 -and -not (Test-Path -LiteralPath $ready); $i++) { Start-Sleep -Milliseconds 50 }
        Assert (Test-Path -LiteralPath $ready) 'The fixture never held the file'
        try { Undo-FileTransaction $transaction } finally { $holder.WaitForExit() }
        Assert (-not (Test-Path -LiteralPath $held)) 'Rollback left a file that was in use for a moment'
    }
    Case 'a kept file is renamed inside the transaction, never onto a taken name, and renamed back on rollback' {
        $keepDir=Join-Path $testRoot 'keep-unit'; $null=New-Item -ItemType Directory -Path $keepDir
        $file=Join-Path $keepDir 'notes.txt'; Write-Utf8Atomic $file 'user bytes'; $hash=Get-FileSha256 $file
        $transaction=New-FileTransaction $keepDir
        $keptPath=Move-TransactionKeep $transaction $file $hash
        Assert (-not (Test-Path -LiteralPath $file) -and (Test-KeptName $keptPath) -and [IO.Path]::GetDirectoryName($keptPath) -eq $keepDir -and (Get-FileSha256 $keptPath) -eq $hash) 'Keep did not rename the file beside the original'
        Set-TransactionText $transaction $file 'package bytes'
        Undo-FileTransaction $transaction
        Assert ((Get-FileSha256 $file) -eq $hash -and -not (Test-Path -LiteralPath $keptPath)) 'Rollback did not rename the kept file back'
        # Names for the next half minute are taken, as by an earlier kept copy in the same second.
        $now=[DateTime]::UtcNow; $blockers=@()
        foreach ($offset in -1..30) { $name=Get-KeptPath $file $keepDir $now.AddSeconds($offset) 0; if (-not (Test-Path -LiteralPath $name)) { Write-Utf8Atomic $name 'occupied'; $blockers+=$name } }
        $second=Move-TransactionKeep (New-FileTransaction $keepDir) $file $hash
        Assert ($second -match '\.user-modified-\d{8}-\d{6}-\d+\.txt$' -and (Get-FileSha256 $second) -eq $hash) 'A taken kept name was not skipped'
        foreach ($blocker in $blockers) { Assert ((Read-Utf8Text $blocker) -eq 'occupied') 'A file with a kept name was overwritten' }
        Assert (-not (Test-KeptName 'README-install.md') -and (Test-KeptName 'extension/a.user-modified-20260101-000000-2.js') -and (Test-KeptName 'LICENSE.user-modified-20260101-000000')) 'Kept-name recognition is wrong'
    }
    $package1 = New-TestPackage 'package 1' '0.1.0'
    $package2 = New-TestPackage 'package 2' '0.2.0'
    Case 'an interrupted first installation can be run again' {
        $dir=Join-Path $testRoot 'interrupted install'; $activeInstalls.Add($dir)
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $dir -NoStart -NoStartup -Quiet
        $installId=(Read-InstallState $dir).InstallId
        # Setup writes its record last: without it the folder is as if the first run had been cut off just before.
        Remove-Item -LiteralPath (Join-Path $dir $script:AgentBrowserStateName) -Force
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $dir -NoStart -NoStartup -Quiet
        Assert ((Read-InstallState $dir).InstallId -eq $installId) 'The second run did not continue the first one'
        $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $dir -RemoveData -Quiet
        Assert (-not (Test-Path -LiteralPath $dir)) 'Uninstall left files of the interrupted run'
    }
    Case 'an interrupted update can be run again, while a foreign file in its place still blocks it' {
        $dir=Join-Path $testRoot 'interrupted update'; $activeInstalls.Add($dir)
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $dir -NoStart -NoStartup -Quiet
        $left=Join-Path $dir ('app\0.2.0-' + (Get-FileSha256 (Join-Path $package2 'browser-bridge.exe')).Substring(0,12) + '\browser-bridge.exe')
        $recovery=Join-Path $dir ('.transaction-' + [guid]::NewGuid().ToString('N') + '\recovery.json')
        foreach ($path in @($left, $recovery)) { $null=New-Item -ItemType Directory -Path (Split-Path -Parent $path); Write-Utf8Atomic $path 'a file of someone else' }
        Assert-Throws { & (Join-Path $package2 'setup.ps1') -InstallDir $dir -NoStart -NoStartup -Quiet } 'A foreign file was accepted'
        Assert ((Read-Utf8Text $left) -eq 'a file of someone else' -and (Read-InstallState $dir).Version -eq '0.1.0') 'The refused update changed something'
        Copy-Item -LiteralPath (Join-Path $package2 'browser-bridge.exe') -Destination $left -Force
        $null=& (Join-Path $package2 'setup.ps1') -InstallDir $dir -NoStart -NoStartup -Quiet
        $state=Read-InstallState $dir
        Assert ($state.Version -eq '0.2.0' -and (Get-FullPath $state.CurrentExe) -eq (Get-FullPath $left)) 'The update did not take over its own file'
        $null=& (Join-Path $package2 'uninstall.ps1') -InstallDir $dir -RemoveData -Quiet
        # What the interrupted run saved for a manual recovery is nobody's to delete.
        Assert (-not (Test-Path -LiteralPath $left) -and (Read-Utf8Text $recovery) -eq 'a file of someone else') 'Uninstall kept the file that was taken over, or removed the recovery data'
    }
    Case 'migrating an owned v1 registration to v2 preserves other settings and survives upgrades' {
        $dir = Join-Path $testRoot 'migrate v2'
        $cfg = Join-Path $testRoot 'migrate.jsonc'
        $activeInstalls.Add($dir)
        Write-Utf8Atomic $cfg ('{ // keep' + "`r`n" + '"model":"fixture/model"}')
        $null = & (Join-Path $package1 'setup.ps1') -InstallDir $dir -OpenCodeConfig $cfg -Port (Free-Port) -NoStart -NoStartup -Quiet
        $v1 = Read-InstallState $dir
        $before = Get-FileSha256 $cfg
        if (-not $SkipProcessTests) {
            $busy = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback,0)
            $busy.Start()
            try {
                $portInUse = $busy.LocalEndpoint.Port
                Assert-Throws { & (Join-Path $package2 'setup.ps1') -InstallDir $dir -V2 -Port $portInUse -NoStartup -Quiet } 'Port conflict was treated as success during migration'
                Assert ((Get-FileSha256 $cfg) -eq $before) 'Failed v2 migration changed v1 settings'
                Assert ((Read-InstallState $dir).CurrentExe -eq $v1.CurrentExe) 'Failed migration did not restore the original installation'
            } finally { $busy.Stop() }
        }
        $null = & (Join-Path $package2 'setup.ps1') -InstallDir $dir -V2 -NoStart -NoStartup -Quiet
        $state = Read-InstallState $dir
        $changed = Read-Utf8Text $cfg
        $config = ConvertFrom-Json (Get-JsonMinified $changed)
        Assert ($null -eq $config.mcp.browser -and $config.mcp.servers.browser.command[0] -eq $state.CurrentExe) 'Owned legacy server was not migrated'
        Assert ($state.Mcp.Schema -eq 'v2' -and $state.InstallId -eq $v1.InstallId) 'Wrong schema or changed identity'
        Assert ($config.mcp.servers.browser.codemode -eq $false -and $config.mcp.servers.browser.disabled -eq $false) 'V2 tools must be offered natively'
        Assert ($config.model -eq 'fixture/model' -and $changed.Contains('// keep')) 'Migration changed unrelated settings'
        Assert ((Get-FileSha256 $state.Mcp.Backups[-1]) -eq $before) 'Missing pre-migration backup'
        $null = & (Join-Path $package2 'setup.ps1') -InstallDir $dir -NoStart -NoStartup -Quiet
        Assert ((Read-Utf8Text $cfg) -ceq $changed) 'Repeat installation rewrote v2 settings'
        $null = & (Join-Path $package2 'uninstall.ps1') -InstallDir $dir -Quiet
        $after = ConvertFrom-Json (Get-JsonMinified (Read-Utf8Text $cfg))
        Assert ($null -eq $after.mcp -and $after.model -eq 'fixture/model') 'Removal failed to clean the migrated entry'
        Assert (@(Get-ChildItem -LiteralPath (Join-Path $dir 'data\settings-backups') -Filter 'opencode-uninstall-*.bak').Count -eq 1) 'Removal backup was not saved under data'
    }
    Case 'detected v2 settings also select v2 for the examples and installation record' {
        $dir = Join-Path $testRoot 'auto v2'
        $cfg = Join-Path $testRoot 'auto.jsonc'
        $activeInstalls.Add($dir)
        Write-Utf8Atomic $cfg '{"mcp":{"servers":{"other":{"type":"local","command":["fixture"]}}}}'
        $null = & (Join-Path $package1 'setup.ps1') -InstallDir $dir -OpenCodeConfig $cfg -NoStart -NoStartup -Quiet
        $state = Read-InstallState $dir
        $example = ConvertFrom-Json (Read-Utf8Text (Join-Path $dir 'examples\mcp-windows.json'))
        Assert ($state.Mcp.Schema -eq 'v2' -and $example.mcp.servers.browser.command[0] -eq $state.CurrentExe) 'Auto-detected v2 schema inconsistent'
        $null = & (Join-Path $package1 'uninstall.ps1') -InstallDir $dir -RemoveData -Quiet
        $kept = (ConvertFrom-Json (Get-JsonMinified (Read-Utf8Text $cfg))).mcp.servers
        Assert ($null -eq $kept.browser -and $kept.other.command[0] -eq 'fixture') 'Sibling server lost'
    }
    Case 'new installation preserves managed directory inheritance' {
        $parent=Join-Path $testRoot 'inherited-write-parent'
        $null=New-Item -ItemType Directory $parent
        $acl=[IO.Directory]::GetAccessControl($parent)
        $sid=New-Object Security.Principal.SecurityIdentifier('S-1-1-0')
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'Write','ContainerInherit,ObjectInherit','InheritOnly','Allow')))
        [IO.Directory]::SetAccessControl($parent,$acl)
        $parentAcl=[IO.Directory]::GetAccessControl($parent).GetSecurityDescriptorSddlForm('Access,Owner,Group')
        $privateInstall=Join-Path $parent 'private-install';$activeInstalls.Add($privateInstall);$managedPort=Free-Port
        $managed=& (Join-Path $package1 'setup.ps1') -InstallDir $privateInstall -Port $managedPort -NoStartup -NoStart:$SkipProcessTests -Quiet
        Assert (-not [IO.Directory]::GetAccessControl($privateInstall).AreAccessRulesProtected) 'New installation discarded managed directory inheritance'
        $installedAcl=[IO.Directory]::GetAccessControl($privateInstall).GetSecurityDescriptorSddlForm('Access,Owner,Group')
        $managedId=(Read-InstallState $privateInstall).InstallId
        $repeatManaged=& (Join-Path $package1 'setup.ps1') -InstallDir $privateInstall -Port $managedPort -NoStartup -NoStart:$SkipProcessTests -Quiet
        Assert ((Read-InstallState $privateInstall).InstallId -eq $managedId) 'Managed path reinstall changed identity'
        Assert ([IO.Directory]::GetAccessControl($privateInstall).GetSecurityDescriptorSddlForm('Access,Owner,Group') -eq $installedAcl) 'Managed path reinstall changed directory policy'
        if(-not $SkipProcessTests){Assert ($managed.Running.running -and $repeatManaged.Running.pid -eq $managed.Running.pid -and $repeatManaged.Running.reused) 'Managed path start or process reuse failed'}
        $null=Assert-InstallRoot $privateInstall
        $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $privateInstall -RemoveData -Quiet
        Assert ([IO.Directory]::GetAccessControl($parent).GetSecurityDescriptorSddlForm('Access,Owner,Group') -eq $parentAcl) 'Managed path lifecycle changed parent directory policy'
        if(-not $SkipProcessTests){Assert (-not (Get-Process -Id ([int]$managed.Running.pid) -ErrorAction SilentlyContinue)) 'Managed path uninstall left its Bridge running'}
    }
    Case 'installs where the folder policy refuses permission changes' {
        # Modify has no "change permissions" right, and the OWNER RIGHTS entry takes away the owner's implicit one.
        $locked=Join-Path $testRoot 'no-permission-change'
        $null=New-Item -ItemType Directory $locked
        $policy=New-Object Security.AccessControl.DirectorySecurity
        $policy.SetAccessRuleProtection($true,$false)
        foreach($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User,(New-Object Security.Principal.SecurityIdentifier('S-1-3-4')))){
            $policy.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'Modify','ContainerInherit,ObjectInherit','None','Allow')))
        }
        [IO.Directory]::SetAccessControl($locked,$policy)
        $probe=Join-Path $locked 'probe';$null=New-Item -ItemType Directory $probe;$refused=$false
        try{$changed=[IO.Directory]::GetAccessControl($probe);$changed.SetAccessRuleProtection($true,$true);[IO.Directory]::SetAccessControl($probe,$changed)}catch{$refused=$true}
        Remove-Item -LiteralPath $probe
        Assert $refused 'Fixture error: this folder still lets the user change permissions'
        $lockedAcl=[IO.Directory]::GetAccessControl($locked).GetSecurityDescriptorSddlForm('Access,Owner,Group')
        $lockedInstall=Join-Path $locked 'install';$activeInstalls.Add($lockedInstall);$lockedPort=Free-Port
        $first=& (Join-Path $package1 'setup.ps1') -InstallDir $lockedInstall -Port $lockedPort -NoStartup -NoStart:$SkipProcessTests -Quiet
        $lockedId=(Read-InstallState $lockedInstall).InstallId
        if(-not $SkipProcessTests){Assert $first.Running.running 'Bridge did not start in a folder that refuses permission changes'}
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $lockedInstall -Port $lockedPort -NoStartup -NoStart:$SkipProcessTests -Quiet
        Assert ((Read-InstallState $lockedInstall).InstallId -eq $lockedId) 'Reinstall changed identity in a folder that refuses permission changes'
        $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $lockedInstall -RemoveData -Quiet
        Assert ([IO.Directory]::GetAccessControl($locked).GetSecurityDescriptorSddlForm('Access,Owner,Group') -eq $lockedAcl) 'Installer changed the folder policy'
    }
    Case 'update removes unshipped owned files and keeps the current and previous executables' {
        $pruneA=New-TestPackage 'prune a' '0.5.0' @('extension\assets\index-old.js')
        $pruneB=New-TestPackage 'prune b' '0.6.0' @('extension\assets\index-new.js')
        $pruneC=New-TestPackage 'prune c' '0.7.0'
        $pruneD=New-TestPackage 'prune d' '0.8.0'
        $pruneInstall=Join-Path $testRoot 'prune install'; $activeInstalls.Add($pruneInstall)
        $null=& (Join-Path $pruneA 'setup.ps1') -InstallDir $pruneInstall -NoStartup -NoStart -Quiet
        $stateA=Read-InstallState $pruneInstall
        $oldAsset=Join-Path $pruneInstall 'extension\assets\index-old.js'; $userFile=Join-Path $pruneInstall 'extension\assets\user-note.txt'
        Assert (Test-Path -LiteralPath $oldAsset) 'Fixture asset was not installed'
        Write-Utf8Atomic $userFile 'mine'
        # A file the user edited is never deleted: the update keeps it under another name and goes on.
        Write-Utf8Atomic $oldAsset 'user edit'
        $resultB=& (Join-Path $pruneB 'setup.ps1') -InstallDir $pruneInstall -NoStartup -NoStart -Quiet
        $stateB=Read-InstallState $pruneInstall
        $keptAsset=@(Get-ChildItem -LiteralPath (Join-Path $pruneInstall 'extension\assets') -Filter 'index-old.user-modified-*.js' | Where-Object { Test-KeptName $_.Name })
        Assert ($stateB.Version -eq '0.6.0' -and $keptAsset.Count -eq 1 -and (Read-Utf8Text $keptAsset[0].FullName) -eq 'user edit') 'A modified obsolete file was not kept'
        Assert (@($resultB.Kept).Count -eq 1 -and $resultB.Kept[0].KeptPath -eq $keptAsset[0].FullName -and $resultB.Kept[0].Path -eq $oldAsset) 'The result does not list the kept copy'
        Assert (@($stateB.OwnedFiles | Where-Object { Test-KeptName $_.Path }).Count -eq 0) 'A kept copy is recorded as owned'
        Assert (-not (Test-Path -LiteralPath $oldAsset)) 'An unshipped owned asset was left behind'
        Assert (@($stateB.OwnedFiles | Where-Object { $_.Path.Replace('\','/') -eq 'extension/assets/index-old.js' }).Count -eq 0) 'A removed asset is still recorded as owned'
        Assert ((Test-Path -LiteralPath (Join-Path $pruneInstall 'extension\assets\index-new.js')) -and (Read-Utf8Text $userFile) -eq 'mine') 'Cleanup touched a current or user file'
        Assert ((Test-Path -LiteralPath $stateA.CurrentExe) -and (Test-Path -LiteralPath $stateB.CurrentExe)) 'The previous executable was not kept'
        # An executable recorded by runtime.json stays even when it is neither current nor previous.
        $runtimePath=Join-Path $stateB.DataDir 'runtime.json'
        Write-Utf8Atomic $runtimePath (ConvertTo-Json @{ version=1; profiles=@{ ext=@{ kind='external' } }; runtimes=@{ ext=@{ baseUrl='https://external.invalid'; bridgeExecutable=$stateA.CurrentExe } } } -Depth 6)
        $null=& (Join-Path $pruneC 'setup.ps1') -InstallDir $pruneInstall -NoStartup -NoStart -Quiet
        $stateC=Read-InstallState $pruneInstall
        Assert ((Test-Path -LiteralPath $stateA.CurrentExe) -and (Test-Path -LiteralPath $stateB.CurrentExe)) 'A referenced or previous executable was removed'
        Remove-Item -LiteralPath $runtimePath
        $null=& (Join-Path $pruneD 'setup.ps1') -InstallDir $pruneInstall -NoStartup -NoStart -Quiet
        $stateD=Read-InstallState $pruneInstall
        Assert (-not (Test-Path -LiteralPath $stateA.CurrentExe) -and -not (Test-Path -LiteralPath $stateB.CurrentExe)) 'Unused old executables were left behind'
        Assert (-not (Test-Path -LiteralPath ([IO.Path]::GetDirectoryName($stateA.CurrentExe)))) 'An emptied executable folder was left behind'
        Assert ((Test-Path -LiteralPath $stateC.CurrentExe) -and (Test-Path -LiteralPath $stateD.CurrentExe)) 'The current or previous executable was removed'
        Assert (@($stateD.OwnedFiles | Where-Object { $_.Path -like 'app/*' }).Count -eq 2) 'Removed executables are still recorded as owned'
        $null=& (Join-Path $pruneD 'setup.ps1') -InstallDir $pruneInstall -NoStartup -NoStart -Quiet
        Assert (Test-Path -LiteralPath $stateC.CurrentExe) 'Reapplying the same version removed the previous executable'
        $null=& (Join-Path $pruneD 'uninstall.ps1') -InstallDir $pruneInstall -RemoveData -Quiet
        Assert (Test-Path -LiteralPath $userFile) 'Uninstall removed a user file'
    }
    Case 'a process reported with the long-path prefix is read like any other' {
        Assert ((Get-ProcessImage '\\?\C:\Windows\System32\conhost.exe') -eq 'C:\Windows\System32\conhost.exe') 'A \\?\ drive path was not read as a plain path'
        Assert ((Get-ProcessImage '\\?\UNC\server\share\x.exe') -eq '\\server\share\x.exe') 'A \\?\UNC path was not read as a UNC path'
        Assert ($null -eq (Get-ProcessImage '') -and $null -eq (Get-ProcessImage '\Device\HarddiskVolume3\x.exe:bad')) 'An unreadable image path was not reported as unknown'
        $prefixPackage=New-TestPackage 'prefix' '0.5.1'
        $prefixInstall=Join-Path $testRoot 'prefix install'; $activeInstalls.Add($prefixInstall)
        $null=& (Join-Path $prefixPackage 'setup.ps1') -InstallDir $prefixInstall -NoStartup -NoStart -Quiet
        $prefixState=Read-InstallState $prefixInstall
        $holder=Join-Path ([IO.Path]::GetDirectoryName($prefixState.CurrentExe)) 'prefixed-holder.exe'
        Copy-Item -LiteralPath (Join-Path $env:WINDIR 'System32\PING.EXE') -Destination $holder
        $info=New-Object Diagnostics.ProcessStartInfo(('\\?\' + $holder), '-n 60 127.0.0.1'); $info.UseShellExecute=$false; $info.CreateNoWindow=$true
        $running=[Diagnostics.Process]::Start($info)
        try {
            $reported=(Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $running.Id)).ExecutablePath
            Assert ($reported -and $reported.StartsWith('\\?\')) ('The test process is not reported with the prefix: ' + $reported)
            $referenced=Get-ReferencedAppDirectories $prefixState
            Assert ($null -ne $referenced) 'One prefixed process made every executable unverifiable'
            Assert ($referenced.Contains([IO.Path]::GetDirectoryName($prefixState.CurrentExe))) 'A prefixed process in the app folder was not seen as using it'
        } finally { if (-not $running.HasExited) { $running.Kill(); $null=$running.WaitForExit(5000) }; Remove-Item -LiteralPath $holder -Force -ErrorAction SilentlyContinue }
        $null=& (Join-Path $prefixPackage 'uninstall.ps1') -InstallDir $prefixInstall -RemoveData -Quiet
    }
    $install = Join-Path $testRoot '사용자 설치 & 공백'
    # Include a character outside legacy Windows ANSI code pages on every locale.
    $startup = Join-Path $testRoot ('합성 Startup ' + [char]::ConvertFromUtf32(0x1F9EA))
    $settings = Join-Path $testRoot 'OpenCode 설정.jsonc'
    $original = '{ // keep Korean comment: 보존' + "`r`n" + '"model":"corp/model","provider":{"corp":{"options":{"apiKey":"synthetic-not-a-secret"}}},"mcp":{"other":{"type":"local","command":["other.exe"]},},}'
    Write-Utf8Atomic $settings $original
    $originalHash = Get-FileSha256 $settings
    $activeInstalls.Add($install)
    Case 'first install, Unicode paths, Startup and actual-path MCP fragment' {
        $result = & (Join-Path $package1 'setup.ps1') -InstallDir $install -StartupDir $startup -OpenCodeConfig $settings -NoStart -Quiet
        Assert $result.Installed 'Install result missing'
        Assert (Test-Path -LiteralPath (Join-Path $install 'extension\manifest.json')) 'Stable extension missing'
        Assert (Test-Path -LiteralPath (Join-Path $install 'docs\user-guide.md')) 'Installed user guide missing'
        Assert (Test-Path -LiteralPath (Join-Path $install 'CHANGELOG.md')) 'Installed changelog missing'
        Assert (Test-Path -LiteralPath (Join-Path $startup 'AgentBrowser.lnk')) 'Startup shortcut missing'
        $state = Read-InstallState $install
        Assert ($state.CurrentExe.Contains('\app\')) 'Executable should be versioned'
        Assert ((Get-Acl -LiteralPath $state.DataDir).AreAccessRulesProtected) 'Credential directory still inherits broad access'
        $fragment = (Read-Utf8Text (Join-Path $install 'examples\mcp-windows.json')) | ConvertFrom-Json
        Assert ($fragment.mcp.browser.command[0] -eq $state.CurrentExe) 'Fragment executable not installed path'
        Assert ((Get-FileSha256 $state.Mcp.Backups[0]) -eq $originalHash) 'Original settings backup changed bytes'
    }
    $firstState = Read-InstallState $install
    $afterFirst = Get-FileSha256 $settings
    Case 'repeat install does not replace identity or rewrite settings' {
        $null = & (Join-Path $package1 'setup.ps1') -InstallDir $install -StartupDir $startup -NoStart -Quiet
        $state = Read-InstallState $install
        Assert ($state.InstallId -eq $firstState.InstallId) 'Install identity changed'
        Assert ((Get-FileSha256 $settings) -eq $afterFirst) 'Repeated merge changed settings'
        Assert (@($state.Mcp.Backups).Count -eq 1) 'Repeated merge created another backup'
    }
    Case 'upgrade preserves user model edits, comments, other MCP and data' {
        Write-Utf8Atomic $settings ((Read-Utf8Text $settings).Replace('corp/model','corp/new-model'))
        Write-Utf8Atomic (Join-Path $install 'data\keep-profile.json') '{"synthetic":"preserve"}'
        $null = & (Join-Path $package2 'setup.ps1') -InstallDir $install -StartupDir $startup -NoStart -Quiet
        $state = Read-InstallState $install
        Assert ($state.Version -eq '0.2.0') 'Version not upgraded'
        Assert ($state.InstallId -eq $firstState.InstallId) 'Upgrade changed ownership identity'
        Assert ($state.CurrentExe -ne $firstState.CurrentExe) 'Upgrade did not use a new versioned path'
        $text=Read-Utf8Text $settings; $config=ConvertFrom-Json (Get-JsonMinified $text)
        Assert ($config.model -eq 'corp/new-model') 'User model edit lost'
        Assert ($text.Contains('보존')) 'JSONC comment lost'
        Assert ($config.mcp.other.command[0] -eq 'other.exe') 'Other MCP was changed'
        Assert ($config.provider.corp.options.apiKey -eq 'synthetic-not-a-secret') 'Provider data changed'
        Assert (Test-Path -LiteralPath (Join-Path $install 'data\keep-profile.json')) 'Profile data lost'
    }
    Case 'update leaves a modified browser entry unchanged and reports it' {
        $ownedText=Read-Utf8Text $settings
        Write-Utf8Atomic $settings ($ownedText.Replace('browser-bridge.exe','user-edited.exe'))
        $changedHash=Get-FileSha256 $settings
        $before=Read-InstallState $install
        $updated=& (Join-Path $package2 'setup.ps1') -InstallDir $install -StartupDir $startup -NoStart -Quiet
        Assert ($updated.Installed -and (Get-FileSha256 $settings) -eq $changedHash) 'Update changed a modified MCP entry or did not complete'
        Assert (@($updated.Skipped).Count -eq 1 -and $updated.Skipped[0].Item -eq $settings -and $updated.Skipped[0].Reason -like '*modified*') 'The modified MCP entry was not reported as skipped'
        Assert ((Read-InstallState $install).Mcp.EntryHash -eq $before.Mcp.EntryHash) 'The skipped registration record changed, so the next run would not recognise it'
        Write-Utf8Atomic $settings $ownedText
    }
    Case 'uninstall leaves a modified browser entry; a removed one is recreated only on request' {
        $mcpInstall=Join-Path $testRoot 'mcp skip install'; $mcpSettings=Join-Path $testRoot 'mcp-skip.jsonc'; $activeInstalls.Add($mcpInstall)
        Write-Utf8Atomic $mcpSettings '{"model":"corp/keep"}'
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $mcpInstall -NoStartup -NoStart -OpenCodeConfig $mcpSettings -Quiet
        Write-Utf8Atomic $mcpSettings ((Read-Utf8Text $mcpSettings).Replace('browser-bridge.exe','user-edited.exe')); $edited=Get-FileSha256 $mcpSettings
        $removed=& (Join-Path $package1 'uninstall.ps1') -InstallDir $mcpInstall -Quiet
        Assert ($removed.Removed -and -not (Test-Path -LiteralPath (Join-Path $mcpInstall '.agent-browser-install.json'))) 'Uninstall did not complete'
        Assert ((Get-FileSha256 $mcpSettings) -eq $edited) 'Uninstall changed a modified MCP entry'
        Assert (@($removed.Skipped).Count -eq 1 -and $removed.Skipped[0].Item -eq $mcpSettings) 'Uninstall did not report the skipped entry'
        Write-Utf8Atomic $mcpSettings '{"model":"corp/keep"}'
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $mcpInstall -NoStartup -NoStart -OpenCodeConfig $mcpSettings -Quiet
        Write-Utf8Atomic $mcpSettings '{"model":"corp/keep"}'; $deleted=Get-FileSha256 $mcpSettings
        $again=& (Join-Path $package2 'setup.ps1') -InstallDir $mcpInstall -NoStartup -NoStart -Quiet
        Assert ($again.Installed -and (Get-FileSha256 $mcpSettings) -eq $deleted) 'An automatic update recreated a removed entry'
        Assert (@($again.Skipped).Count -eq 1 -and $again.Skipped[0].Reason -like '*removed*-RegisterMissing*') 'The removed entry was not reported as skipped'
        $null=& (Join-Path $package2 'setup.ps1') -InstallDir $mcpInstall -NoStartup -NoStart -RegisterMissing -Quiet
        $config=ConvertFrom-Json (Get-JsonMinified (Read-Utf8Text $mcpSettings))
        Assert ($config.mcp.browser -and $config.model -eq 'corp/keep') '-RegisterMissing did not register the entry again'
        $null=& (Join-Path $package2 'uninstall.ps1') -InstallDir $mcpInstall -RemoveData -Quiet
    }
    Case 'missing owned files and user-added files are handled safely on uninstall' {
        Remove-Item -LiteralPath (Join-Path $install 'extension\background.js')
        Write-Utf8Atomic (Join-Path $install 'user-note.txt') 'keep this user file'
        $null = & (Join-Path $package2 'uninstall.ps1') -InstallDir $install -Quiet
        Assert (-not (Test-Path -LiteralPath (Join-Path $startup 'AgentBrowser.lnk'))) 'Startup entry remained'
        $config=ConvertFrom-Json (Get-JsonMinified (Read-Utf8Text $settings))
        Assert ($null -eq $config.mcp.browser) 'Owned MCP was not removed'
        Assert ($config.mcp.other.command[0] -eq 'other.exe' -and $config.model -eq 'corp/new-model') 'User config was not preserved'
        Assert (Test-Path -LiteralPath (Join-Path $install 'data\keep-profile.json')) 'Default uninstall removed data'
        Assert (Test-Path -LiteralPath (Join-Path $install 'user-note.txt')) 'Uninstall removed an unowned file'
        $again=& (Join-Path $package2 'uninstall.ps1') -InstallDir $install -Quiet
        Assert $again.AlreadyRemoved 'Second uninstall was not a safe no-op'
    }
    Case 'reinstall reuses retained pairing/profile ownership' {
        $null = & (Join-Path $package2 'setup.ps1') -InstallDir $install -StartupDir $startup -NoStart -Quiet
        Assert ((Read-InstallState $install).InstallId -eq $firstState.InstallId) 'Reinstall did not reuse retained data identity'
        $null = & (Join-Path $package2 'uninstall.ps1') -InstallDir $install -RemoveData -Quiet
        Assert (-not (Test-Path -LiteralPath (Join-Path $install 'data'))) 'Explicit RemoveData did not remove owned data'
        Assert (Test-Path -LiteralPath (Join-Path $install 'user-note.txt')) 'RemoveData removed unrelated user files'
    }
    Case 'unowned browser entry, invalid JSONC and missing package files fail before installation' {
        $conflict = Join-Path $testRoot 'conflict.jsonc'; Write-Utf8Atomic $conflict '{"model":"keep","mcp":{"browser":{"type":"local","command":["user.exe"]}}}'
        $conflictHash=Get-FileSha256 $conflict; $blocked=Join-Path $testRoot 'blocked install'
        Assert-Throws { & (Join-Path $package1 'setup.ps1') -InstallDir $blocked -StartupDir $startup -OpenCodeConfig $conflict -NoStart -Quiet } 'Unowned MCP was accepted'
        Assert ((Get-FileSha256 $conflict) -eq $conflictHash) 'Unowned MCP was altered'
        Assert (-not (Test-Path -LiteralPath $blocked)) 'Conflict created partial installation'
        Write-Utf8Atomic $conflict '{ broken'
        Assert-Throws { & (Join-Path $package1 'setup.ps1') -InstallDir $blocked -StartupDir $startup -OpenCodeConfig $conflict -NoStart -Quiet } 'Invalid JSONC accepted'
        $missing=New-TestPackage 'missing package' '0.3.0'; Remove-Item -LiteralPath (Join-Path $missing 'extension\background.js')
        Assert-Throws { & (Join-Path $missing 'setup.ps1') -InstallDir $blocked -StartupDir $startup -NoStart -Quiet } 'Incomplete release was accepted'
        Assert (-not (Test-Path -LiteralPath $blocked)) 'Missing file left a partial installation'
    }
    Case 'unowned Startup and modified product files are not overwritten' {
        $customStartup=Join-Path $testRoot 'unowned startup'; $null=New-Item -ItemType Directory -Path $customStartup
        $customLink=Join-Path $customStartup 'AgentBrowser.lnk'; Write-Utf8Atomic $customLink 'user shortcut fixture'
        $customHash=Get-FileSha256 $customLink; $blocked=Join-Path $testRoot 'startup blocked'
        Assert-Throws { & (Join-Path $package1 'setup.ps1') -InstallDir $blocked -StartupDir $customStartup -NoStart -Quiet } 'Unowned Startup shortcut accepted'
        Assert ((Get-FileSha256 $customLink) -eq $customHash) 'Unowned shortcut changed'
        $modified=Join-Path $testRoot 'modified product'; $activeInstalls.Add($modified)
        # These three runs are without -Quiet, as a person runs them: the summary lines (information stream)
        # must print and the result must still follow. Every other case is quiet and never reaches those lines.
        $said=Spoken { & (Join-Path $package1 'setup.ps1') -InstallDir $modified -NoStartup -NoStart }
        Assert ($said.Result.Installed -and @($said.Lines | Where-Object { $_ -like 'Installed AgentBrowser 0.1.0 in *' }).Count -eq 1 -and -not ($said.Lines -contains 'Files you modified were kept under new names:')) ('The install summary is wrong: ' + ($said.Lines -join ' / '))
        $readme=Join-Path $modified 'README-install.md'
        Write-Utf8Atomic $readme 'user customization'
        $said=Spoken { & (Join-Path $package2 'setup.ps1') -InstallDir $modified -NoStartup -NoStart }
        $first=$said.Result
        Assert (($said.Lines -contains 'Files you modified were kept under new names:') -and @($said.Lines | Where-Object { $_ -like ('  ' + $readme + ' -> *') }).Count -eq 1) ('The update did not say which file it kept: ' + ($said.Lines -join ' / '))
        Assert ((Read-InstallState $modified).Version -eq '0.2.0' -and (Read-Utf8Text $readme) -eq 'Synthetic installation fixture, not a release package.') 'Update did not install the package file'
        $keptOne=@($first.Kept)
        Assert ($keptOne.Count -eq 1 -and $keptOne[0].Path -eq $readme -and (Test-KeptName $keptOne[0].KeptPath) -and (Read-Utf8Text $keptOne[0].KeptPath) -eq 'user customization') 'The modified file was not kept beside the original'
        # A second update right after the first: a new kept copy, the first one untouched.
        Write-Utf8Atomic $readme 'second customization'
        $second=& (Join-Path $package2 'setup.ps1') -InstallDir $modified -NoStartup -NoStart -Quiet
        $keptTwo=@($second.Kept)
        Assert ($keptTwo.Count -eq 1 -and $keptTwo[0].KeptPath -ne $keptOne[0].KeptPath -and (Read-Utf8Text $keptTwo[0].KeptPath) -eq 'second customization' -and (Read-Utf8Text $keptOne[0].KeptPath) -eq 'user customization') 'A second update overwrote or lost a kept copy'
        Write-Utf8Atomic (Join-Path $modified 'LICENSE') 'user license note'
        $said=Spoken { & (Join-Path $package2 'uninstall.ps1') -InstallDir $modified }
        $removed=$said.Result
        Assert (($said.Lines -contains 'Files you modified were kept under new names:') -and ($said.Lines -contains ('The installation folder was left in place because it holds kept files: ' + (Get-FullPath $modified)))) ('The removal did not say what it kept: ' + ($said.Lines -join ' / '))
        Assert ($removed.Removed -and $removed.InstallDirKept -and @($removed.Kept).Count -eq 1 -and (Read-Utf8Text $removed.Kept[0].KeptPath) -eq 'user license note') 'Uninstall did not keep the modified file'
        Assert ((Read-Utf8Text $keptOne[0].KeptPath) -eq 'user customization' -and (Read-Utf8Text $keptTwo[0].KeptPath) -eq 'second customization') 'Uninstall removed an earlier kept copy'
        $left=(@(Get-ChildItem -LiteralPath $modified -Force | ForEach-Object { $_.Name }) | Sort-Object) -join '|'
        $expected=(@('data', [IO.Path]::GetFileName($keptOne[0].KeptPath), [IO.Path]::GetFileName($keptTwo[0].KeptPath), [IO.Path]::GetFileName($removed.Kept[0].KeptPath)) | Sort-Object) -join '|'
        Assert ($left -eq $expected) ('Uninstall left more than data and the kept copies: ' + $left)
    }
    Case 'a failed update renames the kept file back' {
        $rollbackKeep=Join-Path $testRoot 'keep rollback'; $activeInstalls.Add($rollbackKeep)
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $rollbackKeep -NoStartup -NoStart -Quiet
        $readme=Join-Path $rollbackKeep 'README-install.md'; Write-Utf8Atomic $readme 'user edit'; $userHash=Get-FileSha256 $readme
        # A Startup "folder" that is a file fails the update after the files were written.
        $notAFolder=Join-Path $testRoot 'startup-is-a-file'; Write-Utf8Atomic $notAFolder 'not a folder'
        Assert-Throws { & (Join-Path $package2 'setup.ps1') -InstallDir $rollbackKeep -StartupDir $notAFolder -NoStart -Quiet } 'The fixture did not fail the update'
        Assert ((Get-FileSha256 $readme) -eq $userHash) 'Rollback did not restore the user file under its own name'
        Assert (@(Get-ChildItem -LiteralPath $rollbackKeep -Filter 'README-install.user-modified-*').Count -eq 0) 'Rollback left a kept copy'
        Assert ((Read-InstallState $rollbackKeep).Version -eq '0.1.0') 'Rollback changed the installation'
        $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $rollbackKeep -RemoveData -Quiet
    }
    Case 'a modified Startup shortcut is left by update and moved out of the Startup folder by uninstall' {
        $linkInstall=Join-Path $testRoot 'startup keep install'; $linkStartup=Join-Path $testRoot 'startup keep'; $activeInstalls.Add($linkInstall)
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $linkInstall -StartupDir $linkStartup -NoStart -Quiet
        $link=Join-Path $linkStartup 'AgentBrowser.lnk'; [IO.File]::WriteAllBytes($link, [byte[]]([IO.File]::ReadAllBytes($link) + [byte[]](1,2,3))); $userHash=Get-FileSha256 $link
        $recorded=(Read-InstallState $linkInstall).Startup.Sha256
        foreach ($run in 1..2) {
            $result=& (Join-Path $package2 'setup.ps1') -InstallDir $linkInstall -StartupDir $linkStartup -NoStart -Quiet
            Assert ((Get-FileSha256 $link) -eq $userHash) 'Update rewrote a modified Startup shortcut'
            Assert ((Read-InstallState $linkInstall).Startup.Sha256 -eq $recorded) 'The Startup record changed, so the next run would not recognise the modified shortcut'
            Assert (@($result.Skipped | Where-Object { $_.Item -eq $link }).Count -eq 1) 'The modified shortcut was not reported as skipped'
        }
        $removed=& (Join-Path $package2 'uninstall.ps1') -InstallDir $linkInstall -Quiet
        Assert (@(Get-ChildItem -LiteralPath $linkStartup -Force).Count -eq 0) 'A modified shortcut was left in the Startup folder'
        $keptLink=@($removed.Kept | Where-Object { $_.Path -eq $link })
        Assert ($keptLink.Count -eq 1 -and [IO.Path]::GetDirectoryName($keptLink[0].KeptPath) -eq (Get-FullPath $linkInstall) -and (Get-FileSha256 $keptLink[0].KeptPath) -eq $userHash) 'The modified shortcut was not kept in the installation folder'
    }
    Case 'a folder where an owned file belongs still stops update and uninstall' {
        $folderInstall=Join-Path $testRoot 'folder blocks'; $activeInstalls.Add($folderInstall)
        $null=& (Join-Path $package1 'setup.ps1') -InstallDir $folderInstall -NoStartup -NoStart -Quiet
        $readme=Join-Path $folderInstall 'README-install.md'; Remove-Item -LiteralPath $readme; $null=New-Item -ItemType Directory -Path $readme
        Assert-Throws { & (Join-Path $package2 'setup.ps1') -InstallDir $folderInstall -NoStartup -NoStart -Quiet } 'Update accepted a folder in place of an owned file'
        Assert-Throws { & (Join-Path $package2 'uninstall.ps1') -InstallDir $folderInstall -Quiet } 'Uninstall accepted a folder in place of an owned file'
        Assert ((Read-InstallState $folderInstall).Version -eq '0.1.0') 'A refused operation changed the installation'
        Remove-Item -LiteralPath $readme
        $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $folderInstall -RemoveData -Quiet
    }
    Case 'uninstall preserves user comments in installer-created settings files' {
        $lost = New-Object 'System.Collections.Generic.List[string]'
        foreach ($kind in @('root-line','root-block','browser','mcp','trailing','other','empty','preexisting')) {
            $caseInstall=Join-Path $testRoot ('comment-install-' + $kind)
            $caseSettings=Join-Path $testRoot ('comment-settings-' + $kind + '.jsonc')
            $activeInstalls.Add($caseInstall)
            if($kind -eq 'preexisting'){Write-Utf8Atomic $caseSettings '{}'}
            $null=& (Join-Path $package1 'setup.ps1') -InstallDir $caseInstall -NoStartup -NoStart -OpenCodeConfig $caseSettings -Quiet
            $text=Read-Utf8Text $caseSettings
            $note='Synthetic user note to preserve'
            switch($kind) {
                'root-line' {$text=$text.Insert(1,"`r`n// " + $note + "`r`n")}
                'root-block' {$text=$text.Insert(1,'/* ' + $note + ' */')}
                'browser' {$text=$text.Insert($text.IndexOf('{',$text.IndexOf('"browser"'))+1,"`r`n// " + $note + "`r`n")}
                'mcp' {$text=$text.Insert($text.IndexOf('{',$text.IndexOf('"mcp"'))+1,"`r`n// " + $note + "`r`n")}
                'trailing' {$text += "`r`n// " + $note + "`r`n"}
                'other' {$text=$text.Insert(1,'"model":"synthetic/kept",')}
            }
            Write-Utf8Atomic $caseSettings $text
            $result=& (Join-Path $package1 'uninstall.ps1') -InstallDir $caseInstall -RemoveData -Quiet
            Assert $result.Removed ('Uninstall failed for ' + $kind)
            $exists=Test-Path -LiteralPath $caseSettings
            if($kind -eq 'empty'){Assert (-not $exists) 'An untouched generated empty config was retained'}
            elseif(-not $exists){$lost.Add($kind)}
            else {
                $remaining=Read-Utf8Text $caseSettings
                $config=ConvertFrom-Json (Get-JsonMinified $remaining)
                Assert ($null -eq $config.mcp.browser) ('Owned browser entry remained for ' + $kind)
                if($kind -eq 'other'){Assert ($config.model -eq 'synthetic/kept') 'Another setting was lost'}
                elseif($kind -ne 'preexisting'){Assert ($remaining.Contains($note)) ('Comment content was lost for ' + $kind)}
            }
            $again=& (Join-Path $package1 'uninstall.ps1') -InstallDir $caseInstall -Quiet
            Assert $again.AlreadyRemoved ('Repeated uninstall changed the result for ' + $kind)
        }
        Assert ($lost.Count -eq 0) ('User-authored config content was deleted: ' + ($lost -join ', '))
    }
    Case 'junction path cannot redirect installation outside its root' {
        $outside=Join-Path $testRoot 'outside'; $null=New-Item -ItemType Directory -Path $outside
        $link=Join-Path $testRoot 'linked install'
        $null=New-Item -ItemType Junction -Path $link -Target $outside
        try { Assert-Throws { & (Join-Path $package1 'setup.ps1') -InstallDir $link -StartupDir $startup -NoStart -Quiet } 'Junction install was accepted'; Assert (@(Get-ChildItem -LiteralPath $outside -Force).Count -eq 0) 'Junction target was modified' }
        finally { [IO.Directory]::Delete($link) }
    }
    if ($WslDistribution) {
        Case 'WSL fragment uses the selected distribution actual interop path' {
            $wslInstall=Join-Path $testRoot 'WSL 설치'; $wslSettings=Join-Path $testRoot 'wsl-settings.jsonc'; $activeInstalls.Add($wslInstall)
            Write-Utf8Atomic $wslSettings '{"model":"corp/wsl"}'
            $null=& (Join-Path $package1 'setup.ps1') -InstallDir $wslInstall -NoStartup -NoStart -Quiet -OpenCodeKind wsl -Distribution $WslDistribution -OpenCodeConfig $wslSettings
            $wslState=Read-InstallState $wslInstall
            $entry=(ConvertFrom-Json (Get-JsonMinified (Read-Utf8Text $wslSettings))).mcp.browser
            Assert ($entry.command[0].StartsWith('/') -and $entry.command[0].EndsWith('/browser-bridge.exe')) 'WSL executable is not an actual interop path'
            Assert ($entry.environment.AGENT_BROWSER_HOME -eq $wslState.DataDir) 'WSL Bridge home was incorrectly translated'
            Assert ($entry.environment.WSLENV -eq 'AGENT_BROWSER_HOME/w:AGENT_BROWSER_PORT/w') 'WSL variables will not reach Windows'
            $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $wslInstall -RemoveData -Quiet
            Assert ((ConvertFrom-Json (Get-JsonMinified (Read-Utf8Text $wslSettings))).model -eq 'corp/wsl') 'WSL model config changed'
        }
    }
    if (-not $SkipProcessTests) {
        $liveInstall=Join-Path $testRoot '실행 설치'; $liveStartup=Join-Path $testRoot 'startup live'; $activeInstalls.Add($liveInstall); $port=Free-Port
        Case 'Unicode Startup shortcut launches the installed Bridge' {
            $unicodeStartup=Join-Path $testRoot ('startup launch ' + [char]::ConvertFromUtf32(0x1F9EA))
            $null=& (Join-Path $package1 'setup.ps1') -InstallDir $liveInstall -StartupDir $unicodeStartup -Port $port -NoStart -Quiet
            $liveState=Read-InstallState $liveInstall
            Start-Process -FilePath (Join-Path $unicodeStartup 'AgentBrowser.lnk') -WindowStyle Hidden
            $verified=$null
            for ($attempt=0; $attempt -lt 150; $attempt++) {
                $verified=Get-VerifiedBridgeProcess $liveState
                if ($verified) { break }
                Start-Sleep -Milliseconds 200
            }
            Assert ($null -ne $verified) 'Unicode Startup shortcut did not launch its owned Bridge'
            $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $liveInstall -RemoveData -Quiet
            Assert (-not (Get-Process -Id ([int]$verified.Marker.Pid) -ErrorAction SilentlyContinue)) 'Shortcut-launched Bridge survived uninstall'
        }
        Case 'immediate detached start, repeated start, upgrade and exact-owned stop' {
            $first=& (Join-Path $package1 'setup.ps1') -InstallDir $liveInstall -StartupDir $liveStartup -Port $port -Quiet
            Assert $first.Running.running 'Setup did not start Bridge'
            $firstPid=$first.Running.pid
            $repeat=& (Join-Path $package1 'setup.ps1') -InstallDir $liveInstall -StartupDir $liveStartup -Quiet
            Assert ($repeat.Running.pid -eq $firstPid -and $repeat.Running.reused) 'Repeated setup created another process'
            $liveState=Read-InstallState $liveInstall
            $markerPath=Join-Path $liveState.DataDir '.installer-bridge-process.json'; $savedMarker=Read-Utf8Text $markerPath
            $unrelated=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 30') -PassThru -WindowStyle Hidden
            # This block is about the marker alone. Without serve.pid the running Bridge cannot be adopted,
            # so a marker naming another process must leave every process alone.
            $servePidPath=Join-Path $liveState.DataDir 'serve.pid'; $savedServePid=Read-Utf8Text $servePidPath; Remove-Item -LiteralPath $servePidPath -Force
            try {
                $fakeMarker=$savedMarker | ConvertFrom-Json; $fakeMarker.Pid=$unrelated.Id
                $fakeProcess=Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $unrelated.Id); $fakeMarker.CreatedAt=$fakeProcess.CreationDate.ToUniversalTime().ToString('o')
                Write-Utf8Atomic $markerPath (ConvertTo-Json $fakeMarker)
                Assert (-not (Stop-OwnedBridge $liveState)) 'A different process matched a stale PID marker'
                Assert (-not (Test-Path -LiteralPath $markerPath)) 'A stale PID marker was not cleaned up'
                $unrelated.Refresh(); Assert (-not $unrelated.HasExited) 'Ownership check killed an unrelated process'
                Assert ($null -ne (Get-Process -Id $firstPid -ErrorAction SilentlyContinue)) 'Stale marker cleanup stopped a process'
                $foreignMarker=$savedMarker | ConvertFrom-Json; $foreignMarker.InstallId=('0' * 32)
                Write-Utf8Atomic $markerPath (ConvertTo-Json $foreignMarker)
                Assert-Throws { Stop-OwnedBridge $liveState } 'A marker of another installation was accepted'
                Assert (Test-Path -LiteralPath $markerPath) 'A marker of another installation was removed'
            } finally { Write-Utf8Atomic $markerPath $savedMarker; Write-Utf8Atomic $servePidPath $savedServePid; if (-not $unrelated.HasExited) { $unrelated.Kill() }; $unrelated.Dispose() }
            $occupied=New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback,0); $occupied.Start()
            try {
                Assert-Throws { & (Join-Path $package2 'setup.ps1') -InstallDir $liveInstall -StartupDir $liveStartup -Port $occupied.LocalEndpoint.Port -Quiet } 'Conflicting upgrade was accepted'
                $restored=Read-InstallState $liveInstall
                Assert ($restored.Version -eq '0.1.0' -and [int]$restored.Port -eq $port) 'Upgrade rollback changed version/port'
                Assert ($null -ne (Get-VerifiedBridgeProcess $restored)) 'Upgrade rollback did not restore the owned Bridge'
            } finally { $occupied.Stop() }
            $upgraded=& (Join-Path $package2 'setup.ps1') -InstallDir $liveInstall -StartupDir $liveStartup -Quiet
            Assert ($upgraded.Running.pid -ne $firstPid) 'Upgrade did not replace its owned process'
            Assert (-not (Get-Process -Id $firstPid -ErrorAction SilentlyContinue)) 'Old owned process survived upgrade'
            $newPid=$upgraded.Running.pid
            $noStart=& (Join-Path $package1 'setup.ps1') -InstallDir $liveInstall -StartupDir $liveStartup -Port $port -NoStart -Quiet
            Assert ($null -eq $noStart.Running) 'NoStart update started a new Bridge'
            Assert (-not (Get-Process -Id $newPid -ErrorAction SilentlyContinue)) 'NoStart update retained the old Bridge process'
            $null=& (Join-Path $package2 'uninstall.ps1') -InstallDir $liveInstall -RemoveData -Quiet
            Assert (-not (Get-Process -Id $newPid -ErrorAction SilentlyContinue)) 'Owned process survived uninstall'
        }
        Case 'stale marker with a reused PID does not block start, update or uninstall' {
            $staleInstall=Join-Path $testRoot 'stale marker install'; $activeInstalls.Add($staleInstall); $stalePort=Free-Port
            $null=& (Join-Path $package1 'setup.ps1') -InstallDir $staleInstall -NoStartup -Port $stalePort -NoStart -Quiet
            $unrelated=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 180') -PassThru -WindowStyle Hidden
            $writeStale={
                $staleState=Read-InstallState $staleInstall
                Write-Utf8Atomic (Join-Path $staleState.DataDir '.installer-bridge-process.json') (ConvertTo-Json ([ordered]@{ Product=$staleState.Product; InstallId=$staleState.InstallId; Pid=[int]$stalePid; Executable=$staleState.CurrentExe; Port=[int]$staleState.Port; CreatedAt=[DateTime]::UtcNow.ToString('o') }))
            }
            try {
                $stalePackages=@($package2,$package1); $staleIndex=0
                # PID 4 is the System process: Win32_Process reports no ExecutablePath for it.
                foreach ($stalePid in @([int]$unrelated.Id, 4)) {
                    & $writeStale
                    $started=& (Join-Path $staleInstall 'start-bridge.ps1')
                    Assert ($started.running -and [int]$started.pid -ne $stalePid) 'Start was blocked by a stale PID marker'
                    Assert (Stop-OwnedBridge (Read-InstallState $staleInstall)) 'Bridge started over a stale marker could not be stopped'
                    & $writeStale
                    $updated=& (Join-Path $stalePackages[$staleIndex] 'setup.ps1') -InstallDir $staleInstall -NoStartup -Quiet
                    $staleIndex++
                    Assert ($updated.Running.running -and [int]$updated.Running.pid -ne $stalePid) 'Update was blocked by a stale PID marker'
                    Assert (Stop-OwnedBridge (Read-InstallState $staleInstall)) 'Updated Bridge could not be stopped'
                    $unrelated.Refresh(); Assert (-not $unrelated.HasExited) 'A stale PID marker terminated an unrelated process'
                }
                $stalePid=[int]$unrelated.Id
                & $writeStale
                $removed=& (Join-Path $package1 'uninstall.ps1') -InstallDir $staleInstall -RemoveData -Quiet
                Assert $removed.Removed 'Uninstall was blocked by a stale PID marker'
                $unrelated.Refresh(); Assert (-not $unrelated.HasExited) 'Uninstall terminated an unrelated process'
            } finally { if (-not $unrelated.HasExited) { $unrelated.Kill() }; $unrelated.Dispose() }
        }
        Case 'this installation''s executable serving another data folder is never adopted' {
            $tokenInstall=Join-Path $testRoot 'token check install'; $activeInstalls.Add($tokenInstall); $tokenPort=Free-Port
            $null=& (Join-Path $package1 'setup.ps1') -InstallDir $tokenInstall -NoStartup -NoStart -Port $tokenPort -Quiet
            $tokenState=Read-InstallState $tokenInstall
            $otherHome=Join-Path $testRoot ('other home ' + [guid]::NewGuid().ToString('N')); $null=New-Item -ItemType Directory -Path $otherHome
            $info=New-Object Diagnostics.ProcessStartInfo($tokenState.CurrentExe, ('serve --port ' + $tokenPort)); $info.UseShellExecute=$false; $info.CreateNoWindow=$true; $info.EnvironmentVariables['AGENT_BROWSER_HOME']=$otherHome
            $foreign=[Diagnostics.Process]::Start($info)
            try {
                for($i=0;$i -lt 50 -and -not (Test-Path -LiteralPath (Join-Path $otherHome 'serve.pid'));$i++){Start-Sleep -Milliseconds 100}; Start-Sleep -Milliseconds 300
                Assert (-not $foreign.HasExited) 'The fixture serve did not start'
                Write-Utf8Atomic (Join-Path $tokenState.DataDir 'serve.pid') ([string]$foreign.Id)
                Assert ($null -eq (Get-AdoptedBridgeProcess $tokenState)) 'A serve of another data folder was adopted'
                Assert (-not (Stop-OwnedBridge $tokenState) -and -not $foreign.HasExited) 'A serve of another data folder was stopped'
                Assert (-not (Test-Path -LiteralPath (Join-Path $tokenState.DataDir '.installer-bridge-process.json'))) 'A marker was written for a serve of another data folder'
            } finally {
                try {
                    if (-not $foreign.HasExited) { $foreign.Kill(); $null=$foreign.WaitForExit(5000) }
                } finally { $foreign.Dispose() }
                Remove-Item -LiteralPath (Join-Path $tokenState.DataDir 'serve.pid') -Force -ErrorAction SilentlyContinue
                # Uninstall while the fixture still has its installation state.
                # Deleting the temporary directory alone leaves a registry entry.
                $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $tokenInstall -RemoveData -Quiet
            }
            $registration=Join-Path 'HKCU:\Software\AgentBrowser\Installations' $tokenState.InstallId
            Assert (-not (Test-Path -LiteralPath $registration)) 'The isolated token check left a stale installation registration'
        }
        Case 'a Bridge restarted without a marker is adopted for update and uninstall' {
            $loneInstall=Join-Path $testRoot 'unmarked bridge install'; $activeInstalls.Add($loneInstall); $lonePort=Free-Port
            $null=& (Join-Path $package1 'setup.ps1') -InstallDir $loneInstall -NoStartup -Port $lonePort -Quiet
            # What an MCP proxy does after the Bridge died: start a detached serve. No marker is written.
            $unmark={
                $loneState=Read-InstallState $loneInstall
                $markerPath=Join-Path $loneState.DataDir '.installer-bridge-process.json'
                $marker=Get-Content -Raw -LiteralPath $markerPath | ConvertFrom-Json
                Stop-Process -Id ([int]$marker.Pid) -Force; Remove-Item -LiteralPath $markerPath -Force
                for($i=0;$i -lt 50 -and (Get-Process -Id ([int]$marker.Pid) -ErrorAction SilentlyContinue);$i++){Start-Sleep -Milliseconds 100}
                $null=Invoke-BridgeCapture $loneState @('start','--port',[string]$loneState.Port)
                Assert (-not (Test-Path -LiteralPath $markerPath)) 'The fixture start wrote a marker'
                [int](Read-Utf8Text (Join-Path $loneState.DataDir 'serve.pid')).Trim()
            }
            $lonePid=& $unmark
            try {
                Assert (Stop-OwnedBridge (Read-InstallState $loneInstall)) 'An unmarked Bridge of this installation was not stopped'
                Assert (-not (Get-Process -Id $lonePid -ErrorAction SilentlyContinue)) 'The unmarked Bridge is still running after Stop'
                $null=& (Join-Path $loneInstall 'start-bridge.ps1'); $lonePid=& $unmark
                # The next package changes the executable path, as a real update does.
                $updated=& (Join-Path $package2 'setup.ps1') -InstallDir $loneInstall -NoStartup -Quiet
                Assert ($updated.Running.running -and [int]$updated.Running.pid -ne $lonePid) 'Update did not replace the previous version unmarked Bridge'
                Assert (-not (Get-Process -Id $lonePid -ErrorAction SilentlyContinue)) 'The previous version unmarked Bridge survived the update'
                $lonePid=& $unmark
                $removed=& (Join-Path $package2 'uninstall.ps1') -InstallDir $loneInstall -RemoveData -Quiet
                Assert $removed.Removed 'Uninstall was blocked by an unmarked Bridge'
                Assert (-not (Get-Process -Id $lonePid -ErrorAction SilentlyContinue)) 'Uninstall left the unmarked Bridge running'
            } finally {
                # A failed assertion must not leave the fixture's serve running. Only a process whose image is
                # inside this test installation is stopped, so a reused PID is never touched.
                $left=Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$lonePid)
                if ($left -and (Get-ProcessImage $left.ExecutablePath) -and (Get-ProcessImage $left.ExecutablePath).StartsWith((Get-FullPath $loneInstall) + '\', [StringComparison]::OrdinalIgnoreCase)) { Stop-Process -Id $lonePid -Force }
            }
        }
        Case 'start and diagnose report a modified file but refuse a modified Bridge' {
            $diagInstall=Join-Path $testRoot 'diagnose modified'; $activeInstalls.Add($diagInstall); $diagPort=Free-Port
            $null=& (Join-Path $package1 'setup.ps1') -InstallDir $diagInstall -NoStartup -NoStart -Port $diagPort -Quiet
            Write-Utf8Atomic (Join-Path $diagInstall 'README-install.md') 'user edit'
            $started=& (Join-Path $diagInstall 'start-bridge.ps1')
            Assert $started.running 'A modified README blocked start'
            $report=(& (Join-Path $Scripts 'diagnose.ps1') -InstallDir $diagInstall) -join "`n"
            Assert ($report -match 'DIAG_MODIFIED_FILES: 1 .*README-install\.md' -and $report -notmatch 'DIAG_INSTALLATION_UNVERIFIED' -and $report -match 'Collecting diagnostics') ('Diagnose did not list the modified file as a finding: ' + $report)
            Assert ($report -notmatch [regex]::Escape($diagInstall)) 'Diagnose printed an installation path'
            $null=Stop-OwnedBridge (Read-InstallState $diagInstall)
            $diagState=Read-InstallState $diagInstall; $exeBytes=[IO.File]::ReadAllBytes($diagState.CurrentExe)
            # The stopped Bridge's image, or a virus scanner, can hold the executable for a moment.
            for ($attempt=0; ; $attempt++) { try { $append=[IO.File]::Open($diagState.CurrentExe, 'Append'); break } catch { if ($attempt -ge 100) { throw }; Start-Sleep -Milliseconds 200 } }
            try { $append.WriteByte(0) } finally { $append.Dispose() }
            try {
                Assert-Throws { & (Join-Path $diagInstall 'start-bridge.ps1') } 'Start launched a modified Bridge executable'
                $refused=(& (Join-Path $Scripts 'diagnose.ps1') -InstallDir $diagInstall) -join "`n"
                Assert ($LASTEXITCODE -eq 1) ('Diagnose refused a modified Bridge with exit code ' + $LASTEXITCODE)
                Assert ($refused -match 'DIAG_INSTALLATION_UNVERIFIED' -and $refused -notmatch 'Collecting diagnostics') 'Diagnose ran a modified Bridge executable'
            } finally {
                # A virus scanner may still be reading the changed executable.
                for ($attempt=0; ; $attempt++) { try { [IO.File]::WriteAllBytes($diagState.CurrentExe, $exeBytes); break } catch { if ($attempt -ge 100) { throw }; Start-Sleep -Milliseconds 200 } }
            }
            $null=& (Join-Path $package1 'uninstall.ps1') -InstallDir $diagInstall -RemoveData -Quiet
        }
        Case 'an installation or update on a port that Windows refuses is undone and succeeds on another port' {
            $refusedPort=Refused-Port
            if (-not $refusedPort) { Write-Output 'SKIP this machine refuses no unused port'; return }
            Write-Output ('refused port: ' + $refusedPort)
            foreach ($previous in @('', '0.1.0')) {
                $dir=Join-Path $testRoot ('refused port' + $previous); $activeInstalls.Add($dir)
                if ($previous) { $null=& (Join-Path $package1 'setup.ps1') -InstallDir $dir -Port $refusedPort -NoStart -NoStartup -Quiet }
                $message=''; try { $null=& (Join-Path $package2 'setup.ps1') -InstallDir $dir -Port $refusedPort -NoStartup -Quiet } catch { $message=[string]$_ }
                Assert ($message.Contains('refused to open port 127.0.0.1:' + $refusedPort)) ('The refused port is not named: ' + $message)
                $state=Read-InstallState $dir; $recorded=''; if ($state) { $recorded=$state.Version }
                Assert ($recorded -eq $previous) ('The failed setup was recorded: ' + $recorded)
                $left=@(Get-ChildItem -LiteralPath $dir -Recurse -Force -File | Where-Object { $_.FullName -match '\\(app\\0\.2\.0-|\.transaction-)' -or (-not $previous -and $_.FullName -notmatch '\\data\\') } | ForEach-Object FullName)
                Assert ($left.Count -eq 0) ('The failed setup left files behind: ' + ($left -join ', '))
                $done=& (Join-Path $package2 'setup.ps1') -InstallDir $dir -Port (Free-Port) -NoStartup -Quiet
                Assert ($done.Running.running -and (Read-InstallState $dir).Version -eq '0.2.0') 'Setup did not succeed on another port'
                $null=& (Join-Path $package2 'uninstall.ps1') -InstallDir $dir -RemoveData -Quiet
                Assert (-not (Test-Path -LiteralPath $dir)) 'Uninstall left files behind'
            }
        }
        Case 'occupied port rolls back assets, Startup and user config' {
            $listener=New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback,0); $listener.Start(); $blockedPort=$listener.LocalEndpoint.Port
            $rollbackInstall=Join-Path $testRoot 'rollback install'; $rollbackStartup=Join-Path $testRoot 'rollback startup'; $rollbackConfig=Join-Path $testRoot 'rollback.jsonc'
            Write-Utf8Atomic $rollbackConfig '{"model":"corp/preserved"}'; $before=Get-FileSha256 $rollbackConfig
            try {
                Assert-Throws { & (Join-Path $package1 'setup.ps1') -InstallDir $rollbackInstall -StartupDir $rollbackStartup -OpenCodeConfig $rollbackConfig -Port $blockedPort -Quiet } 'Port conflict was treated as success'
                Assert ((Get-FileSha256 $rollbackConfig) -eq $before) 'Rollback did not restore original config'
                Assert (-not (Test-Path -LiteralPath (Join-Path $rollbackStartup 'AgentBrowser.lnk'))) 'Rollback left Startup entry'
                Assert (-not (Test-Path -LiteralPath (Join-Path $rollbackInstall '.agent-browser-install.json'))) 'Rollback left committed install state'
            } finally { $listener.Stop() }
        }
    }
    $success=$true
    # Some cases run scripts that are expected to fail (diagnose exits 1 on a modified Bridge). A
    # passing run must not end with their exit code: the CI step would report it as its own.
    $global:LASTEXITCODE=0
    Write-Output ('PASS installer integration cases=' + $passed + '; processTests=' + (-not $SkipProcessTests))
} finally {
    foreach ($path in $activeInstalls) {
        try { $state=Read-InstallState $path; if ($state) { $null=Stop-OwnedBridge $state } } catch { Write-Warning ('Owned cleanup needs inspection: ' + $path) }
    }
    if ($success -and -not $KeepArtifacts) { Remove-Item -LiteralPath $testRoot -Recurse -Force }
    else { Write-Output ('Installer test artifacts: ' + $testRoot) }
}
