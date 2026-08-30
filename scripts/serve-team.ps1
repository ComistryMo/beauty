$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot "tailscale-json.ps1")

$projectRoot = Split-Path -Parent $PSScriptRoot
$distPath = Join-Path $projectRoot "dist"
$indexPath = Join-Path $distPath "index.html"
$previewPort = 4175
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

try {
    $tailscaleStatus = Invoke-TailscaleUtf8Json `
        -Executable $tailscaleExecutable `
        -Arguments "status --json" `
        -Operation "status"
} catch {
    Write-Error "Tailscale status could not be read. Open the Tailscale app, sign in, switch it to Connected, and retry. Detail: $($_.Exception.Message)"
}
if ([string]$tailscaleStatus.BackendState -ne "Running") {
    Write-Error "Tailscale backend is '$($tailscaleStatus.BackendState)', not Running. Reconnect Tailscale and retry."
}
$tailscalePeers = @(Get-TailscalePeers -Status $tailscaleStatus)
$onlinePeers = @($tailscalePeers | Where-Object { $_.Online -eq $true })
$offlinePeers = @($tailscalePeers | Where-Object { $_.Online -ne $true })
Write-Host "Tailscale peers: $($onlinePeers.Count) online, $($offlinePeers.Count) offline." -ForegroundColor Cyan
if ($onlinePeers.Count -eq 0) {
    Write-Warning "Tailscale did not report an online teammate device right now. The HTTPS page can still start; ask teammates to confirm that their Tailscale app shows Connected before opening it."
}
foreach ($peer in $offlinePeers) {
    $peerName = if ($peer.DNSName) { ([string]$peer.DNSName).TrimEnd('.') } else { [string]$peer.HostName }
    Write-Host "  Offline: $peerName" -ForegroundColor Yellow
}

while ($previewPort -le 4185 -and (Get-NetTCPConnection -LocalPort $previewPort -State Listen -ErrorAction SilentlyContinue)) {
    $previewPort += 1
}
if ($previewPort -gt 4185) {
    Write-Error "No free local preview port was found in 4175-4185. Stop an old project preview and retry."
}
$previewUrl = "http://127.0.0.1:$previewPort"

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
$resetProjectServe = $false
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
            $response = Invoke-RestMethod -Uri "$previewUrl/api/health" -TimeoutSec 2
            if ($response.ok -eq $true) {
                $previewReady = $true
                Write-Host "Health check passed: vision $($response.checks.visionAssets), compressed vision $($response.checks.compressedVisionAssets), fixed speech $($response.checks.fixedSpeechAssets)." -ForegroundColor Green
                break
            }
        } catch {
            # The preview may still be starting.
        }
        Start-Sleep -Milliseconds 250
    }

    if (-not $previewReady) {
        Write-Error "The local demo server or its required vision/speech assets did not become ready at $previewUrl."
    }

    # A previous Ctrl+C or terminal close can leave this project's foreground
    # Serve config active even after its local Node process has gone away.
    # Only reset a config whose sole root proxy points at our reserved local
    # preview port range; never overwrite an unrelated Tailscale service.
    try {
        $serveStatus = Invoke-TailscaleUtf8Json `
            -Executable $tailscaleExecutable `
            -Arguments "serve status --json" `
            -Operation "Serve status"
        if ($null -ne $serveStatus) {
            $proxies = @()
            $foregroundRoot = $serveStatus.PSObject.Properties["Foreground"]
            foreach ($foreground in @($(if ($foregroundRoot) { $foregroundRoot.Value.PSObject.Properties.Value }))) {
                $webRoot = $foreground.PSObject.Properties["Web"]
                foreach ($site in @($(if ($webRoot) { $webRoot.Value.PSObject.Properties.Value }))) {
                    foreach ($handler in @($site.Handlers.PSObject.Properties)) {
                        if ($handler.Name -eq "/" -and $handler.Value.Proxy) {
                            $proxies += [string]$handler.Value.Proxy
                        }
                    }
                }
            }
            $projectServe = $proxies.Count -gt 0 -and
                @($proxies | Where-Object { $_ -notmatch '^http://127\.0\.0\.1:41(?:7[5-9]|8[0-5])$' }).Count -eq 0
            if ($projectServe) {
                Write-Host "Replacing the stale project Tailscale Serve mapping." -ForegroundColor Yellow
                & $tailscaleExecutable serve reset
                if ($LASTEXITCODE -ne 0) { Write-Error "Could not reset the stale project Serve mapping." }
                $resetProjectServe = $true
            } elseif ($proxies.Count -gt 0) {
                Write-Error "Tailscale Serve is already used by another local service. It was not modified. Run 'tailscale serve status' and decide how to proceed."
            }
        }
    } catch {
        Write-Error "Could not safely inspect the existing Tailscale Serve configuration. It was not modified. Detail: $($_.Exception.Message)"
    }

    & $tailscaleExecutable serve $previewUrl
    $serveExitCode = $LASTEXITCODE
} finally {
    if ($resetProjectServe) {
        & $tailscaleExecutable serve reset 2>$null | Out-Null
    }
    if ($previewProcess -and -not $previewProcess.HasExited) {
        Stop-Process -Id $previewProcess.Id -Force -ErrorAction SilentlyContinue
        $previewProcess.WaitForExit()
    }
}

exit $serveExitCode
