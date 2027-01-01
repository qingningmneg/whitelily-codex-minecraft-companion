[CmdletBinding()]
param([switch]$CheckOnly)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
function Get-Digest([string]$Path) {
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Assert-Result([string]$Name) {
    if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE)." }
}

Push-Location $root
try {
    $version = (Get-Content package.json -Raw -Encoding UTF8 | ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+(-[a-z0-9]+(\.[a-z0-9]+)*)?$') { throw 'Invalid version.' }
    $base = "WhiteLily-$version-windows-x64"
    $setup = "release\$base-setup.exe"
    $exe = "$base-quickstart.exe"
    $source = 'packaging\quickstart'
    $work = Join-Path $root ('build\quickstart-' + [Guid]::NewGuid().ToString('N'))
    foreach ($dir in 'build','release') {
        if ((Test-Path -LiteralPath $dir) -and ((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Refusing redirected output directory.'
        }
    }
    [void][IO.Directory]::CreateDirectory($work)
    $pack = & node scripts/build-minecraft-modpack.mjs
    Assert-Result 'Modpack'
    $pack = $pack | ConvertFrom-Json
    if ($pack.fileName -cne "WhiteLily-$version-Minecraft-1.21.5-Fabric.mrpack" -or $pack.sha256 -cnotmatch '^[0-9a-f]{64}$') {
        throw 'Invalid pack identity.'
    }
    $references = @('/nologo','/warnaserror+','/langversion:5','/platform:x64','/codepage:65001','/optimize+',
        '/r:System.Web.Extensions.dll','/r:System.IO.Compression.dll','/r:System.Windows.Forms.dll','/r:System.Drawing.dll')
    & $compiler @references "/out:$work\check.exe" "$source\InstanceStore.cs" "$source\tests\InstanceStoreTests.cs"
    Assert-Result 'Compile instance checks'
    & "$work\check.exe" 'build\minecraft-components'
    Assert-Result 'Instance checks'

    $resources = @()
    $hash = ''
    if (-not $CheckOnly) {
        $changes = @(& git status --porcelain=v1 --untracked-files=no)
        Assert-Result 'Git status'
        if ($changes.Count -ne 0) { throw 'CLEAN_TRACKED_TREE_REQUIRED' }
        $inspection = & "$PSScriptRoot\inspect-installer.ps1" -InstallerPath $setup -ExpectedVersion $version
        Assert-Result 'Inspect setup'
        $hash = ($inspection | ConvertFrom-Json).sha256.ToLowerInvariant()
        if ($hash -cnotmatch '^[0-9a-f]{64}$' -or $hash -cne (Get-Digest $setup)) { throw 'Invalid setup hash.' }
        $resources = @("/resource:$setup,desktop", "/resource:$($pack.path),pack")
    }
    $pins = @"
namespace WhiteLily.Quickstart {
    internal static class Payload {
        public const string Version = "$version";
        public const string PackName = "$($pack.fileName)";
        public const string PackHash = "$($pack.sha256)";
        public const string SetupHash = "$hash";
    }
}
"@
    [IO.File]::WriteAllText("$work\Payload.cs",$pins)
    & $compiler @references @resources '/target:winexe' "/win32manifest:$source\app.manifest" '/win32icon:apps\desktop\build\icon.ico' `
        "/out:$work\$exe" "$work\Payload.cs" "$source\InstanceStore.cs" "$source\Welcome.cs" "$source\Bootstrap.cs"
    Assert-Result 'Compile Quick Start'
    if ($CheckOnly) {
        Write-Output "Source checks passed in $work"
        return
    }
    $verify = Start-Process -FilePath "$work\$exe" -ArgumentList '/verify' -Wait -PassThru -WindowStyle Hidden
    if ($verify.ExitCode -ne 0) { throw 'Embedded resource check failed.' }
    foreach ($item in @("$work\$exe", $pack.path)) {
        $file = [IO.Path]::GetFileName($item)
        $destination = Join-Path "$root\release" $file
        $expected = Get-Digest $item
        if (-not [IO.File]::Exists($destination)) { [IO.File]::Copy($item,$destination,$false) }
        if ((Get-Digest $destination) -cne $expected) { throw "Different release already exists: $file" }
        $sum = "$expected  $file" + [char]10
        if (-not [IO.File]::Exists("$destination.sha256")) {
            $stream = [IO.File]::Open("$destination.sha256", 'CreateNew', 'Write', 'None')
            try {
                $bytes = [Text.Encoding]::ASCII.GetBytes($sum)
                $stream.Write($bytes,0,$bytes.Length)
            } finally { $stream.Dispose() }
        }
        if ([IO.File]::ReadAllText("$destination.sha256") -cne $sum) { throw 'Checksum file mismatch.' }
        Write-Output $sum
    }
} finally { Pop-Location }
