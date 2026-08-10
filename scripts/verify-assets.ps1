[CmdletBinding()]
param(
  [string]$ManifestPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$scriptFile = $MyInvocation.MyCommand.Path
if ([string]::IsNullOrWhiteSpace($scriptFile)) {
  throw "Cannot resolve the verification script path."
}
$scriptDirectory = Split-Path -Parent $scriptFile
$repoRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $scriptDirectory))
if ([string]::IsNullOrWhiteSpace($ManifestPath)) {
  $ManifestPath = Join-Path $repoRoot "public/assets-manifest.json"
}
$manifestFile = [System.IO.Path]::GetFullPath($ManifestPath)

if (-not (Test-Path -LiteralPath $manifestFile -PathType Leaf)) {
  throw "Asset manifest does not exist: $manifestFile"
}

$manifest = Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.schemaVersion -ne 1) {
  throw "Unsupported manifest version: $($manifest.schemaVersion)"
}
if ($manifest.integrityAlgorithm -ne "SHA-256") {
  throw "Unsupported integrity algorithm: $($manifest.integrityAlgorithm)"
}

$errors = [System.Collections.Generic.List[string]]::new()
$seenPaths = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
$rootPrefix = $repoRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar

foreach ($asset in $manifest.assets) {
  $relativePath = ([string]$asset.path).TrimStart("/", "\").Replace("/", [System.IO.Path]::DirectorySeparatorChar)
  $fullPath = [System.IO.Path]::GetFullPath((Join-Path $repoRoot (Join-Path "public" $relativePath)))

  if (-not $fullPath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    $errors.Add("[PATH OUTSIDE REPOSITORY] $($asset.path)")
    continue
  }
  if (-not $seenPaths.Add($fullPath)) {
    $errors.Add("[DUPLICATE PATH] $($asset.path)")
    continue
  }
  if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
    $errors.Add("[MISSING] $($asset.path)")
    continue
  }

  $file = Get-Item -LiteralPath $fullPath
  $actualHash = (Get-FileHash -LiteralPath $fullPath -Algorithm SHA256).Hash.ToUpperInvariant()
  $expectedHash = ([string]$asset.sha256).ToUpperInvariant()

  if ($file.Length -ne [long]$asset.bytes) {
    $errors.Add("[SIZE MISMATCH] $($asset.path): expected $($asset.bytes) B, got $($file.Length) B")
    continue
  }
  if ($actualHash -ne $expectedHash) {
    $errors.Add("[HASH MISMATCH] $($asset.path): expected $expectedHash, got $actualHash")
    continue
  }

  Write-Host ("[OK] {0} ({1} B)" -f $asset.path, $file.Length)
}

if ($errors.Count -gt 0) {
  Write-Error ("Asset verification failed:`n" + ($errors -join "`n"))
  exit 1
}

Write-Host ("All {0} offline assets passed verification." -f $manifest.assets.Count)
