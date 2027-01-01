#requires -Version 5.1
param([string]$Scripts = (Join-Path $PSScriptRoot '..\..\scripts'))
$ErrorActionPreference='Stop'
. (Join-Path $Scripts 'diagnose.ps1')
$private='fixture-secret-must-not-appear'
$fixture=[pscustomobject]@{ok=$false;checks=@(
    [pscustomobject]@{id='runtime';profileId=$private;status='error';message=$private;runtime=[pscustomobject]@{directory=$private;password=$private;wslProbe=[pscustomobject]@{reason='WSL_OWNER_FILE_MISSING';exitCode=21}}},
    [pscustomobject]@{id='mcp';profileId=$private;status='warning';reason='connection_failed';message=$private},
    [pscustomobject]@{id='executable';profileId=$private;status='ok';version='2.6.7';message=$private}
)}
$result=ConvertTo-SafeDiagnostic $fixture '0.0.0'
$text=$result | ConvertTo-Json -Depth 8
if($text.Contains($private)){throw 'Diagnostic report leaked unapproved fields'}
if($result.checks[0].reason -ne 'WSL_OWNER_FILE_MISSING' -or $result.checks[0].exitCode -ne 21){throw 'Diagnostic report lost the actionable WSL reason'}
if($result.checks[0].profile -ne 1 -or $result.checks[1].profile -ne 1){throw 'Profile numbering was inconsistent'}
if($result.checks[2].version -ne '2.6.7'){throw 'Diagnostic report lost the verified executable version'}
Write-Output 'PASS safe diagnostic report retains reason codes without credentials, paths, names or raw errors'

$fixture.checks += [pscustomobject]@{id='runtime';profileId=$private.ToUpperInvariant();status='error';reason=$private;exitCode=$private}
$result=ConvertTo-SafeDiagnostic $fixture $private
$text=$result|ConvertTo-Json -Depth 8
if($text.Contains($private)){throw 'Diagnostic report allowed arbitrary version, reason or exit-code text'}
if($result.checks[3].profile -eq $result.checks[0].profile){throw 'Case-distinct profile IDs were merged'}
Write-Output 'PASS report fields are constrained and case-distinct profiles stay distinct'

$fixture.checks += @(
    [pscustomobject]@{id='opencode';profileId=$private;status='warning';reason='PROFILE_OPERATION_IN_PROGRESS';message=$private},
    [pscustomobject]@{id='opencode';profileId=$private;status='warning';reason='arbitrary-unapproved-reason';message=$private},
    [pscustomobject]@{id='bridge';status='warning';reason='port_refused';message=$private}
)
$result=ConvertTo-SafeDiagnostic $fixture '0.0.0'
if($result.checks[4].reason -ne 'PROFILE_OPERATION_IN_PROGRESS'){throw 'Diagnostic report dropped the in-progress operation reason'}
if($result.checks[5].reason -ne 'unknown'){throw 'Diagnostic report kept an unapproved reason code'}
if($result.checks[6].reason -ne 'port_refused' -or ($result|ConvertTo-Json -Depth 8).Contains($private)){throw 'Diagnostic report dropped the refused Bridge port'}
Write-Output 'PASS in-progress operation reason is retained while unapproved reasons stay unknown'

$fixture.checks += @(
    [pscustomobject]@{id='harness';harness='omp';profileId=$private;status='ok';version='19.8.0'},
    [pscustomobject]@{id='harness';harness=$private;profileId=$private;status='error';version=$private}
)
$result=ConvertTo-SafeDiagnostic $fixture '0.0.0'
if($result.checks[-2].check -cne 'harness' -or $result.checks[-2].harness -cne 'omp' -or ($result|ConvertTo-Json -Depth 8).Contains($private)){throw 'Only recognized harness names may be exported'}

# Both are started by double click and from other scripts: the exit code has to survive the closing pause.
$commands=Join-Path ([IO.Path]::GetTempPath()) ('agent-browser-commands-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $commands
try{
    foreach($name in 'start-bridge','diagnose'){
        Copy-Item -LiteralPath (Join-Path $Scripts ($name+'.cmd')) -Destination $commands
        foreach($code in 0,3){
            Set-Content -LiteralPath (Join-Path $commands ($name+'.ps1')) -Value ('exit '+$code) -Encoding ASCII
            '' | & (Join-Path $commands ($name+'.cmd')) | Out-Null
            if($LASTEXITCODE -ne $code){throw ($name+'.cmd returned '+$LASTEXITCODE+' instead of '+$code)}
        }
    }
}finally{Remove-Item -LiteralPath $commands -Recurse -Force}
$global:LASTEXITCODE=0
Write-Output 'PASS the command files return the exit code of their script'
