[CmdletBinding()]
param(
    [string]$AvatarProjectPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repositoryRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$avatarProject = if ([string]::IsNullOrWhiteSpace($AvatarProjectPath)) {
    Join-Path $repositoryRoot 'subprojects/whitelily-avatar'
} else {
    [System.IO.Path]::GetFullPath($AvatarProjectPath)
}
$gradleWrapper = Join-Path $avatarProject 'gradlew.bat'

function Invoke-GradlePhase {
    param(
        [Parameter(Mandatory = $true)][string]$FailurePrefix,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )
    if (-not (Test-Path -LiteralPath $gradleWrapper -PathType Leaf)) {
        throw "$FailurePrefix failed to launch: Gradle wrapper is unavailable"
    }
    try {
        & $gradleWrapper @Arguments
    } catch {
        throw "$FailurePrefix failed to launch: $($_.Exception.Message)"
    }
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "$FailurePrefix failed with exit code $exitCode"
    }
}

Invoke-GradlePhase -FailurePrefix 'Minecraft bridge preparation' -Arguments @(
    '-p', $avatarProject,
    '--configure-on-demand',
    ':bridge-fabric:jar',
    '--offline',
    '--no-daemon',
    '--max-workers=1'
)

Invoke-GradlePhase -FailurePrefix 'Minecraft component staging' -Arguments @(
    '-p', $avatarProject,
    ':stageMinecraftComponents',
    '--offline',
    '--no-daemon',
    '--max-workers=1'
)
