param([string]$PeerName = "")

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "tailscale-json.ps1")
$tailscale = Get-Command "tailscale" -ErrorAction SilentlyContinue
$tailscalePath = if ($tailscale) { $tailscale.Source } else { "C:\Program Files\Tailscale\tailscale.exe" }
if (-not (Test-Path -LiteralPath $tailscalePath -PathType Leaf)) {
    Write-Error "Tailscale was not found. Install it and sign in first."
}

try {
    $status = Invoke-TailscaleUtf8Json `
        -Executable $tailscalePath `
        -Arguments "status --json" `
        -Operation "status"
} catch {
    Write-Error "Could not read Tailscale status. Detail: $($_.Exception.Message)"
}
Write-Host "Backend: $($status.BackendState)" -ForegroundColor Cyan
Write-Host "Tailnet: $($status.MagicDNSSuffix)" -ForegroundColor Cyan
Write-Host ""
Write-Host "Peers:" -ForegroundColor Cyan
$peers = @(Get-TailscalePeers -Status $status)
foreach ($peer in $peers) {
    $name = if ($peer.DNSName) { ([string]$peer.DNSName).TrimEnd('.') } else { [string]$peer.HostName }
    $state = if ($peer.Online) { "ONLINE" } else { "OFFLINE" }
    $color = if ($peer.Online) { "Green" } else { "Yellow" }
    Write-Host "  [$state] $name  $($peer.TailscaleIPs[0])" -ForegroundColor $color
}

Write-Host ""
Write-Host "Serve:" -ForegroundColor Cyan
& $tailscalePath serve status

Write-Host ""
Write-Host "Local network path:" -ForegroundColor Cyan
& $tailscalePath netcheck

if (-not [string]::IsNullOrWhiteSpace($PeerName)) {
    $peer = $peers | Where-Object {
        $dnsName = ([string]$_.DNSName).TrimEnd('.')
        $_.HostName -eq $PeerName -or $dnsName -eq $PeerName -or $dnsName.StartsWith("$PeerName.")
    } | Select-Object -First 1
    if (-not $peer) { Write-Error "Peer '$PeerName' was not found." }
    if (-not $peer.Online) { Write-Error "Peer '$PeerName' is offline. Ask the teammate to open Tailscale and switch to Connected." }
    Write-Host ""
    Write-Host "Path test to $PeerName (direct is preferred; DERP is a relay):" -ForegroundColor Cyan
    $pingOutput = & cmd.exe /d /c "`"$tailscalePath`" ping -c 3 $PeerName 2>&1"
    $pingOutput | ForEach-Object { Write-Host $_ }
    if ($pingOutput -match "direct connection not established") {
        Write-Warning "No direct path was established. Downloads are relayed through DERP and may be much slower; try different networks or a normal HTTPS deployment."
    }
}
