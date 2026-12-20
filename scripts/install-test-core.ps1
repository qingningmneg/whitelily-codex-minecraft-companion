[CmdletBinding()]
param(
  [ValidateSet('Install', 'Rollback')]
  [string]$Mode = 'Install',
  [Parameter(Mandatory = $true)][string]$CandidateResourcesRoot,
  [Parameter(Mandatory = $true)][string]$InstalledResourcesRoot,
  [string]$BackupRoot = (Join-Path $env:LOCALAPPDATA 'WhiteLily\updates\core-deployments'),
  [string]$DeploymentDirectory,
  [string]$ExpectedCoreManifestSha256,
  [long]$ExpectedCoreFileCount,
  [long]$ExpectedCoreTotalBytes,
  [switch]$TestCorruptStagingAfterCopy,
  [switch]$TestCorruptPromotedAfterMove,
  [switch]$TestFailAfterStaging,
  [switch]$TestFailureAfterPreviousCoreMove,
  [switch]$TestStagingEvidenceRelocationFailure,
  [switch]$TestRollbackLocalFailedCleanupFailure,
  [switch]$TestRollbackFailureBeforeSwap,
  [switch]$TestRollbackFailureAfterPromotion,
  [switch]$TestInstallRecoveryFailure,
  [switch]$TestInstallLocalOldCleanupFailure,
  [switch]$TestCorruptFinalEvidenceAfterRename,
  [switch]$TestRollbackPartialRestoreStagingFailure,
  [switch]$TestFinalEvidenceQuarantineSetupFailure,
  [switch]$TestExternalPartialCleanupFailure,
  [switch]$TestNestedEvidencePartialCleanupFailure,
  [switch]$TestNestedFinalEvidenceQuarantineFailure
)

$ErrorActionPreference = 'Stop'

if (
  (
    $TestCorruptStagingAfterCopy -or
    $TestCorruptPromotedAfterMove -or
    $TestFailAfterStaging -or
    $TestFailureAfterPreviousCoreMove -or
    $TestStagingEvidenceRelocationFailure -or
    $TestRollbackLocalFailedCleanupFailure -or
    $TestRollbackFailureBeforeSwap -or
    $TestRollbackFailureAfterPromotion -or
    $TestInstallRecoveryFailure -or
    $TestInstallLocalOldCleanupFailure -or
    $TestCorruptFinalEvidenceAfterRename -or
    $TestRollbackPartialRestoreStagingFailure -or
    $TestFinalEvidenceQuarantineSetupFailure -or
    $TestExternalPartialCleanupFailure -or
    $TestNestedEvidencePartialCleanupFailure -or
    $TestNestedFinalEvidenceQuarantineFailure
  ) -and
  $env:WHITELILY_ENABLE_TEST_FAULTS -ne '1'
) {
  throw 'TEST_FAULTS_NOT_ENABLED'
}

$expectedCoreManifestSha256Provided = $PSBoundParameters.ContainsKey('ExpectedCoreManifestSha256')
$expectedCoreFileCountProvided = $PSBoundParameters.ContainsKey('ExpectedCoreFileCount')
$expectedCoreTotalBytesProvided = $PSBoundParameters.ContainsKey('ExpectedCoreTotalBytes')
$expectedCoreManifestArgumentCount = @(
  $expectedCoreManifestSha256Provided,
  $expectedCoreFileCountProvided,
  $expectedCoreTotalBytesProvided
).Where({ $_ }).Count

if ($Mode -eq 'Rollback') {
  if ($expectedCoreManifestArgumentCount -gt 0) {
    throw 'EXPECTED_CORE_MANIFEST_NOT_ALLOWED_FOR_ROLLBACK'
  }
} else {
  if ($expectedCoreManifestArgumentCount -eq 0) {
    throw 'EXPECTED_CORE_MANIFEST_REQUIRED'
  }
  if ($expectedCoreManifestArgumentCount -ne 3) {
    throw 'EXPECTED_CORE_MANIFEST_ARGUMENTS_INCOMPLETE'
  }
  if (
    $ExpectedCoreManifestSha256.Length -ne 64 -or
    -not ($ExpectedCoreManifestSha256 -cmatch '\A[0-9a-f]{64}\z') -or
    $ExpectedCoreFileCount -le 0 -or
    $ExpectedCoreTotalBytes -lt 0
  ) {
    throw 'EXPECTED_CORE_MANIFEST_ARGUMENTS_INVALID'
  }
}

