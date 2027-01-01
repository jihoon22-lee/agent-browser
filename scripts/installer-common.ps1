# Shared installer helpers. PowerShell 5.1 / .NET Framework only; no downloads.
$script:AgentBrowserProduct = 'agent-browser.user-install.v1'
$script:AgentBrowserStateName = '.agent-browser-install.json'
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Get-TextHash([string]$Text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($script:Utf8NoBom.GetBytes($Text)))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}
function Get-FileSha256([string]$Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Get-FullPath([string]$Path) { return [IO.Path]::GetFullPath($Path).TrimEnd([char]'\', [char]'/') }
# A process image as a plain path, or $null when it cannot be read as one. Windows reports some images
# with the \\?\ prefix (a console host, for one), which never equals the plain path of the same file.
function Get-ProcessImage([string]$Path) {
    if (-not $Path) { return $null }
    if ($Path.StartsWith('\\?\UNC\', [StringComparison]::OrdinalIgnoreCase)) { $Path = '\\' + $Path.Substring(8) }
    elseif ($Path.StartsWith('\\?\', [StringComparison]::Ordinal)) { $Path = $Path.Substring(4) }
    try { return Get-FullPath $Path } catch { return $null }
}
function Assert-PlainPath([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    $chain = New-Object 'System.Collections.Generic.List[string]'
    $current = $full
    while ($current) {
        $chain.Add($current)
        $parent = [IO.Path]::GetDirectoryName($current)
        if (-not $parent -or $parent -eq $current) { break }
        $current = $parent
    }
    for ($i = $chain.Count - 1; $i -ge 0; $i--) {
        $segment = $chain[$i]
        if (Test-Path -LiteralPath $segment) {
            $item = Get-Item -LiteralPath $segment -Force
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Reparse points are not supported for installation: $segment" }
        }
    }
}
function Assert-InstallRoot([string]$Path) {
    if(-not [IO.Path]::IsPathRooted($Path)){throw 'Choose an absolute dedicated installation directory.'}
    $full = Get-FullPath $Path
    if (-not [IO.Path]::IsPathRooted($full) -or $full -eq [IO.Path]::GetPathRoot($full).TrimEnd('\')) { throw 'Choose a dedicated absolute installation directory, not a drive root.' }
    foreach ($protected in @([Environment]::GetFolderPath('UserProfile'), [Environment]::GetFolderPath('LocalApplicationData'), [Environment]::GetFolderPath('ApplicationData'), $env:SystemRoot)) {
        if ($protected -and $full -eq (Get-FullPath $protected)) { throw "Choose a dedicated installation subdirectory: $full" }
    }
    if($full.StartsWith('\\') -or ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($full))).DriveType -notin @('Fixed','Removable','Ram')){throw 'Bridge installation requires a Windows local disk.'}
    Assert-PlainPath $full
    return $full
}
function Join-SafePath([string]$Root, [string]$Relative) {
    if (-not $Relative -or [IO.Path]::IsPathRooted($Relative) -or $Relative -match '[:*?\r\n]' -or @($Relative -split '[/\\]' | Where-Object { $_ -eq '..' }).Count) { throw "Invalid package-relative path: $Relative" }
    $rootPath = Get-FullPath $Root
    $path = [IO.Path]::GetFullPath((Join-Path $rootPath $Relative))
    if (-not $path.StartsWith($rootPath + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Path escaped the installation directory.' }
    Assert-PlainPath $path
    return $path
}
function Read-Utf8Text([string]$Path) { return [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) }
function Get-WslFileTarget([string]$Path) {
    if ($Path -match '(?i)^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)\\(.+)$') {
        return [pscustomobject]@{ Distribution=$Matches[1]; LinuxPath=('/' + $Matches[2].Replace('\','/')) }
    }
    return $null
}
function Write-BytesAtomic([string]$Path, [byte[]]$Bytes, [string]$ExpectedSha256='', [string]$WslUser='') {
    $parent = [IO.Path]::GetDirectoryName($Path)
    if (-not (Test-Path -LiteralPath $parent)) { $null = New-Item -ItemType Directory -Path $parent -Force }
    Assert-PlainPath $Path
    if (-not $ExpectedSha256) { $ExpectedSha256 = if (Test-Path -LiteralPath $Path) { Get-FileSha256 $Path } else { 'missing' } }
    if ($ExpectedSha256 -ne 'missing' -and $ExpectedSha256 -notmatch '^[a-fA-F0-9]{64}$') { throw 'Invalid settings concurrency hash.' }
    $temp = Join-Path $parent ('.agent-browser-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllBytes($temp, $Bytes)
        $target = Get-WslFileTarget $Path
        if ($target) {
            # ReplaceFile is unsupported by WSL's UNC file provider. Rename on
            # the Linux filesystem without deleting/truncating the destination;
            # preserve its owner, group and mode before publishing the temp file.
            $temporary = Get-WslFileTarget $temp
            $script = @'
set -eu
target=$1
temporary=$2
expected=$3
[ ! -L "$target" ] && [ ! -L "$temporary" ] || { echo 'Settings symlink changed; no settings were overwritten.' >&2; exit 41; }
if [ "$expected" = missing ]; then
    [ ! -e "$target" ] || { echo 'Settings appeared while preparing; no settings were overwritten.' >&2; exit 42; }
else
    [ -f "$target" ] || { echo 'Settings disappeared while preparing; no settings were overwritten.' >&2; exit 43; }
    actual=$(sha256sum -- "$target")
    actual=${actual%% *}
    [ "$actual" = "$expected" ] || { echo 'Settings changed while preparing; no settings were overwritten.' >&2; exit 44; }
    chown --reference="$target" -- "$temporary" 2>/dev/null || true
    chmod --reference="$target" -- "$temporary" 2>/dev/null || true
fi
mv -fT -- "$temporary" "$target"
'@
            $script = $script.Replace("`r`n", "`n")
            $wsl = Join-Path ([Environment]::GetFolderPath('System')) 'wsl.exe'
            $wslArgs = New-Object 'System.Collections.Generic.List[string]'
            $wslArgs.Add('--distribution'); $wslArgs.Add($target.Distribution)
            if ($WslUser) { $wslArgs.Add('--user'); $wslArgs.Add($WslUser) }
            foreach ($a in @('--exec','/bin/sh','-c',$script,'agent-browser-write',$target.LinuxPath,$temporary.LinuxPath,$ExpectedSha256.ToLowerInvariant())) { $wslArgs.Add($a) }
            $null = Invoke-NativeCapture $wsl $wslArgs.ToArray() ([IO.Path]::GetTempPath()) @{} 15000
        } else {
            $actual = if (Test-Path -LiteralPath $Path) { Get-FileSha256 $Path } else { 'missing' }
            if ($actual -ne $ExpectedSha256) { throw 'Settings changed while preparing; no settings were overwritten.' }
            if ($actual -eq 'missing') { [IO.File]::Move($temp, $Path) }
            # Keep the file's own permissions where Windows lets them be copied. A folder that refuses
            # permission changes still gets the new content, under the permissions it inherits.
            else { [IO.File]::Replace($temp, $Path, [NullString]::Value, $true) }
        }
    } finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force } }
}
function Write-Utf8Atomic([string]$Path, [string]$Text, [string]$ExpectedSha256='') {
    Write-BytesAtomic $Path ($script:Utf8NoBom.GetBytes($Text)) $ExpectedSha256
}
function Read-InstallState([string]$Root) {
    $path = Join-Path $Root $script:AgentBrowserStateName
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    Assert-PlainPath $path
    $state = (Read-Utf8Text $path) | ConvertFrom-Json
    if ($state.Product -ne $script:AgentBrowserProduct -or (Get-FullPath $state.InstallDir) -ne (Get-FullPath $Root) -or (Get-FullPath $state.DataDir) -ne (Get-FullPath (Join-Path $Root 'data')) -or $state.InstallId -notmatch '^[a-fA-F0-9]{32}$' -or $null -eq $state.OwnedFiles) { throw 'Installation ownership marker does not match this directory.' }
    return $state
}

# JSONC token positions let us edit one property without serializing the user's
# models, credentials, comments, formatting, or other MCP definitions.
$script:JsonScalarRegex = New-Object System.Text.RegularExpressions.Regex('\G(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)', [System.Text.RegularExpressions.RegexOptions]::Compiled)
function Get-JsonTokens([string]$Text) {
    $items = New-Object 'System.Collections.Generic.List[object]'
    $i = 0
    while ($i -lt $Text.Length) {
        $ch = $Text[$i]
        if ([char]::IsWhiteSpace($ch) -or [int]$ch -eq 65279) { $i++; continue }
        if ($ch -eq '/' -and $i + 1 -lt $Text.Length) {
            if ($Text[$i + 1] -eq '/') { $i += 2; while ($i -lt $Text.Length -and $Text[$i] -ne "`n") { $i++ }; continue }
            if ($Text[$i + 1] -eq '*') {
                $end = $Text.IndexOf('*/', $i + 2, [StringComparison]::Ordinal)
                if ($end -lt 0) { throw 'Unterminated JSONC comment.' }; $i = $end + 2; continue
            }
        }
        $start = $i
        if ($ch -eq '"') {
            $i++; $closed = $false
            while ($i -lt $Text.Length) {
                if ($Text[$i] -eq '\') { $i += 2; continue }
                if ($Text[$i] -eq '"') { $i++; $closed = $true; break }
                $i++
            }
            if (-not $closed) { throw 'Unterminated JSON string.' }
            $raw = $Text.Substring($start, $i - $start)
            $value = ConvertFrom-Json $raw
            $items.Add([pscustomobject]@{ Kind='string'; Start=$start; End=$i; Text=$raw; Value=$value })
            continue
        }
        if ('{}[]:,'.Contains([string]$ch)) { $i++; $items.Add([pscustomobject]@{ Kind=[string]$ch; Start=$start; End=$i; Text=[string]$ch }); continue }
        $match = $script:JsonScalarRegex.Match($Text, $i)
        if (-not $match.Success) { throw "Invalid JSON token at offset $i" }
        $i += $match.Length
        $items.Add([pscustomobject]@{ Kind='scalar'; Start=$start; End=$i; Text=$match.Value })
    }
    return ,$items.ToArray()
}
function Get-JsonMinified([string]$Text) {
    $tokens = Get-JsonTokens $Text
    $parts = New-Object 'System.Collections.Generic.List[string]'
    for ($i=0; $i -lt $tokens.Count; $i++) {
        if ($tokens[$i].Kind -eq ',' -and $i + 1 -lt $tokens.Count -and $tokens[$i + 1].Kind -in @('}', ']')) { continue }
        $parts.Add($tokens[$i].Text)
    }
    $json = $parts -join ''
    $null = ConvertFrom-Json $json
    return $json
}
function Get-JsonValueLast($Tokens, [int]$Index) {
    if ($Tokens[$Index].Kind -notin @('{','[')) { return $Index }
    $depth = 0
    for ($i=$Index; $i -lt $Tokens.Count; $i++) {
        if ($Tokens[$i].Kind -in @('{','[')) { $depth++ }
        if ($Tokens[$i].Kind -in @('}',']')) { $depth--; if ($depth -eq 0) { return $i } }
    }
    throw 'Unclosed JSON value.'
}
function Get-JsonObjectProperties($Tokens, [int]$Index) {
    if ($Tokens[$Index].Kind -ne '{') { throw 'Expected a JSON object.' }
    $properties = New-Object 'System.Collections.Generic.List[object]'
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $i = $Index + 1; $previousComma = -1
    while ($i -lt $Tokens.Count -and $Tokens[$i].Kind -ne '}') {
        if ($i + 2 -ge $Tokens.Count -or $Tokens[$i].Kind -ne 'string' -or $Tokens[$i + 1].Kind -ne ':') { throw 'Invalid JSON object property.' }
        $key = $Tokens[$i].Value
        if (-not $seen.Add($key)) { throw "Duplicate JSON property is ambiguous: $key" }
        $first = $i + 2; $last = Get-JsonValueLast $Tokens $first
        if ($last + 1 -ge $Tokens.Count) { throw 'Unclosed JSON object.' }
        $comma = -1
        if ($Tokens[$last + 1].Kind -eq ',') { $comma = $last + 1 }
        $properties.Add([pscustomobject]@{ Name=$key; Key=$i; First=$first; Last=$last; BeforeComma=$previousComma; AfterComma=$comma })
        $i = $last + 1
        if ($comma -ge 0) { $previousComma = $comma; $i++ }
        elseif ($Tokens[$i].Kind -ne '}') { throw 'Missing JSON object comma.' }
    }
    return ,$properties.ToArray()
}
function Insert-JsonProperty([string]$Text, $Tokens, [int]$ObjectIndex, [string]$Name, [string]$Value) {
    $properties = Get-JsonObjectProperties $Tokens $ObjectIndex
    $last = Get-JsonValueLast $Tokens $ObjectIndex
    $prefix = ''
    if ($properties.Count -gt 0 -and $Tokens[$last - 1].Kind -ne ',') { $prefix = ',' }
    $newline = "`n"; if ($Text.Contains("`r`n")) { $newline = "`r`n" }
    $addition = $prefix + $newline + '  ' + (ConvertTo-Json $Name -Compress) + ': ' + $Value + $newline
    return $Text.Substring(0, $Tokens[$last].Start) + $addition + $Text.Substring($Tokens[$last].Start)
}
function Remove-JsonProperty([string]$Text, $Tokens, $Property) {
    $start = $Tokens[$Property.Key].Start; $end = $Tokens[$Property.Last].End
    if ($Property.AfterComma -ge 0) { $end = $Tokens[$Property.AfterComma].End }
    elseif ($Property.BeforeComma -ge 0) { $start = $Tokens[$Property.BeforeComma].Start }
    $removed = $Text.Substring($start, $end - $start)
    $comments = New-Object 'System.Text.StringBuilder'
    $inner = Get-JsonTokens $removed
    $inner += [pscustomobject]@{ Start=$removed.Length; End=$removed.Length }
    $previous = 0
    foreach ($token in $inner) {
        $gap = $removed.Substring($previous, $token.Start - $previous)
        if ($gap.Contains('//') -or $gap.Contains('/*')) { $null = $comments.Append($gap).Append("`n") }
        $previous = $token.End
    }
    $middle = if ($comments.Length -eq 0) { '' } else { "`n" + $comments.ToString() + "`n" }
    return $Text.Substring(0, $start) + $middle + $Text.Substring($end)
}
# The browser entry is not the one this installation wrote. Callers read the kind from
# Exception.Data['AgentBrowserMcpConflict'] ('modified' or 'removed'), not from the message.
function New-McpConflict([string]$Kind, [string]$Message) {
    $exception = New-Object InvalidOperationException $Message
    $exception.Data['AgentBrowserMcpConflict'] = $Kind
    return $exception
}
function Get-McpConflictKind($ErrorRecord) {
    for ($e = $ErrorRecord.Exception; $e; $e = $e.InnerException) { if ($e.Data -and $e.Data.Contains('AgentBrowserMcpConflict')) { return [string]$e.Data['AgentBrowserMcpConflict'] } }
    return $null
}
# OpenCode v2 servers take `disabled` and reject unknown keys such as v1's `enabled`. The browser server is
# offered natively, not through Code Mode, where OpenCode describes a server named `browser` as its own
# desktop-app browser (docs/opencode-v2-compatibility.md). Same shape as the GUI installer.
function ConvertTo-BrowserMcpV2($Entry) {
    $v2 = [ordered]@{ type=$Entry['type']; command=$Entry['command']; disabled=$false; codemode=$false }
    if ($Entry.Contains('environment')) { $v2.environment = $Entry['environment'] }
    return $v2
}
function Edit-BrowserMcp {
    param([string]$Text, $Entry, [string]$ExpectedEntryHash, [switch]$Remove, [switch]$RemoveEmptyMcp, [switch]$RegisterMissing, [switch]$V2)
    $null = Get-JsonMinified $Text
    $tokens = Get-JsonTokens $Text
    if (-not $tokens.Count -or $tokens[0].Kind -ne '{') { throw 'OpenCode settings must be a JSON object.' }
    $root = Get-JsonObjectProperties $tokens 0
    $mcp = @($root | Where-Object { $_.Name -ceq 'mcp' })
    $entries = @(); $legacyBrowser = @(); $servers = @(); $serverEntries = @(); $v2Browser = @(); $createdMcp = $false
    if ($mcp.Count) {
        if ($tokens[$mcp[0].First].Kind -ne '{') { throw 'OpenCode mcp must be an object.' }
        $entries = Get-JsonObjectProperties $tokens $mcp[0].First
        $legacyBrowser = @($entries | Where-Object { $_.Name -ceq 'browser' })
        $servers = @($entries | Where-Object { $_.Name -ceq 'servers' })
        if ($servers.Count) {
            if ($tokens[$servers[0].First].Kind -ne '{') { throw 'OpenCode mcp.servers must be an object.' }
            $serverEntries = Get-JsonObjectProperties $tokens $servers[0].First
            $v2Browser = @($serverEntries | Where-Object { $_.Name -ceq 'browser' })
        }
    }
    if ($legacyBrowser.Count -and $v2Browser.Count) {
        throw (New-McpConflict 'modified' 'Both legacy and v2 browser registrations exist. The settings were left unchanged.')
    }
    $useV2 = (-not $legacyBrowser.Count) -and ($v2Browser.Count -or $servers.Count -or $V2)
    if ($useV2) { $browser = $v2Browser } else { $browser = $legacyBrowser }
    if ($browser.Count) {
        $property = $browser[0]
        $oldValue = $Text.Substring($tokens[$property.First].Start, $tokens[$property.Last].End - $tokens[$property.First].Start)
        $oldHash = Get-TextHash (Get-JsonMinified $oldValue)
        if (-not $ExpectedEntryHash -or $oldHash -ne $ExpectedEntryHash) { throw (New-McpConflict 'modified' 'The mcp.browser entry is not owned by this installation or was modified. It was not overwritten.') }
    } elseif ($ExpectedEntryHash -and -not $Remove -and -not $RegisterMissing) { throw (New-McpConflict 'removed' 'The previously registered mcp.browser entry was removed. Refusing to recreate it without an explicit new registration.') }
    if ($Remove) {
        if (-not $browser.Count) { return [pscustomobject]@{ Text=$Text; Changed=$false; EntryHash=$null; CreatedMcp=$false; ReRegistered=$false } }
        if ($useV2) {
            if ($RemoveEmptyMcp -and $entries.Count -eq 1 -and $serverEntries.Count -eq 1) { $edited = Remove-JsonProperty $Text $tokens $mcp[0] }
            elseif ($RemoveEmptyMcp -and $serverEntries.Count -eq 1) { $edited = Remove-JsonProperty $Text $tokens $servers[0] }
            else { $edited = Remove-JsonProperty $Text $tokens $browser[0] }
        } else {
            if ($RemoveEmptyMcp -and $entries.Count -eq 1) { $edited = Remove-JsonProperty $Text $tokens $mcp[0] }
            else { $edited = Remove-JsonProperty $Text $tokens $browser[0] }
        }
        $null = Get-JsonMinified $edited
        return [pscustomobject]@{ Text=$edited; Changed=($edited -ne $Text); EntryHash=$null; CreatedMcp=$false; ReRegistered=$false }
    }
    if ($V2 -and $legacyBrowser.Count) {
        # The old value passed the ownership check. Re-tokenize the edited copy
        # before inserting under servers, then commit the combined edit once.
        $remaining = Remove-JsonProperty $Text $tokens $legacyBrowser[0]
        return Edit-BrowserMcp -Text $remaining -Entry $Entry -V2
    }
    if ($useV2) { $Entry = ConvertTo-BrowserMcpV2 $Entry }
    $value = ConvertTo-Json $Entry -Depth 30 -Compress
    if ($browser.Count) {
        if ((Get-TextHash (Get-JsonMinified $value)) -eq $oldHash) { $edited = $Text }
        else { $edited = $Text.Substring(0, $tokens[$property.First].Start) + $value + $Text.Substring($tokens[$property.Last].End) }
    } elseif ($useV2) {
        if ($servers.Count) { $edited = Insert-JsonProperty $Text $tokens $servers[0].First 'browser' $value }
        elseif ($mcp.Count) { $edited = Insert-JsonProperty $Text $tokens $mcp[0].First 'servers' ('{"browser":' + $value + '}') }
        else { $edited = Insert-JsonProperty $Text $tokens 0 'mcp' ('{"servers":{"browser":' + $value + '}}'); $createdMcp = $true }
    } elseif ($mcp.Count) { $edited = Insert-JsonProperty $Text $tokens $mcp[0].First 'browser' $value }
    else { $edited = Insert-JsonProperty $Text $tokens 0 'mcp' ('{"browser":' + $value + '}'); $createdMcp = $true }
    $null = Get-JsonMinified $edited
    return [pscustomobject]@{ Text=$edited; UseV2=$useV2; Changed=($edited -ne $Text); EntryHash=(Get-TextHash (Get-JsonMinified $value)); CreatedMcp=$createdMcp; ReRegistered=((-not $browser.Count) -and [bool]$ExpectedEntryHash -and [bool]$RegisterMissing) }
}

function Read-VerifiedPackage([string]$Root) {
    $Root = Get-FullPath $Root
    Assert-PlainPath $Root
    $manifestPath = Join-Path $Root 'package-manifest.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'package-manifest.json is missing. Extract the complete release zip before running setup.' }
    $manifest = (Read-Utf8Text $manifestPath) | ConvertFrom-Json
    if ($manifest.Product -ne 'agent-browser' -or $manifest.Platform -ne 'windows-x64' -or $manifest.Version -notmatch '^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$') { throw 'Invalid AgentBrowser Windows x64 package manifest.' }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $manifest.Files) {
        if (-not $seen.Add($entry.Path) -or $entry.Sha256 -notmatch '^[0-9a-fA-F]{64}$') { throw 'Invalid or duplicate package file entry.' }
        $relNorm = ([string]$entry.Path).Replace('\','/')
        if ($relNorm.StartsWith('data/', [StringComparison]::OrdinalIgnoreCase) -or $relNorm.StartsWith('.', [StringComparison]::Ordinal) -or $relNorm.Equals($script:AgentBrowserStateName, [StringComparison]::OrdinalIgnoreCase) -or $relNorm.StartsWith('app/', [StringComparison]::OrdinalIgnoreCase) -or (Test-KeptName $entry.Path)) { throw "Reserved install path in package: $($entry.Path)" }
        $path = Join-SafePath $Root $entry.Path
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Package file missing: $($entry.Path)" }
        if ((Get-FileSha256 $path) -ne $entry.Sha256.ToLowerInvariant()) { throw "Package checksum mismatch: $($entry.Path)" }
    }
    foreach ($required in @('browser-bridge.exe','extension/manifest.json','setup.ps1','uninstall.ps1','installer-common.ps1','start-bridge.ps1','start-bridge.cmd','show-pairing.ps1','README-install.md','CHANGELOG.md','LICENSE','SECURITY.md','docs/user-guide.md','docs/troubleshooting.md','THIRD_PARTY_NOTICES')) {
        if (-not $seen.Contains($required)) { throw "Package manifest must include $required" }
    }
    $bytes = [IO.File]::ReadAllBytes((Join-Path $Root 'browser-bridge.exe'))
    if ($bytes.Length -lt 128 -or $bytes[0] -ne 77 -or $bytes[1] -ne 90) { throw 'The package does not contain a Windows executable.' }
    $pe = [BitConverter]::ToInt32($bytes, 60)
    if ($pe -lt 0 -or $pe + 6 -ge $bytes.Length -or [BitConverter]::ToUInt32($bytes, $pe) -ne 17744 -or [BitConverter]::ToUInt16($bytes, $pe + 4) -ne 34404) { throw 'The Bridge executable is not Windows x64.' }
    $extension = (Read-Utf8Text (Join-Path $Root 'extension\manifest.json')) | ConvertFrom-Json
    if ($extension.manifest_version -ne 3 -or -not $extension.key) { throw 'A keyed Manifest V3 extension is required.' }
    if ($extension.version -cne $manifest.Version) { throw 'Extension version does not match the package version.' }
    return $manifest
}
# Reads and hashes every owned file. A file the user modified is reported, not refused: update and
# uninstall keep it under another name, start and diagnose only report it. An unsafe path or a
# folder where an owned file belongs still stops everything.
function Get-OwnedFileCheck([string]$Root, $State) {
    $modified = New-Object 'System.Collections.Generic.List[object]'
    $startupModified = $false
    if ($State) {
        foreach ($file in $State.OwnedFiles) {
            $path = Join-SafePath $Root $file.Path
            if (Test-Path -LiteralPath $path -PathType Container) { throw "A directory blocks an installed file: $path" }
            if ((Test-Path -LiteralPath $path -PathType Leaf) -and (Get-FileSha256 $path) -ne $file.Sha256) { $modified.Add($file) }
        }
        if ($State.Startup) {
            Assert-PlainPath $State.Startup.Path
            if (Test-Path -LiteralPath $State.Startup.Path -PathType Container) { throw ('A directory blocks the Startup shortcut: ' + $State.Startup.Path) }
            $startupModified = (Test-Path -LiteralPath $State.Startup.Path -PathType Leaf) -and (Get-FileSha256 $State.Startup.Path) -ne $State.Startup.Sha256
        }
    }
    return [pscustomobject]@{ Modified=$modified.ToArray(); StartupModified=[bool]$startupModified }
}
# A setup that was cut off leaves its own files without a record: the very bytes this run would write are not foreign.
function Test-ForeignFile([string]$Path, [string]$Sha256) {
    return ((Test-Path -LiteralPath $Path) -and -not ((Test-Path -LiteralPath $Path -PathType Leaf) -and (Get-FileSha256 $Path) -eq $Sha256))
}
# Kept copies are named <name>.user-modified-<UTC yyyyMMdd-HHmmss>[-N]<ext>. A package may not ship
# such a name, so a kept copy never collides with a package file. Same scheme as the GUI installer.
function Get-KeptPath([string]$Path, [string]$Directory, [datetime]$Utc, [int]$Number) {
    $name = [IO.Path]::GetFileName($Path); $ext = [IO.Path]::GetExtension($name); $stem = $name.Substring(0, $name.Length - $ext.Length)
    $suffix = ''; if ($Number -gt 0) { $suffix = '-' + $Number }
    return (Join-Path $Directory ($stem + '.user-modified-' + $Utc.ToString('yyyyMMdd-HHmmss', [Globalization.CultureInfo]::InvariantCulture) + $suffix + $ext))
}
function Test-KeptName([string]$Path) { return ([IO.Path]::GetFileName($Path.Replace('/', '\')) -match '\.user-modified-\d{8}-\d{6}(?:-\d+)?(?:\.|$)') }
function Write-KeptSummary($Kept, $Skipped, [string]$InstallDir='') {
    # The callers pass List[object]. Windows PowerShell 5.1 throws "Argument types do not match" for
    # @() around one, so the items are counted by walking them.
    $keptItems = New-Object Collections.ArrayList; foreach ($k in $Kept) { $null = $keptItems.Add($k) }
    $skippedItems = New-Object Collections.ArrayList; foreach ($s in $Skipped) { $null = $skippedItems.Add($s) }
    if ($keptItems.Count) {
        Write-Host 'Files you modified were kept under new names:'
        foreach ($k in $keptItems) { Write-Host ('  ' + $k.Path + ' -> ' + $k.KeptPath) }
        if ($InstallDir) { Write-Host ('The installation folder was left in place because it holds kept files: ' + $InstallDir) }
    }
    if ($skippedItems.Count) {
        Write-Host 'Skipped:'
        foreach ($s in $skippedItems) { Write-Host ('  ' + $s.Item + ': ' + $s.Reason) }
    }
}
function Assert-OwnedBridgeExe($State) {
    $expectedExe = Get-FullPath $State.CurrentExe
    $owned = @($State.OwnedFiles | Where-Object { (Get-FullPath (Join-SafePath $State.InstallDir $_.Path)) -eq $expectedExe })
    if ($owned.Count -ne 1 -or -not (Test-Path -LiteralPath $expectedExe -PathType Leaf) -or (Get-FileSha256 $expectedExe) -ne $owned[0].Sha256) { throw 'The current Bridge executable does not match the installed package.' }
}
function New-FileTransaction([string]$Root) {
    $stage = Join-Path $Root ('.transaction-' + [guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $stage
    return [pscustomobject]@{ Stage=$stage; Journal=(New-Object 'System.Collections.Generic.List[object]'); Seen=([Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)) }
}
function Save-TransactionFile($Transaction, [string]$Path) {
    Assert-PlainPath $Path
    if (-not $Transaction.Seen.Add($Path)) { return @($Transaction.Journal | Where-Object { $_.Path -eq $Path })[0] }
    $exists = Test-Path -LiteralPath $Path
    $backup = Join-Path $Transaction.Stage ([guid]::NewGuid().ToString('N') + '.backup')
    if ($exists) {
        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "A directory blocks this file path: $Path" }
        [IO.File]::Copy($Path, $backup, $false)
    }
    $entry=[pscustomobject]@{ Path=$Path; Existed=$exists; Backup=$backup; Written=$(if($exists){Get-FileSha256 $backup}else{'missing'}) }
    $Transaction.Journal.Add($entry)
    return $entry
}
function Set-TransactionText($Transaction, [string]$Path, [string]$Text, [string]$ExpectedSha256='') {
    $entry=Save-TransactionFile $Transaction $Path
    if(-not $ExpectedSha256){$ExpectedSha256=$entry.Written}
    Write-Utf8Atomic $Path $Text $ExpectedSha256
    $entry.Written=Get-TextHash $Text
}
function Copy-TransactionFile($Transaction, [string]$Source, [string]$Destination) {
    $entry=Save-TransactionFile $Transaction $Destination
    $bytes=[IO.File]::ReadAllBytes($Source)
    Write-BytesAtomic $Destination $bytes $entry.Written
    $sha=[Security.Cryptography.SHA256]::Create()
    try{$entry.Written=([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
}
function Remove-TransactionFile($Transaction, [string]$Path) {
    $entry=Save-TransactionFile $Transaction $Path
    $actual=if(Test-Path -LiteralPath $Path){Get-FileSha256 $Path}else{'missing'}
    if($actual -ne $entry.Written){throw 'File changed during removal; it was retained.'}
    if($actual -ne 'missing'){Remove-Item -LiteralPath $Path -Force}
    $entry.Written='missing'
}
# Renames a modified file to a kept copy in the same folder (or in -Directory) and returns its path.
# File.Move never replaces a file, so an earlier kept copy is never overwritten: a taken name moves
# on to -1, -2, ... The move is journaled; a rollback renames the file back.
function Move-TransactionKeep($Transaction, [string]$Path, [string]$ExpectedSha256, [string]$Directory='') {
    Assert-PlainPath $Path
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf) -or (Get-FileSha256 $Path) -ne $ExpectedSha256) { throw "A file changed before it could be kept: $Path" }
    if (-not $Directory) { $Directory = [IO.Path]::GetDirectoryName($Path) }
    $now = [DateTime]::UtcNow
    for ($n = 0; $n -lt 1000; $n++) {
        $target = Get-KeptPath $Path $Directory $now $n
        Assert-PlainPath $target
        if (Test-Path -LiteralPath $target) { continue }
        try { [IO.File]::Move($Path, $target) }
        catch { if (Test-Path -LiteralPath $target) { continue }; throw }
        # Whatever was moved is what a rollback moves back.
        $actual = Get-FileSha256 $target
        $Transaction.Journal.Add([pscustomobject]@{ Path=$Path; Existed=$true; Backup=$null; Written='missing'; Moved=$target; MovedSha256=$actual })
        if ($actual -ne $ExpectedSha256) { throw "A file changed before it could be kept: $Path" }
        return $target
    }
    throw "No free name was found to keep a modified file: $Path"
}
function Undo-FileTransaction($Transaction) {
    $conflicts=New-Object 'System.Collections.Generic.List[string]'
    # Windows keeps a file that a program still runs or reads; one that is just closing lets go in a moment.
    $until=[DateTime]::UtcNow.AddSeconds(10)
    for ($i=$Transaction.Journal.Count-1; $i -ge 0; $i--) {
        $entry = $Transaction.Journal[$i]
        try {
            Assert-PlainPath $entry.Path
            if ($entry.Moved) {
                Assert-PlainPath $entry.Moved
                if (Test-Path -LiteralPath $entry.Path) { throw 'A file appeared where a kept file belongs; both were retained.' }
                if (-not (Test-Path -LiteralPath $entry.Moved -PathType Leaf) -or (Get-FileSha256 $entry.Moved) -ne $entry.MovedSha256) { throw 'The kept copy changed; it was retained.' }
                [IO.File]::Move($entry.Moved, $entry.Path)
                $entry.Written = $entry.MovedSha256; $entry.Moved = $null
                continue
            }
            $actual=if(Test-Path -LiteralPath $entry.Path){Get-FileSha256 $entry.Path}else{'missing'}
            if($actual -ne $entry.Written){throw 'File changed after the installer write; user changes were retained.'}
            if ($entry.Existed) {
                Write-BytesAtomic $entry.Path ([IO.File]::ReadAllBytes($entry.Backup)) $entry.Written
                $entry.Written=Get-FileSha256 $entry.Backup
            } elseif ($actual -ne 'missing') {
                for (;;) {
                    try { Remove-Item -LiteralPath $entry.Path -Force; break }
                    catch { if ([DateTime]::UtcNow -ge $until) { throw }; Start-Sleep -Milliseconds 200 }
                }
                $entry.Written='missing'
            }
        } catch { $conflicts.Add($entry.Path + ': ' + $_.Exception.Message) }
    }
    if($conflicts.Count){
        Write-Utf8Atomic (Join-Path $Transaction.Stage 'recovery.json') (ConvertTo-Json @{ Files=$Transaction.Journal.ToArray(); Conflicts=$conflicts.ToArray() } -Depth 10)
        throw ('Rollback needs inspection: ' + ($conflicts -join '; '))
    }
}
# Narrows a product folder to this user, SYSTEM and Administrators where Windows allows it.
# An organization folder may refuse permission changes while files can still be created and
# replaced there: the folder then keeps the permissions it inherits and installation goes on.
# Only real file work decides whether a location is usable.
function Set-PrivateDirectoryAccess([string]$Path) {
    Assert-PlainPath $Path
    try { Set-PrivateDirectoryAcl $Path }
    catch [UnauthorizedAccessException] { }
    # A volume without permissions (FAT, exFAT) has nothing to narrow.
    catch [IO.IOException] { } catch [InvalidOperationException] { } catch [NotSupportedException] { }
}
function Set-PrivateDirectoryAcl([string]$Path) {
    $acl = [IO.Directory]::GetAccessControl($Path, [Security.AccessControl.AccessControlSections]::Access)
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($existingRule in @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]))) { $null = $acl.RemoveAccessRuleAll($existingRule) }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach ($identity in @($sid, (New-Object Security.Principal.SecurityIdentifier('S-1-5-18')), (New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')))) {
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    # Change only the DACL, preserving ownership and audit policy. Set-Acl on a
    # fresh descriptor may request SeSecurityPrivilege on repeated installation.
    [IO.Directory]::SetAccessControl($Path, $acl)
}
function New-InstallDirectory([string]$Path) {
    Assert-PlainPath $Path
    # Windows controls access to the user-selected installation location.
    # Preserve organization-managed owners and inherited directory permissions.
    $null=New-Item -ItemType Directory -Path $Path -Force
}
function Set-PrivateDataDirectory([string]$Path, [string]$InstallId) {
    Assert-PlainPath $Path
    $ownerPath = Join-Path $Path '.agent-browser-data-owner.json'
    if (Test-Path -LiteralPath $Path) {
        if (Test-Path -LiteralPath $ownerPath) {
            $owner = (Read-Utf8Text $ownerPath) | ConvertFrom-Json
            if ($owner.Product -ne $script:AgentBrowserProduct -or $owner.InstallId -ne $InstallId) { throw 'Bridge data belongs to a different installation.' }
        } elseif (@(Get-ChildItem -LiteralPath $Path -Force).Count -gt 0) { throw 'Existing unowned data directory will not be changed.' }
    } else { $null = New-Item -ItemType Directory -Path $Path -Force }
    # The directory is now verified as empty or owned; protect credentials even
    # when the caller pre-created an empty data directory.
    Set-PrivateDirectoryAccess $Path
    if (-not (Test-Path -LiteralPath $ownerPath)) { Write-Utf8Atomic $ownerPath (ConvertTo-Json @{ Product=$script:AgentBrowserProduct; InstallId=$InstallId }) }
}
function Get-BridgeProcessMarker([string]$DataHome) {
    $path = Join-Path $DataHome '.installer-bridge-process.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
    Assert-PlainPath $path
    return ((Read-Utf8Text $path) | ConvertFrom-Json)
}
function Get-VerifiedBridgeProcess($State) {
    $marker = Get-BridgeProcessMarker $State.DataDir
    if (-not $marker) { return $null }
    if ($marker.Product -ne $script:AgentBrowserProduct -or $marker.InstallId -ne $State.InstallId -or $marker.Pid -le 0) { throw 'Bridge process ownership marker is invalid.' }
    $expectedExe = Get-FullPath $marker.Executable
    $known = @($State.OwnedFiles | Where-Object { (Get-FullPath (Join-SafePath $State.InstallDir $_.Path)) -eq $expectedExe })
    if ($known.Count -ne 1) { throw 'Bridge process executable is not owned by this installation.' }
    $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$marker.Pid)
    if (-not $process) { return $null }
    # Windows reuses PIDs. A live process with another identity (including a
    # protected process whose path cannot be read) is not this Bridge: report
    # "not running" so the stale marker can be cleaned up. Nothing is terminated.
    $actualExe = $null
    if ($process.ExecutablePath) { $actualExe = Get-ProcessImage $process.ExecutablePath }
    $created = $null
    if ($process.CreationDate) { $created = $process.CreationDate.ToUniversalTime().ToString('o') }
    $role = '(?:^|\s)serve\s+--port\s+' + [regex]::Escape([string]$marker.Port) + '(?:\s|$)'
    if ($actualExe -ne $expectedExe -or -not $process.CommandLine -or $process.CommandLine -notmatch $role -or $created -ne $marker.CreatedAt) { return $null }
    if (-not (Test-Path -LiteralPath $expectedExe -PathType Leaf) -or (Get-FileSha256 $expectedExe) -ne $known[0].Sha256) { throw 'Recorded Bridge executable is missing or changed; the live process was retained.' }
    return [pscustomobject]@{ Process=$process; Marker=$marker }
}
# A serve that an MCP proxy or `browser-bridge.exe start` launched has no marker. It is adopted only when
# serve.pid names a process whose image is an exact owned Bridge executable of this installation, whose
# command line is the serve role on this port, and which accepts this data folder's token.
function Get-AdoptedBridgeProcess($State, $Transaction=$null) {
    try {
        $pidFile = Join-Path $State.DataDir 'serve.pid'
        if (-not (Test-Path -LiteralPath $pidFile)) { return $null }
        $servePid = 0
        if (-not [int]::TryParse((Read-Utf8Text $pidFile).Trim(), [ref]$servePid) -or $servePid -le 0) { return $null }
        $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $servePid)
        if (-not $process -or -not $process.ExecutablePath -or -not $process.CommandLine -or -not $process.CreationDate) { return $null }
        $image = Get-ProcessImage $process.ExecutablePath
        if (-not $image) { return $null }
        $owned = @($State.OwnedFiles | Where-Object { [IO.Path]::GetFileName($_.Path) -eq 'browser-bridge.exe' -and (Get-FullPath (Join-SafePath $State.InstallDir $_.Path)) -eq $image })
        if ($owned.Count -ne 1 -or (Get-FileSha256 $image) -ne $owned[0].Sha256) { return $null }
        $role = '(?:^|\s)serve\s+--port\s+' + [regex]::Escape([string]$State.Port) + '(?:\s|$)'
        if ($process.CommandLine -notmatch $role) { return $null }
        $null = Invoke-BridgeCapture $State @('status','--json')
        $marker = [ordered]@{ Product=$script:AgentBrowserProduct; InstallId=$State.InstallId; Pid=$servePid; Executable=$image; Port=[int]$State.Port; CreatedAt=$process.CreationDate.ToUniversalTime().ToString('o') }
        $markerPath = Join-Path $State.DataDir '.installer-bridge-process.json'
        if ($Transaction) { Set-TransactionText $Transaction $markerPath (ConvertTo-Json $marker -Depth 5) }
        else { Write-Utf8Atomic $markerPath (ConvertTo-Json $marker -Depth 5) }
        return [pscustomobject]@{ Process=$process; Marker=[pscustomobject]$marker }
    } catch { return $null }
}
function Remove-StaleBridgeMarker($State, $Transaction=$null) {
    # Only called after Get-VerifiedBridgeProcess accepted the marker as this
    # installation's own and found no matching live process.
    $path = Join-Path $State.DataDir '.installer-bridge-process.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return }
    Assert-PlainPath $path
    $before = Get-FileSha256 $path
    # A concurrent start may have published a fresh marker; keep that one.
    if (Get-VerifiedBridgeProcess $State) { return }
    if ($Transaction) { Remove-TransactionFile $Transaction $path; return }
    if ((Test-Path -LiteralPath $path -PathType Leaf) -and (Get-FileSha256 $path) -eq $before) { Remove-Item -LiteralPath $path -Force }
}
function Get-ReferencedAppDirectories($State) {
    # Directories under app\ whose executables may still be in use: recorded by
    # runtime.json or the Bridge marker, or running right now. Returns $null when
    # that cannot be determined; callers then keep every old executable.
    $used = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    try {
        $appRoot = (Get-FullPath (Join-Path $State.InstallDir 'app')) + '\'
        $runtimePath = Join-Path $State.DataDir 'runtime.json'
        if (Test-Path -LiteralPath $runtimePath) {
            Assert-PlainPath $runtimePath
            $runtime = (Read-Utf8Text $runtimePath) | ConvertFrom-Json
            if ($null -eq $runtime -or $null -eq $runtime.runtimes) { return $null }
            foreach ($entry in $runtime.runtimes.PSObject.Properties) {
                $recordedExe = [string]$entry.Value.bridgeExecutable
                if ($recordedExe) { $null = $used.Add([IO.Path]::GetDirectoryName((Get-FullPath $recordedExe))); continue }
                $runtimeProfile = $null
                if ($null -ne $runtime.profiles) { $runtimeProfile = $runtime.profiles.PSObject.Properties[$entry.Name] }
                if (-not $runtimeProfile -or $runtimeProfile.Value.kind -ne 'external') { return $null }
            }
        }
        $marker = Get-BridgeProcessMarker $State.DataDir
        if ($marker -and $marker.Executable) { $null = $used.Add([IO.Path]::GetDirectoryName((Get-FullPath ([string]$marker.Executable)))) }
        foreach ($process in @(Get-CimInstance Win32_Process -Property ProcessId,ExecutablePath -ErrorAction Stop)) {
            if (-not $process.ExecutablePath) { continue }
            # An image that cannot be read as a path could be one of ours: keep every executable.
            $processExe = Get-ProcessImage $process.ExecutablePath
            if (-not $processExe) { return $null }
            if ($processExe.StartsWith($appRoot, [StringComparison]::OrdinalIgnoreCase)) { $null = $used.Add([IO.Path]::GetDirectoryName($processExe)) }
        }
    } catch { return $null }
    return ,$used
}
# Called while holding the install lock. An idle worker holds no activity handle.
function Assert-NoActiveHarnessPrompt($State) {
    if (-not $State) { return }
    $path = Join-Path $State.DataDir 'agents\active.lock'
    if (-not (Test-Path -LiteralPath $path)) { return }
    Assert-PlainPath $path
    try { [IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None).Dispose() }
    catch { throw 'Cannot verify idle Pi and OMP sessions. Finish any active work in the panel before trying again.' }
}
function Assert-NoManagedRuntimeForScriptUpdate($State) {
    $path=Join-Path $State.DataDir 'runtime.json'
    if(-not (Test-Path -LiteralPath $path)){return}
    Assert-PlainPath $path
    try {$runtime=(Read-Utf8Text $path)|ConvertFrom-Json} catch {throw 'Runtime ownership data could not be read. Run diagnose.cmd before updating.'}
    if($runtime.version -ne 1 -or $null -eq $runtime.profiles -or $null -eq $runtime.runtimes){throw 'Runtime ownership data could not be verified. Run diagnose.cmd before updating.'}
    foreach($entry in $runtime.runtimes.PSObject.Properties) {
        $profile=$runtime.profiles.PSObject.Properties[$entry.Name]
        if(-not $profile -or $profile.Value.kind -ne 'external') {
            throw 'A managed runtime is still recorded. Finish work and stop its server in extension Options before a script update, or use AgentBrowser-Setup.exe.'
        }
    }
}
function Stop-OwnedBridge($State, $Transaction=$null) {
    $verified = Get-VerifiedBridgeProcess $State
    if (-not $verified) { $verified = Get-AdoptedBridgeProcess $State $Transaction }
    if (-not $verified) { Remove-StaleBridgeMarker $State $Transaction; return $false }
    # Re-read identity immediately before acting; never kill by image name.
    $again = Get-VerifiedBridgeProcess $State
    if (-not $again) { Remove-StaleBridgeMarker $State $Transaction; return $false }
    try { Stop-Process -Id ([int]$again.Marker.Pid) -Force -ErrorAction Stop }
    catch {
        if (Get-VerifiedBridgeProcess $State) { throw }
        Remove-StaleBridgeMarker $State $Transaction
        return $true
    }
    for ($i=0; $i -lt 50; $i++) {
        if (-not (Get-VerifiedBridgeProcess $State)) { Remove-StaleBridgeMarker $State $Transaction; return $true }
        Start-Sleep -Milliseconds 100
    }
    throw 'The owned Bridge did not stop within five seconds.'
}
function New-StartupShortcut([string]$Path, [string]$InstallDir) {
    Assert-PlainPath $Path
    $parent = [IO.Path]::GetDirectoryName($Path)
    if (-not (Test-Path -LiteralPath $parent)) { $null = New-Item -ItemType Directory -Path $parent -Force }
    # WScript.Shell Save converts the link filename through the system ANSI code page.
    # Use Unicode IShellLinkW + IPersistFile instead, including for the save path.
    # Contract: https://learn.microsoft.com/windows/win32/shell/links
    if (-not ('AgentBrowser.InstallerShortcut' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
namespace AgentBrowser {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    internal class ShellLink {}
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int count, IntPtr data, uint flags);
        void GetIDList(out IntPtr idList);
        void SetIDList(IntPtr idList);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int count);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int count);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int count);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetHotkey(out short value);
        void SetHotkey(short value);
        void GetShowCmd(out int value);
        void SetShowCmd(int value);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int count, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr window, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }
    public static class InstallerShortcut {
        public static void Save(string path, string target, string arguments, string directory) {
            object instance = new ShellLink();
            try {
                IShellLinkW link = (IShellLinkW)instance;
                link.SetPath(target);
                link.SetArguments(arguments);
                link.SetWorkingDirectory(directory);
                link.SetDescription("AgentBrowser user-session Browser Bridge");
                link.SetShowCmd(7);
                ((IPersistFile)instance).Save(path, true);
            } finally { Marshal.FinalReleaseComObject(instance); }
        }
    }
}
'@
    }
    $target = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe'
    $arguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $InstallDir 'start-bridge.ps1') + '"'
    [AgentBrowser.InstallerShortcut]::Save($Path, $target, $arguments, $InstallDir)
}
function Get-WslPath([string]$Path, [string]$Distribution) {
    if (-not $Distribution) { throw 'Specify -Distribution when generating a WSL MCP fragment.' }
    $wsl = Join-Path ([Environment]::GetFolderPath('System')) 'wsl.exe'
    $result = Invoke-NativeCapture $wsl @('--distribution',$Distribution,'--exec','wslpath','-u',$Path) ([IO.Path]::GetTempPath()) @{} 15000
    if (-not $result -or -not ([string]$result).StartsWith('/')) { throw 'Could not convert the installed executable path through the selected WSL distribution.' }
    return ([string]$result).Trim()
}
function New-BrowserMcpEntry($State, [string]$Kind='windows', [string]$Distribution, [switch]$V2) {
    $executable = $State.CurrentExe
    $environment = [ordered]@{ AGENT_BROWSER_HOME=$State.DataDir; AGENT_BROWSER_PORT=[string]$State.Port }
    if ($Kind -eq 'wsl') { $executable = Get-WslPath $executable $Distribution; $environment.WSLENV='AGENT_BROWSER_HOME/w:AGENT_BROWSER_PORT/w' }
    $entry = [ordered]@{ type='local'; command=@($executable, 'mcp'); enabled=$true; environment=$environment }
    if ($V2) { return ConvertTo-BrowserMcpV2 $entry }
    return $entry
}
function Quote-NativeArgument([string]$Value) {
    # Win32 argv quoting, including trailing backslashes. No cmd.exe evaluation.
    # wsl.exe recognizes its own switches before CRT-style quote removal.
    if ($Value -and $Value -notmatch '[\s"]') { return $Value }
    return '"' + ([regex]::Replace($Value, '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
function Invoke-NativeCapture([string]$Executable, [string[]]$Arguments, [string]$WorkingDirectory, [hashtable]$Environment=@{}, [int]$TimeoutMs=20000, [switch]$ReturnResult) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $Executable
    $info.Arguments = (@($Arguments | ForEach-Object { Quote-NativeArgument $_ }) -join ' ')
    $info.WorkingDirectory = $WorkingDirectory
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true; $info.RedirectStandardInput = $true
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8; $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    foreach ($key in $Environment.Keys) { $info.EnvironmentVariables[$key] = [string]$Environment[$key] }
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $info
    try {
        $null = $process.Start(); $process.StandardInput.Close()
        $output = $process.StandardOutput.ReadToEndAsync(); $errors = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($TimeoutMs)) {
            try { $process.Kill() } catch { }
            try { $null = $process.WaitForExit(2000) } catch { }
            throw 'The command timed out.'
        }
        $null = [Threading.Tasks.Task]::WhenAll(@($output, $errors)).Wait(2000)
        $stdout = if ($output.IsCompleted) { $output.GetAwaiter().GetResult() } else { '' }
        $stderr = if ($errors.IsCompleted) { $errors.GetAwaiter().GetResult() } else { '' }
        if ($ReturnResult) { return [pscustomobject]@{ ExitCode=$process.ExitCode; Stdout=$stdout.Trim(); Stderr=$stderr.Trim() } }
        if ($process.ExitCode -ne 0) { throw ('Command failed: ' + $stderr.Trim()) }
        return $stdout.Trim()
    } finally { $process.Dispose() }
}
# Runs the installation's current Bridge only when it is the exact owned executable. -PackageVerified
# is for diagnose, which runs the executable of a package whose checksums it has just verified.
function Invoke-BridgeCapture($State, [string[]]$Arguments, [int]$TimeoutMs=20000, [switch]$ReturnResult, [switch]$PackageVerified) {
    if (-not $PackageVerified) { Assert-OwnedBridgeExe $State }
    return Invoke-NativeCapture $State.CurrentExe $Arguments $State.InstallDir @{ AGENT_BROWSER_HOME=$State.DataDir; AGENT_BROWSER_PORT=[string]$State.Port } $TimeoutMs -ReturnResult:$ReturnResult
}
function Start-OwnedBridge($State, $Transaction=$null) {
    $existing = Get-VerifiedBridgeProcess $State
    if (-not $existing) { $existing = Get-AdoptedBridgeProcess $State $Transaction }
    if ($existing -and (Get-FullPath $existing.Marker.Executable) -eq (Get-FullPath $State.CurrentExe) -and [int]$existing.Marker.Port -eq [int]$State.Port) {
        return [pscustomobject]@{ running=$true; pid=[int]$existing.Marker.Pid; port=[int]$State.Port; reused=$true }
    }
    if ($existing) { $null = Stop-OwnedBridge $State $Transaction }
    $expectedExe = Get-FullPath $State.CurrentExe
    Assert-OwnedBridgeExe $State
    $started = (Invoke-BridgeCapture $State @('start','--port',[string]$State.Port)) | ConvertFrom-Json
    try {
        if ($started.running -ne $true -or [int]$started.port -ne [int]$State.Port -or (Get-FullPath $started.home) -ne (Get-FullPath $State.DataDir) -or [int]$started.pid -le 0) { throw 'Bridge start did not confirm the requested home and port.' }
        $pidFile = Join-Path $State.DataDir 'serve.pid'
        if (-not (Test-Path -LiteralPath $pidFile) -or [int](Read-Utf8Text $pidFile).Trim() -ne [int]$started.pid) { throw 'Bridge startup PID does not match serve.pid.' }
        $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$started.pid)
        $role = '(?:^|\s)serve\s+--port\s+' + [regex]::Escape([string]$State.Port) + '(?:\s|$)'
        if (-not $process -or -not $process.ExecutablePath -or (Get-ProcessImage $process.ExecutablePath) -ne $expectedExe -or -not $process.CommandLine -or $process.CommandLine -notmatch $role) { throw 'Started Bridge process identity could not be verified.' }
        $marker = [ordered]@{ Product=$script:AgentBrowserProduct; InstallId=$State.InstallId; Pid=[int]$started.pid; Executable=$expectedExe; Port=[int]$State.Port; CreatedAt=$process.CreationDate.ToUniversalTime().ToString('o') }
        $markerPath=Join-Path $State.DataDir '.installer-bridge-process.json'
        if($Transaction){Set-TransactionText $Transaction $markerPath (ConvertTo-Json $marker -Depth 5)}
        else {Write-Utf8Atomic $markerPath (ConvertTo-Json $marker -Depth 5)}
    } catch {
        if ($started -and $started.PSObject.Properties['pid'] -and [int]$started.pid -gt 0) {
            try {
                $orphan = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$started.pid)
                if ($orphan -and $orphan.ExecutablePath -and (Get-ProcessImage $orphan.ExecutablePath) -eq $expectedExe) {
                    Stop-Process -Id ([int]$started.pid) -Force -ErrorAction SilentlyContinue
                }
            } catch {}
        }
        throw
    }
    return [pscustomobject]@{ running=$true; pid=[int]$started.pid; port=[int]$State.Port; reused=$false }
}
