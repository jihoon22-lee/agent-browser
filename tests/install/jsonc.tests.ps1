param([string]$Scripts = (Join-Path $PSScriptRoot '..\..\scripts'))
$ErrorActionPreference = 'Stop'
. (Join-Path $Scripts 'installer-common.ps1')
function Assert($Condition, $Message) { if (-not $Condition) { throw $Message } }
function Assert-Throws([scriptblock]$Action, [string]$Message) { $failed = $false; try { & $Action } catch { $failed = $true }; Assert $failed $Message }
$entry = [ordered]@{ type='local'; command=@('C:\Agent Browser\app\browser-bridge.exe','mcp'); enabled=$true; environment=@{ AGENT_BROWSER_HOME='C:\Agent Browser\data' } }
$text = '{ // keep this comment' + "`r`n" + '  "model":"corp/model", "provider":{"corp":{"options":{"baseURL":"https://example.test/a//b"}}},' + "`r`n" + '  "mcp": { "other": {"type":"local","command":["other.exe"]}, },' + "`r`n" + '}'
$edit = Edit-BrowserMcp -Text $text -Entry $entry
Assert ($edit.Text.Contains('// keep this comment')) 'Root comment was removed'
Assert ($edit.Text.Contains('https://example.test/a//b')) 'String URL was damaged'
$parsed = ConvertFrom-Json (Get-JsonMinified $edit.Text)
Assert ($parsed.model -eq 'corp/model') 'Model changed'
Assert ($parsed.mcp.other.command[0] -eq 'other.exe') 'Other MCP changed'
Assert ($parsed.mcp.browser.command[0] -eq $entry.command[0]) 'Browser MCP missing'
Assert-Throws { Edit-BrowserMcp -Text $edit.Text -Entry $entry } 'Unowned browser entry must conflict'
$again = Edit-BrowserMcp -Text $edit.Text -Entry $entry -ExpectedEntryHash $edit.EntryHash
Assert (-not $again.Changed) 'Repeated identical merge should not write'
$removed = Edit-BrowserMcp -Text $edit.Text -Remove -ExpectedEntryHash $edit.EntryHash
$parsed = ConvertFrom-Json (Get-JsonMinified $removed.Text)
Assert ($null -eq $parsed.mcp.browser) 'Owned browser entry was not removed'
Assert ($parsed.mcp.other.command[0] -eq 'other.exe') 'Other MCP disappeared on uninstall'
Assert-Throws { Edit-BrowserMcp -Text '{"mcp":{"browser":{},"browser":{}}}' -Entry $entry } 'Duplicate browser keys must conflict'
Assert-Throws { Edit-BrowserMcp -Text '{not json}' -Entry $entry } 'Invalid JSON must be refused'
Assert-Throws { Edit-BrowserMcp -Text '{"mcp":[]}' -Entry $entry } 'Invalid MCP object must be refused'
$empty = Edit-BrowserMcp -Text '{}' -Entry $entry
Assert ((ConvertFrom-Json (Get-JsonMinified $empty.Text)).mcp.browser.enabled) 'Missing MCP object not created'
$changed = $edit.Text.Replace('browser-bridge.exe','different.exe')
Assert-Throws { Edit-BrowserMcp -Text $changed -Entry $entry -ExpectedEntryHash $edit.EntryHash } 'User modified browser entry must conflict'
# Setup and uninstall skip only these two conflicts, and tell them apart without reading the message.
function Get-ConflictKind([scriptblock]$Action) { try { $null = & $Action; return 'none' } catch { $kind = Get-McpConflictKind $_; if ($kind) { return $kind }; return 'other' } }
Assert ((Get-ConflictKind { Edit-BrowserMcp -Text $changed -Entry $entry -ExpectedEntryHash $edit.EntryHash }) -eq 'modified') 'A modified entry is not marked as modified'
Assert ((Get-ConflictKind { Edit-BrowserMcp -Text $changed -Remove -ExpectedEntryHash $edit.EntryHash }) -eq 'modified') 'A modified entry on removal is not marked as modified'
Assert ((Get-ConflictKind { Edit-BrowserMcp -Text '{}' -Entry $entry -ExpectedEntryHash $edit.EntryHash }) -eq 'removed') 'A removed entry is not marked as removed'
Assert ((Get-ConflictKind { Edit-BrowserMcp -Text '{not json}' -Entry $entry -ExpectedEntryHash $edit.EntryHash }) -eq 'other') 'Invalid JSON was marked as a skippable conflict'
Write-Output 'PASS JSONC merge, preservation, ownership and conflicts'

