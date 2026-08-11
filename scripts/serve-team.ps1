$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$projectRoot = Split-Path -Parent $PSScriptRoot
$distPath = Join-Path $projectRoot "dist"
$indexPath = Join-Path $distPath "index.html"
$previewPort = 4175
$previewUrl = "http://127.0.0.1:$previewPort"
$tailscaleCommand = Get-Command "tailscale" -ErrorAction SilentlyContinue
$tailscaleExecutable = if ($tailscaleCommand) { $tailscaleCommand.Source } else { $null }

if (-not $tailscaleExecutable) {
    $programFiles = [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)
    $programFilesX86 = [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFilesX86)
    $fallbackCandidates = @(
        (Join-Path $programFiles "Tailscale\tailscale.exe"),
        (Join-Path $programFilesX86 "Tailscale\tailscale.exe"),
        (Join-Path $env:LOCALAPPDATA "Tailscale\tailscale.exe")
    )
    $tailscaleExecutable = $fallbackCandidates |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
        Select-Object -First 1
}

if (-not $tailscaleExecutable) {
    Write-Error "Tailscale is not installed. On Windows run: winget install --id Tailscale.Tailscale --exact --accept-source-agreements --accept-package-agreements. Reopen PowerShell, sign in, then run: npm run share:team"
}

if (-not (Test-Path -LiteralPath $indexPath -PathType Leaf)) {
    Write-Error "Missing $indexPath. Run npm run build first."
}

$resolvedDist = (Resolve-Path -LiteralPath $distPath).Path
$nodeCommand = Get-Command "node" -ErrorAction SilentlyContinue
$appServerScript = Join-Path $projectRoot "server\app-server.mjs"

if (-not $nodeCommand) {
    Write-Error "The node command was not found. Reopen PowerShell after installing Node.js."
}

if (-not (Test-Path -LiteralPath $appServerScript -PathType Leaf)) {
    Write-Error "Missing $appServerScript. Restore the server folder and retry."
}

if (Get-NetTCPConnection -LocalPort $previewPort -State Listen -ErrorAction SilentlyContinue) {
    Write-Error "Local preview port $previewPort is already in use. Stop that process and retry."
}

Write-Host ""
Write-Host "Sharing the production build through a loopback-only preview:" -ForegroundColor Cyan
Write-Host "  $resolvedDist"
Write-Host "Using: $tailscaleExecutable"
Write-Host "Local target: $previewUrl"
Write-Host ""
Write-Host "Tailscale will print a private HTTPS URL below." -ForegroundColor Green
Write-Host "Open that URL in iPhone Safari or Android Chrome."
Write-Host "Press Ctrl+C to stop. Do not replace Serve with Funnel; Funnel is public." -ForegroundColor Yellow
Write-Host ""

$previewProcess = $null
$serveExitCode = 0
try {
    $previewProcess = Start-Process `
        -FilePath $nodeCommand.Source `
        -ArgumentList @($appServerScript, "--host", "127.0.0.1", "--port", "$previewPort") `
        -WorkingDirectory $projectRoot `
        -WindowStyle Hidden `
        -PassThru

    $previewReady = $false
    for ($attempt = 0; $attempt -lt 40; $attempt += 1) {
        $previewProcess.Refresh()
        if ($previewProcess.HasExited) {
            Write-Error "The local demo server exited before it became ready."
        }
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri $previewUrl -TimeoutSec 1
            if ($response.StatusCode -eq 200) {
                $previewReady = $true
                break
            }
        } catch {
            # The preview may still be starting.
        }
        Start-Sleep -Milliseconds 250
    }

    if (-not $previewReady) {
        Write-Error "The local demo server did not become ready at $previewUrl."
    }

    & $tailscaleExecutable serve $previewUrl
    $serveExitCode = $LASTEXITCODE
} finally {
    if ($previewProcess -and -not $previewProcess.HasExited) {
        Stop-Process -Id $previewProcess.Id -Force -ErrorAction SilentlyContinue
        $previewProcess.WaitForExit()
    }
}

exit $serveExitCode