function Get-TrustedAbsolutePath {
  param([Parameter(Mandatory = $true)][string]$Path, [switch]$MustExist)
  if ($Path -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+(?:[\\/]|$))') {
    throw 'DEPLOYMENT_PATH_MUST_BE_ABSOLUTE'
  }
  $fullPath = [IO.Path]::GetFullPath($Path).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
  $root = [IO.Path]::GetPathRoot($fullPath)
  $trimmedRoot = $root.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
  if ([string]::IsNullOrWhiteSpace($fullPath) -or $fullPath.Equals($trimmedRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'DEPLOYMENT_ROOT_PATH_REFUSED'
  }
  $cursor = $root
  $segments = $fullPath.Substring($root.Length).Split(@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar), [StringSplitOptions]::RemoveEmptyEntries)
  foreach ($segment in $segments) {
    $cursor = [IO.Path]::Combine($cursor, $segment)
    $item = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
    if ($null -ne $item) {
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'DEPLOYMENT_REPARSE_POINT_REFUSED'
      }
    }
  }
  if ($MustExist -and -not (Test-Path -LiteralPath $fullPath -PathType Container)) {
    throw 'DEPLOYMENT_DIRECTORY_MISSING'
  }
  return $fullPath
}

function Assert-ContainedPath {
  param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][string]$Root)
  $fullPath = [IO.Path]::GetFullPath($Path)
  $fullRoot = [IO.Path]::GetFullPath($Root).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
  if (-not $fullPath.StartsWith($fullRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'DEPLOYMENT_PATH_ESCAPE_REFUSED'
  }
  return $fullPath
}

function Assert-OrdinaryDirectory {
  param([Parameter(Mandatory = $true)][string]$Path)
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw 'DEPLOYMENT_DIRECTORY_INVALID'
  }
}

function Assert-OrdinaryFile {
  param([Parameter(Mandatory = $true)][string]$Path)
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw 'DEPLOYMENT_REPARSE_POINT_REFUSED'
  }
}