# A config already in the OpenCode v2 shape gets a v2 server entry: `disabled`, never `enabled` (v2 rejects
# unknown keys), and the browser tools offered natively rather than through Code Mode.
$v2 = Edit-BrowserMcp -Text '{"mcp":{"servers":{"other":{"type":"local","command":["other.exe"]}}}}' -Entry $entry
$server = (ConvertFrom-Json (Get-JsonMinified $v2.Text)).mcp.servers.browser
Assert ($server.command[0] -eq $entry.command[0]) 'v2 browser server missing'
Assert ($server.disabled -eq $false -and $server.codemode -eq $false) 'v2 browser server must be enabled and offered natively'
Assert ($null -eq $server.PSObject.Properties['enabled']) 'v2 browser server must not carry the v1 enabled key'
Assert ($server.environment.AGENT_BROWSER_HOME -eq 'C:\Agent Browser\data') 'v2 browser server lost its environment'
$v2Again = Edit-BrowserMcp -Text $v2.Text -Entry $entry -ExpectedEntryHash $v2.EntryHash
Assert (-not $v2Again.Changed) 'Repeated identical v2 merge should not write'
$v2Entry = New-BrowserMcpEntry ([pscustomobject]@{ CurrentExe='C:\Agent Browser\app\browser-bridge.exe'; DataDir='C:\Agent Browser\data'; Port=4317 }) 'windows' -V2
Assert ($v2Entry.codemode -eq $false -and $v2Entry.disabled -eq $false -and -not $v2Entry.Contains('enabled')) 'New-BrowserMcpEntry -V2 must build a native v2 server'
Write-Output 'PASS JSONC v2 server entry shape'

$noted = '{' + "`r`n" + '  "mcp": { "browser": { // user note' + "`r`n" + '    "type": "local" }, "other": {"type":"local","command":["other.exe"]} }' + "`r`n" + '}'
$notedHash = Get-TextHash (Get-JsonMinified '{"type": "local"}')
$stripped = Edit-BrowserMcp -Text $noted -Remove -ExpectedEntryHash $notedHash
Assert ($stripped.Text.Contains('user note')) 'Comment inside the removed entry was lost'
$parsed = ConvertFrom-Json (Get-JsonMinified $stripped.Text)
Assert ($null -eq $parsed.mcp.browser) 'Owned browser entry was not removed'
Assert ($parsed.mcp.other.command[0] -eq 'other.exe') 'Other MCP disappeared on uninstall'

$created = Edit-BrowserMcp -Text '{}' -Entry $entry
$inner = $created.Text.Insert($created.Text.IndexOf('{', $created.Text.IndexOf('"mcp"')) + 1, "`n  // keep inside mcp`n")
$removedMcp = Edit-BrowserMcp -Text $inner -Remove -RemoveEmptyMcp -ExpectedEntryHash $created.EntryHash
Assert ($removedMcp.Text.Contains('// keep inside mcp')) 'Comment inside the removed mcp object was lost'
Assert ((Get-JsonMinified $removedMcp.Text) -eq '{}') 'Empty mcp object was not removed'
Write-Output 'PASS removal keeps comments inside the removed span'

# -RegisterMissing allows explicit re-registration after user removed mcp.browser.
Assert-Throws { Edit-BrowserMcp -Text '{}' -Entry $entry -ExpectedEntryHash $edit.EntryHash } 'Missing browser entry recreated without -RegisterMissing'
$reRegistered = Edit-BrowserMcp -Text '{}' -Entry $entry -ExpectedEntryHash $edit.EntryHash -RegisterMissing
Assert ((ConvertFrom-Json (Get-JsonMinified $reRegistered.Text)).mcp.browser.enabled -and $reRegistered.ReRegistered) '-RegisterMissing did not re-register browser entry'
Write-Output 'PASS -RegisterMissing re-registers removed browser entry'

