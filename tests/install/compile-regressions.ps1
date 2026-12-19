#requires -Version 5.1
param([Parameter(Mandatory=$true)][string]$OutputFile)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$refs = @('System.Web.Extensions','System.Core','System.Management','System.IO.Compression.FileSystem','System.Windows.Forms','System.Drawing') |
    ForEach-Object { '/r:' + $_ + '.dll' }
$installer = Join-Path $PSScriptRoot '..\..\installer'
$sources = @('NativeIO','Discovery','Jsonc','InstallerEngine','FileTransaction','BridgeControl','ProfileForm','SetupForm','SetupForm.Flow','SetupHelpers') |
    ForEach-Object { Join-Path $installer ($_ + '.cs') }
$sources += @('NativeEngineTests','InstallerReviewTests','UpgradeFixture','ManagedRuntimeUpgradeTests','SetupFlowTests','ManagedPathTests','SetupDisplayTests','NativeCoreTests','InstallerTestRunner') |
    ForEach-Object { Join-Path $PSScriptRoot ($_ + '.cs') }
& $compiler /nologo /codepage:65001 /target:exe /main:AgentBrowser.Installer.InstallerTestRunner ('/out:' + $OutputFile) @refs @sources
if ($LASTEXITCODE -ne 0) { throw 'Installer regression compilation failed' }