function Get-Sha256Hex {
  param([Parameter(Mandatory = $true)][string]$LiteralPath)
  $hash = [Security.Cryptography.SHA256]::Create()
  try {
    $stream = [IO.File]::Open($LiteralPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try { return ([BitConverter]::ToString($hash.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose() }
  } finally { $hash.Dispose() }
}

function Get-CoreManifest {
  param([Parameter(Mandatory = $true)][string]$Root)
  Assert-OrdinaryDirectory $Root
  $queue = [Collections.Generic.Queue[string]]::new()
  $files = [Collections.Generic.List[object]]::new()
  $queue.Enqueue($Root)
  while ($queue.Count -gt 0) {
    $directory = $queue.Dequeue()
    Assert-OrdinaryDirectory $directory
    foreach ($item in @(Get-ChildItem -LiteralPath $directory -Force)) {
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'DEPLOYMENT_REPARSE_POINT_REFUSED' }
      $fullPath = Assert-ContainedPath $item.FullName $Root
      if ($item.PSIsContainer) {
        $queue.Enqueue($fullPath)
      } else {
        $relative = $fullPath.Substring($Root.Length).TrimStart([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar).Replace('\', '/')
        $files.Add([pscustomobject]@{ relative = $relative; bytes = [long]$item.Length; sha256 = Get-Sha256Hex $fullPath })
      }
    }
  }
  $files.Sort([Comparison[object]]{
    param($left, $right)
    return [StringComparer]::Ordinal.Compare([string]$left.relative, [string]$right.relative)
  })
  return @($files)
}

function Get-ManifestDigest {
  param([Parameter(Mandatory = $true)][object[]]$Manifest)
  $text = (($Manifest | ForEach-Object { "$($_.relative)|$($_.bytes)|$($_.sha256)" }) -join "`n") + "`n"
  $bytes = [Text.Encoding]::UTF8.GetBytes($text)
  $hash = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant() }
  finally { $hash.Dispose() }
}

function Get-CoreManifestTotalBytes {
  param([Parameter(Mandatory = $true)][object[]]$Manifest)
  [long]$totalBytes = 0
  foreach ($file in $Manifest) {
    try { [long]$fileBytes = $file.bytes }
    catch { throw 'CORE_MANIFEST_TOTAL_BYTES_OUT_OF_RANGE' }
    if ($fileBytes -lt 0 -or $totalBytes -gt ([long]::MaxValue - $fileBytes)) {
      throw 'CORE_MANIFEST_TOTAL_BYTES_OUT_OF_RANGE'
    }
    $totalBytes += $fileBytes
  }
  return $totalBytes
}

function Assert-MatchingManifest {
  param([Parameter(Mandatory = $true)][object[]]$Expected, [Parameter(Mandatory = $true)][object[]]$Actual)
  if ($Expected.Count -ne $Actual.Count) { throw 'CORE_PAYLOAD_HASH_OR_SHAPE_MISMATCH' }
  for ($index = 0; $index -lt $Expected.Count; $index += 1) {
    if (
      -not [StringComparer]::Ordinal.Equals([string]$Expected[$index].relative, [string]$Actual[$index].relative) -or
      [long]$Expected[$index].bytes -ne [long]$Actual[$index].bytes -or
      -not [StringComparer]::Ordinal.Equals([string]$Expected[$index].sha256, [string]$Actual[$index].sha256)
    ) { throw 'CORE_PAYLOAD_HASH_OR_SHAPE_MISMATCH' }
  }
}

function Assert-TargetWhiteLilyStopped {
  param([Parameter(Mandatory = $true)][string]$InstalledResources)
  $programRoot = [IO.Directory]::GetParent($InstalledResources).FullName
  try { $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'WhiteLily.exe'") }
  catch { throw 'TARGET_PROCESS_CHECK_FAILED' }
  foreach ($process in $processes) {
    if ([string]::IsNullOrWhiteSpace([string]$process.ExecutablePath)) { continue }
    try { $executable = [IO.Path]::GetFullPath([string]$process.ExecutablePath) } catch { continue }
    if ($executable.StartsWith($programRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
      throw 'TARGET_WHITELILY_RUNNING'
    }
  }
}

function New-UniquePath {
  param([Parameter(Mandatory = $true)][string]$Parent, [Parameter(Mandatory = $true)][string]$Prefix)
  $path = Join-Path $Parent ($Prefix + '-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ') + '-' + [Guid]::NewGuid().ToString('N'))
  [void](Assert-ContainedPath $path $Parent)
  if (Test-Path -LiteralPath $path) { throw 'DEPLOYMENT_UNIQUE_PATH_COLLISION' }
  return $path
}

function New-UniqueDirectory {
  param([Parameter(Mandatory = $true)][string]$Parent, [Parameter(Mandatory = $true)][string]$Prefix)
  $path = New-UniquePath $Parent $Prefix
  [IO.Directory]::CreateDirectory($path) | Out-Null
  Assert-OrdinaryDirectory $path
  return $path
}

function Copy-ManifestToStaging {
  param([Parameter(Mandatory = $true)][object[]]$Manifest, [Parameter(Mandatory = $true)][string]$SourceRoot, [Parameter(Mandatory = $true)][string]$StagingRoot)
  foreach ($file in $Manifest) {
    $source = Assert-ContainedPath (Join-Path $SourceRoot $file.relative.Replace('/', '\')) $SourceRoot
    $target = Assert-ContainedPath (Join-Path $StagingRoot $file.relative.Replace('/', '\')) $StagingRoot
    $parent = [IO.Directory]::GetParent($target).FullName
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    [IO.File]::Copy($source, $target, $false)
  }
}

function Remove-OrdinaryDirectoryTree {
  param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][string]$TrustedParent)
  $trustedPath = Assert-ContainedPath $Path $TrustedParent
  Assert-OrdinaryDirectory $trustedPath
  foreach ($item in @(Get-ChildItem -LiteralPath $trustedPath -Force)) {
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'DEPLOYMENT_REPARSE_POINT_REFUSED' }
    $itemPath = Assert-ContainedPath $item.FullName $trustedPath
    if ($item.PSIsContainer) {
      Remove-OrdinaryDirectoryTree $itemPath $trustedPath
    } else {
      Assert-OrdinaryFile $itemPath
      [IO.File]::Delete($itemPath)
    }
  }
  [IO.Directory]::Delete($trustedPath, $false)
}

function New-PathEvidenceException {
  param(
    [Parameter(Mandatory = $true)][string]$Message,
    [Parameter(Mandatory = $true)][Exception]$InnerException,
    [Parameter(Mandatory = $true)][ValidateSet('retained_unverified_evidence', 'retained_partial')][string]$EvidenceKey,
    [Parameter(Mandatory = $true)][string]$EvidencePath
  )
  $failure = [InvalidOperationException]::new($Message, $InnerException)
  $failure.Data[$EvidenceKey] = $EvidencePath
  return $failure
}

function Copy-VerifiedDirectoryToEvidence {
  param(
    [Parameter(Mandatory = $true)][object[]]$Manifest,
    [Parameter(Mandatory = $true)][string]$SourceRoot,
    [Parameter(Mandatory = $true)][string]$EvidenceParent,
    [Parameter(Mandatory = $true)][string]$FinalPath
  )
  [void](Assert-ContainedPath $FinalPath $EvidenceParent)
  if (Test-Path -LiteralPath $FinalPath) { throw 'DEPLOYMENT_EVIDENCE_ALREADY_EXISTS' }
  $partial = New-UniqueDirectory $EvidenceParent (([IO.Path]::GetFileName($FinalPath)) + '-partial')
  $finalNamed = $false
  $injectNestedEvidencePartialCleanupFailure = (
    $TestNestedEvidencePartialCleanupFailure -and
    $Mode -eq 'Install' -and
    @('retained-staging', 'failed-core') -contains [IO.Path]::GetFileName($FinalPath)
  )
  $injectNestedFinalEvidenceQuarantineFailure = (
    $TestNestedFinalEvidenceQuarantineFailure -and
    $Mode -eq 'Install' -and
    @('retained-staging', 'failed-core') -contains [IO.Path]::GetFileName($FinalPath)
  )
  try {
    Copy-ManifestToStaging $Manifest $SourceRoot $partial
    $partialManifest = @(Get-CoreManifest $partial)
    Assert-MatchingManifest $Manifest $partialManifest
    if ($TestExternalPartialCleanupFailure) {
      throw 'TEST_INJECTED_EXTERNAL_PARTIAL_COPY_FAILURE'
    }
    if ($injectNestedEvidencePartialCleanupFailure) {
      throw 'TEST_INJECTED_NESTED_EVIDENCE_PARTIAL_COPY_FAILURE'
    }
    [IO.Directory]::Move($partial, $FinalPath)
    $finalNamed = $true
    if ($TestCorruptFinalEvidenceAfterRename -or $injectNestedFinalEvidenceQuarantineFailure) {
      [IO.File]::WriteAllText((Join-Path $FinalPath 'unhashed-test-payload.txt'), "unhashed-test-payload`n", [Text.UTF8Encoding]::new($false))
    }
    $finalManifest = @(Get-CoreManifest $FinalPath)
    Assert-MatchingManifest $Manifest $finalManifest
    return $FinalPath
  } catch {
    $copyFailure = $_
    $retainedUnverifiedEvidence = $null
    if ($finalNamed -and (Test-Path -LiteralPath $FinalPath)) {
      try {
        if ($TestFinalEvidenceQuarantineSetupFailure) {
          throw 'TEST_INJECTED_FINAL_EVIDENCE_QUARANTINE_SETUP_FAILURE'
        }
        if ($injectNestedFinalEvidenceQuarantineFailure) {
          throw 'TEST_INJECTED_NESTED_FINAL_EVIDENCE_QUARANTINE_SETUP_FAILURE'
        }
        $retainedUnverifiedEvidence = New-UniquePath $EvidenceParent (([IO.Path]::GetFileName($FinalPath)) + '-unverified')
        [IO.Directory]::Move($FinalPath, $retainedUnverifiedEvidence)
      }
      catch {
        $message = "$($copyFailure.Exception.Message) FINAL_EVIDENCE_QUARANTINE_FAILED retained_unverified_evidence=$FinalPath quarantine_failure=$($_.Exception.Message)"
        throw (New-PathEvidenceException $message $copyFailure.Exception 'retained_unverified_evidence' $FinalPath)
      }
    }
    if (Test-Path -LiteralPath $partial) {
      try {
        if ($TestExternalPartialCleanupFailure) {
          throw 'TEST_INJECTED_EXTERNAL_PARTIAL_CLEANUP_FAILURE'
        }
        if ($injectNestedEvidencePartialCleanupFailure) {
          throw 'TEST_INJECTED_NESTED_EVIDENCE_PARTIAL_CLEANUP_FAILURE'
        }
        Remove-OrdinaryDirectoryTree $partial $EvidenceParent
      }
      catch {
        $message = "$($copyFailure.Exception.Message) EXTERNAL_PARTIAL_CLEANUP_FAILED retained_partial=$partial cleanup_failure=$($_.Exception.Message)"
        throw (New-PathEvidenceException $message $copyFailure.Exception 'retained_partial' $partial)
      }
    }
    if ($null -ne $retainedUnverifiedEvidence) {
      $message = "$($copyFailure.Exception.Message) retained_unverified_evidence=$retainedUnverifiedEvidence"
      throw (New-PathEvidenceException $message $copyFailure.Exception 'retained_unverified_evidence' $retainedUnverifiedEvidence)
    }
    throw $copyFailure
  }
}

function Write-Evidence {
  param([Parameter(Mandatory = $true)][string]$ModeValue, [Parameter(Mandatory = $true)][string]$InstalledCore, [Parameter(Mandatory = $true)][string]$Deployment, [Parameter(Mandatory = $true)][object[]]$Manifest, [Parameter(Mandatory = $true)][string]$CandidateShell, [Parameter(Mandatory = $true)][string]$InstalledShell)
  Write-Output "mode=$ModeValue"
  Write-Output "installed_core_path=$InstalledCore"
  Write-Output "external_deployment_directory=$Deployment"
  Write-Output "verified_file_count=$($Manifest.Count)"
  Write-Output "verified_bytes=$(Get-CoreManifestTotalBytes $Manifest)"
  Write-Output "candidate_shell_sha256=$CandidateShell"
  Write-Output "installed_shell_sha256=$InstalledShell"
  Write-Output "core_manifest_sha256=$(Get-ManifestDigest $Manifest)"
}

function Write-NestedFailurePathEvidence {
  param([Parameter(Mandatory = $true)][object]$Failure)
  foreach ($key in @('retained_unverified_evidence', 'retained_partial')) {
    $value = $Failure.Exception.Data[$key]
    if ($null -ne $value) {
      Write-Output "$key=$([string]$value)"
    }
  }
}

$candidateRoot = Get-TrustedAbsolutePath -Path $CandidateResourcesRoot -MustExist
$installedRoot = Get-TrustedAbsolutePath -Path $InstalledResourcesRoot -MustExist
$backupRoot = Get-TrustedAbsolutePath -Path $BackupRoot
$programRoot = [IO.Directory]::GetParent($installedRoot).FullName
if (
  $backupRoot.Equals($programRoot, [StringComparison]::OrdinalIgnoreCase) -or
  $backupRoot.StartsWith($programRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
) {
  throw 'DEPLOYMENT_BACKUP_INSIDE_PROGRAM_TREE_REFUSED'
}
$candidateAsar = Assert-ContainedPath (Join-Path $candidateRoot 'app.asar') $candidateRoot
$installedAsar = Assert-ContainedPath (Join-Path $installedRoot 'app.asar') $installedRoot
if (-not (Test-Path -LiteralPath $candidateAsar -PathType Leaf) -or -not (Test-Path -LiteralPath $installedAsar -PathType Leaf)) {
  throw 'DESKTOP_SHELL_REQUIRED'
}
Assert-OrdinaryFile $candidateAsar
Assert-OrdinaryFile $installedAsar
$candidateShell = Get-Sha256Hex $candidateAsar
$installedShell = Get-Sha256Hex $installedAsar
if ((Get-Item -LiteralPath $candidateAsar).Length -ne (Get-Item -LiteralPath $installedAsar).Length -or -not [StringComparer]::Ordinal.Equals($candidateShell, $installedShell)) {
  throw 'DESKTOP_SHELL_MISMATCH_FULL_INSTALL_REQUIRED: install the complete candidate desktop package.'
}
Assert-TargetWhiteLilyStopped -InstalledResources $installedRoot
$candidateCore = Assert-ContainedPath (Join-Path $candidateRoot 'core') $candidateRoot
$installedCore = Assert-ContainedPath (Join-Path $installedRoot 'core') $installedRoot
$candidateManifest = @(Get-CoreManifest $candidateCore)
if ($candidateManifest.Count -eq 0) { throw 'CORE_PAYLOAD_EMPTY' }
if ($Mode -eq 'Install') {
  $candidateManifestSha256 = Get-ManifestDigest $candidateManifest
  $candidateFileCount = [long]$candidateManifest.Count
  $candidateTotalBytes = Get-CoreManifestTotalBytes $candidateManifest
  if (
    -not [StringComparer]::Ordinal.Equals($ExpectedCoreManifestSha256, $candidateManifestSha256) -or
    $ExpectedCoreFileCount -ne $candidateFileCount -or
    $ExpectedCoreTotalBytes -ne $candidateTotalBytes
  ) {
    throw 'EXPECTED_CORE_MANIFEST_MISMATCH'
  }
}
Assert-OrdinaryDirectory $installedCore
$installedManifest = @(Get-CoreManifest $installedCore)
if (-not (Test-Path -LiteralPath $backupRoot)) { [IO.Directory]::CreateDirectory($backupRoot) | Out-Null }
Assert-OrdinaryDirectory $backupRoot

if ($Mode -eq 'Rollback') {
  $deployment = Get-TrustedAbsolutePath -Path $DeploymentDirectory -MustExist
  [void](Assert-ContainedPath $deployment $backupRoot)
  $previousCore = Assert-ContainedPath (Join-Path $deployment 'previous-core') $deployment
  $failedCore = Assert-ContainedPath (Join-Path $deployment 'failed-core') $deployment
  $previousManifest = @(Get-CoreManifest $previousCore)
  if (Test-Path -LiteralPath $failedCore) { throw 'ROLLBACK_FAILURE_EVIDENCE_ALREADY_EXISTS' }
  $restoreStaging = $null
  $localFailed = $null
  $rollbackResidue = $null
  $failedEvidenceVerified = $false
  $rollbackPromotionVerified = $false
  try {
    [void](Copy-VerifiedDirectoryToEvidence $installedManifest $installedCore $deployment $failedCore)
    $failedEvidenceVerified = $true
    $restoreStaging = New-UniqueDirectory $installedRoot 'core-restore-staging'
    Copy-ManifestToStaging $previousManifest $previousCore $restoreStaging
    if ($TestRollbackPartialRestoreStagingFailure) {
      $testPartialManifest = @(Get-CoreManifest $restoreStaging)
      $testPartialFile = Assert-ContainedPath (Join-Path $restoreStaging $testPartialManifest[0].relative.Replace('/', '\')) $restoreStaging
      [IO.File]::Delete($testPartialFile)
      throw 'TEST_INJECTED_ROLLBACK_PARTIAL_RESTORE_STAGING_FAILURE'
    }
    $stagedRestore = @(Get-CoreManifest $restoreStaging)
    Assert-MatchingManifest $previousManifest $stagedRestore
    if ($TestRollbackFailureBeforeSwap) {
      throw 'TEST_INJECTED_ROLLBACK_FAILURE_BEFORE_SWAP'
    }
    $localFailed = New-UniquePath $installedRoot 'core-failed-local'
    [IO.Directory]::Move($installedCore, $localFailed)
    [IO.Directory]::Move($restoreStaging, $installedCore)
    if ($TestRollbackFailureAfterPromotion) {
      throw 'TEST_INJECTED_ROLLBACK_FAILURE_AFTER_PROMOTION'
    }
    $restored = @(Get-CoreManifest $installedCore)
    Assert-MatchingManifest $previousManifest $restored
    $rollbackPromotionVerified = $true
    if ($TestRollbackLocalFailedCleanupFailure) {
      $testCleanupManifest = @(Get-CoreManifest $localFailed)
      $testCleanupFile = Assert-ContainedPath (Join-Path $localFailed $testCleanupManifest[0].relative.Replace('/', '\')) $localFailed
      [IO.File]::Delete($testCleanupFile)
      throw 'TEST_INJECTED_ROLLBACK_LOCAL_FAILED_CLEANUP_FAILURE'
    }
    Remove-OrdinaryDirectoryTree $localFailed $installedRoot
    Write-Evidence 'rollback' $installedCore $deployment $restored $candidateShell $installedShell
  } catch {
    $rollbackFailure = $_
    Write-NestedFailurePathEvidence $rollbackFailure
    $recoveryFailure = $null
    $recoveryStatus = 'not_needed'
    $localCleanupFailure = $null
    if ($rollbackPromotionVerified) {
      $recoveryStatus = 'verified_active_retained'
    } elseif ($null -ne $localFailed -and (Test-Path -LiteralPath $localFailed)) {
      try {
        if (Test-Path -LiteralPath $installedCore) {
          $rollbackResidue = if ($null -ne $restoreStaging -and -not (Test-Path -LiteralPath $restoreStaging)) {
            $restoreStaging
          } else {
            New-UniquePath $installedRoot 'core-restore-residue'
          }
          [IO.Directory]::Move($installedCore, $rollbackResidue)
        }
        [IO.Directory]::Move($localFailed, $installedCore)
        $recoveredManifest = @(Get-CoreManifest $installedCore)
        Assert-MatchingManifest $installedManifest $recoveredManifest
        $recoveryStatus = 'restored'
      } catch {
        $recoveryFailure = $_
        $recoveryStatus = 'failed'
      }
    } else {
      try {
        $unchangedManifest = @(Get-CoreManifest $installedCore)
        Assert-MatchingManifest $installedManifest $unchangedManifest
        $recoveryStatus = 'active_unchanged'
      } catch {
        $recoveryFailure = $_
        $recoveryStatus = 'failed'
      }
    }
    if ($null -eq $recoveryFailure -and -not $rollbackPromotionVerified) {
      $duplicateRestore = if ($null -ne $rollbackResidue -and (Test-Path -LiteralPath $rollbackResidue)) {
        $rollbackResidue
      } elseif ($null -ne $restoreStaging -and (Test-Path -LiteralPath $restoreStaging)) {
        $restoreStaging
      } else {
        $null
      }
      if ($null -ne $duplicateRestore) {
        try {
          Remove-OrdinaryDirectoryTree $duplicateRestore $installedRoot
        } catch {
          $localCleanupFailure = $_
        }
      }
    }
    $reportedRestoreStaging = if ($null -ne $rollbackResidue -and (Test-Path -LiteralPath $rollbackResidue)) {
      $rollbackResidue
    } elseif ($null -ne $restoreStaging -and (Test-Path -LiteralPath $restoreStaging)) {
      $restoreStaging
    } else {
      'none'
    }
    $reportedLocalFailed = if ($null -ne $localFailed -and (Test-Path -LiteralPath $localFailed)) { $localFailed } else { 'none' }
    $reportedFailed = if ($failedEvidenceVerified -and (Test-Path -LiteralPath $failedCore)) { $failedCore } else { 'none' }
    Write-Output "recovery_status=$recoveryStatus"
    Write-Output "retained_restore_staging=$reportedRestoreStaging"
    Write-Output "retained_local_failed=$reportedLocalFailed"
    Write-Output "retained_previous=$previousCore"
    Write-Output "retained_failed=$reportedFailed"
    Write-Output "installed_core_path=$installedCore"
    if ($null -ne $recoveryFailure) {
      throw "ROLLBACK_RECOVERY_FAILED original_failure=$($rollbackFailure.Exception.Message) recovery_failure=$($recoveryFailure.Exception.Message) retained_restore_staging=$reportedRestoreStaging retained_local_failed=$reportedLocalFailed retained_previous=$previousCore retained_failed=$reportedFailed installed_core_path=$installedCore"
    }
    if ($null -ne $localCleanupFailure) {
      throw "ROLLBACK_LOCAL_CLEANUP_FAILED original_failure=$($rollbackFailure.Exception.Message) local_cleanup_failure=$($localCleanupFailure.Exception.Message) recovery_status=$recoveryStatus retained_restore_staging=$reportedRestoreStaging retained_local_failed=$reportedLocalFailed retained_previous=$previousCore retained_failed=$reportedFailed installed_core_path=$installedCore"
    }
    throw "ROLLBACK_FAILED original_failure=$($rollbackFailure.Exception.Message) recovery_status=$recoveryStatus retained_restore_staging=$reportedRestoreStaging retained_local_failed=$reportedLocalFailed retained_previous=$previousCore retained_failed=$reportedFailed installed_core_path=$installedCore"
  }
  exit 0
}

$deployment = New-UniqueDirectory $backupRoot 'core-deployment'
$previousCore = Assert-ContainedPath (Join-Path $deployment 'previous-core') $deployment
$failedCore = Assert-ContainedPath (Join-Path $deployment 'failed-core') $deployment
$staging = $null
$localOld = $null
$promotionVerified = $false
$previousEvidenceVerified = $false
$failedEvidenceVerified = $false
try {
  [void](Copy-VerifiedDirectoryToEvidence $installedManifest $installedCore $deployment $previousCore)
  $previousEvidenceVerified = $true
  $staging = New-UniqueDirectory $installedRoot 'core-staging'
  Copy-ManifestToStaging $candidateManifest $candidateCore $staging
  if ($TestCorruptStagingAfterCopy) {
    [IO.File]::WriteAllText((Join-Path $staging 'unhashed-test-payload.txt'), "unhashed-test-payload`n", [Text.UTF8Encoding]::new($false))
  }
  $stagedManifest = @(Get-CoreManifest $staging)
  Assert-MatchingManifest $candidateManifest $stagedManifest
  if ($TestFailAfterStaging) { throw 'TEST_INJECTED_FAILURE_AFTER_STAGING' }
  $localOld = New-UniquePath $installedRoot 'core-previous-local'
  [IO.Directory]::Move($installedCore, $localOld)
  if ($TestFailureAfterPreviousCoreMove) {
    throw 'TEST_INJECTED_FAILURE_AFTER_LOCAL_OLD_MOVE'
  }
  [IO.Directory]::Move($staging, $installedCore)
  if ($TestCorruptPromotedAfterMove) {
    [IO.File]::WriteAllText((Join-Path $installedCore 'unhashed-test-payload.txt'), "unhashed-test-payload`n", [Text.UTF8Encoding]::new($false))
  }
  $activeManifest = @(Get-CoreManifest $installedCore)
  Assert-MatchingManifest $candidateManifest $activeManifest
  $promotionVerified = $true
  if ($TestInstallLocalOldCleanupFailure) {
    $testCleanupManifest = @(Get-CoreManifest $localOld)
    $testCleanupFile = Assert-ContainedPath (Join-Path $localOld $testCleanupManifest[0].relative.Replace('/', '\')) $localOld
    [IO.File]::Delete($testCleanupFile)
    throw 'TEST_INJECTED_INSTALL_LOCAL_OLD_CLEANUP_FAILURE'
  }
  Remove-OrdinaryDirectoryTree $localOld $installedRoot
  Write-Evidence 'install' $installedCore $deployment $activeManifest $candidateShell $installedShell
} catch {
  $failure = $_
  Write-NestedFailurePathEvidence $failure
  $localFailed = $null
  $recoveryFailure = $null
  $recoveryStatus = 'not_needed'
  if (-not $promotionVerified -and $null -ne $localOld -and (Test-Path -LiteralPath $localOld)) {
    try {
      if ($TestInstallRecoveryFailure) {
        throw 'TEST_INJECTED_INSTALL_RECOVERY_FAILURE'
      }
      if (Test-Path -LiteralPath $installedCore) {
        $localFailed = New-UniquePath $installedRoot 'core-failed-local'
        [IO.Directory]::Move($installedCore, $localFailed)
      }
      [IO.Directory]::Move($localOld, $installedCore)
      $recoveredManifest = @(Get-CoreManifest $installedCore)
      Assert-MatchingManifest $installedManifest $recoveredManifest
      $recoveryStatus = 'restored'
    } catch {
      $recoveryFailure = $_
      $recoveryStatus = 'failed'
    }
  } elseif ($promotionVerified) {
    $recoveryStatus = 'verified_active_retained'
  }
  $retainedStaging = $null
  $retainedFailed = if ($null -ne $localFailed) { $localFailed } else { $null }
  $evidenceRelocationFailure = $null
  $evidenceRelocationStatus = 'not_needed'
  if ($null -eq $recoveryFailure -and $null -ne $staging -and (Test-Path -LiteralPath $staging)) {
    $retainedStaging = Assert-ContainedPath (Join-Path $deployment 'retained-staging') $deployment
    try {
      if ($TestStagingEvidenceRelocationFailure) {
        throw 'TEST_INJECTED_STAGING_EVIDENCE_RELOCATION_FAILURE'
      }
      $stagingManifest = @(Get-CoreManifest $staging)
      [void](Copy-VerifiedDirectoryToEvidence $stagingManifest $staging $deployment $retainedStaging)
      Remove-OrdinaryDirectoryTree $staging $installedRoot
      $evidenceRelocationStatus = 'retained_external'
    } catch {
      $evidenceRelocationFailure = $_
      $evidenceRelocationStatus = 'failed'
      $retainedStaging = $staging
    }
  }
  if ($null -eq $recoveryFailure -and $null -eq $evidenceRelocationFailure -and $null -ne $localFailed -and (Test-Path -LiteralPath $localFailed)) {
    try {
      $failedManifest = @(Get-CoreManifest $localFailed)
      [void](Copy-VerifiedDirectoryToEvidence $failedManifest $localFailed $deployment $failedCore)
      $failedEvidenceVerified = $true
      Remove-OrdinaryDirectoryTree $localFailed $installedRoot
      $retainedFailed = $failedCore
      $evidenceRelocationStatus = 'retained_external'
    } catch {
      $evidenceRelocationFailure = $_
      $evidenceRelocationStatus = 'failed'
      $retainedFailed = $localFailed
    }
  }
  if ($null -ne $evidenceRelocationFailure) {
    Write-NestedFailurePathEvidence $evidenceRelocationFailure
  }
  $reportedStaging = if ($null -ne $retainedStaging -and (Test-Path -LiteralPath $retainedStaging)) { $retainedStaging } elseif ($null -ne $staging -and (Test-Path -LiteralPath $staging)) { $staging } else { 'none' }
  $reportedLocalOld = if ($null -ne $localOld -and (Test-Path -LiteralPath $localOld)) { $localOld } else { 'none' }
  $reportedLocalFailed = if ($null -ne $localFailed -and (Test-Path -LiteralPath $localFailed)) { $localFailed } else { 'none' }
  $reportedPrevious = if ($previousEvidenceVerified -and (Test-Path -LiteralPath $previousCore)) { $previousCore } else { 'none' }
  $reportedFailed = if ($null -ne $retainedFailed -and (Test-Path -LiteralPath $retainedFailed)) { $retainedFailed } elseif ($failedEvidenceVerified -and (Test-Path -LiteralPath $failedCore)) { $failedCore } else { 'none' }
  Write-Output "evidence_relocation_status=$evidenceRelocationStatus"
  Write-Output "recovery_status=$recoveryStatus"
  Write-Output "retained_staging=$reportedStaging"
  Write-Output "retained_local_old=$reportedLocalOld"
  Write-Output "retained_local_failed=$reportedLocalFailed"
  Write-Output "retained_deployment=$deployment"
  Write-Output "retained_previous=$reportedPrevious"
  Write-Output "retained_failed=$reportedFailed"
  Write-Output "installed_core_path=$installedCore"
  if ($null -ne $recoveryFailure) {
    $relocationMessage = if ($null -eq $evidenceRelocationFailure) { 'none' } else { $evidenceRelocationFailure.Exception.Message }
    throw "DEPLOYMENT_RECOVERY_FAILED original_failure=$($failure.Exception.Message) evidence_relocation_failure=$relocationMessage recovery_failure=$($recoveryFailure.Exception.Message) retained_staging=$reportedStaging retained_local_old=$reportedLocalOld retained_local_failed=$reportedLocalFailed retained_deployment=$deployment retained_previous=$reportedPrevious retained_failed=$reportedFailed installed_core_path=$installedCore"
  }
  if ($null -ne $evidenceRelocationFailure) {
    throw "$($failure.Exception.Message) DEPLOYMENT_EVIDENCE_RELOCATION_FAILED evidence_relocation_failure=$($evidenceRelocationFailure.Exception.Message) recovery_status=$recoveryStatus retained_staging=$reportedStaging retained_local_old=$reportedLocalOld retained_local_failed=$reportedLocalFailed retained_deployment=$deployment retained_previous=$reportedPrevious retained_failed=$reportedFailed installed_core_path=$installedCore"
  }
  throw "$($failure.Exception.Message) recovery_status=$recoveryStatus retained_staging=$reportedStaging retained_local_old=$reportedLocalOld retained_local_failed=$reportedLocalFailed retained_deployment=$deployment retained_previous=$reportedPrevious retained_failed=$reportedFailed installed_core_path=$installedCore"
}