# v2 mcp.servers.browser merge, preservation and clean removal.
$v2Entry = [ordered]@{ type='local'; command=@('C:\Agent Browser\app\browser-bridge.exe','mcp'); disabled=$false; environment=@{ AGENT_BROWSER_HOME='C:\Agent Browser\data' } }
$v2Created = Edit-BrowserMcp -Text '{}' -Entry $v2Entry -V2
$v2Parsed = ConvertFrom-Json (Get-JsonMinified $v2Created.Text)
Assert ($v2Parsed.mcp.servers.browser.disabled -eq $false -and $v2Created.CreatedMcp) 'v2 mcp.servers.browser was not created'
$v2Removed = Edit-BrowserMcp -Text $v2Created.Text -Remove -RemoveEmptyMcp -ExpectedEntryHash $v2Created.EntryHash
Assert ((Get-JsonMinified $v2Removed.Text) -eq '{}') 'v2 empty mcp.servers removal failed'
$v2Existing = '{ // v2 config' + "`r`n" + '  "mcp": { "servers": { "other": {"type":"local","command":["other.exe"]} } }' + "`r`n" + '}'
$v2Merged = Edit-BrowserMcp -Text $v2Existing -Entry $v2Entry
$v2MergedParsed = ConvertFrom-Json (Get-JsonMinified $v2Merged.Text)
Assert ($v2Merged.Text.Contains('// v2 config') -and $v2MergedParsed.mcp.servers.other.command[0] -eq 'other.exe' -and $v2MergedParsed.mcp.servers.browser.disabled -eq $false) 'Existing v2 mcp.servers merge failed'
$v2MergedRemoved = Edit-BrowserMcp -Text $v2Merged.Text -Remove -ExpectedEntryHash $v2Merged.EntryHash
$v2MergedAfter = ConvertFrom-Json (Get-JsonMinified $v2MergedRemoved.Text)
Assert ($null -eq $v2MergedAfter.mcp.servers.browser -and $v2MergedAfter.mcp.servers.other.command[0] -eq 'other.exe') 'v2 removal damaged sibling server'
Write-Output 'PASS v2 mcp.servers.browser merge and removal'

# An upgrade can move only the entry owned by this installation.
$owned = Edit-BrowserMcp -Text '{}' -Entry $entry
$migrated = Edit-BrowserMcp -Text $owned.Text -Entry $entry -V2 -ExpectedEntryHash $owned.EntryHash
$shape = ConvertFrom-Json (Get-JsonMinified $migrated.Text)
Assert ($null -eq $shape.mcp.browser -and $shape.mcp.servers.browser.command[0] -eq $entry.command[0]) 'PowerShell must move the v1 server to mcp.servers.browser'
Assert ($null -eq $shape.mcp.servers.browser.PSObject.Properties['enabled']) 'Migrated server retained enabled'
Assert-Throws { Edit-BrowserMcp -Text $owned.Text -Entry $entry -V2 -ExpectedEntryHash 'not-owned' } 'Modified legacy server must not migrate'
$mixed = $owned.Text.Replace('"browser":','"servers":{"browser":{"type":"local","command":["other"]}},"browser":')
Assert-Throws { Edit-BrowserMcp -Text $mixed -Entry $entry -V2 -ExpectedEntryHash $owned.EntryHash } 'Simultaneous browser registrations must conflict'
$other = $owned.Text.Replace('"browser":','"servers":{"other":{"type":"local","command":["other"]}},"browser":')
$withOther = Edit-BrowserMcp -Text $other -Entry $entry -V2 -ExpectedEntryHash $owned.EntryHash
$servers = (ConvertFrom-Json (Get-JsonMinified $withOther.Text)).mcp.servers
Assert ($servers.browser.codemode -eq $false -and $servers.other.command[0] -eq 'other') 'Migration damaged sibling server'
Write-Output 'PASS owned v1 to v2 migration and conflict preservation'
