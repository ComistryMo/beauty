function Invoke-TailscaleUtf8Json {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$Executable,

        [Parameter(Mandatory = $true)]
        [string]$Arguments,

        [Parameter(Mandatory = $true)]
        [string]$Operation
    )

    # Windows PowerShell 5.1 decodes native stdout with the active Windows
    # code page. Tailscale emits UTF-8 JSON, so a Chinese device/user name can
    # otherwise be corrupted badly enough to make valid JSON unparseable.
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $Executable
    $startInfo.Arguments = $Arguments
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $startInfo.StandardOutputEncoding = $utf8NoBom
    $startInfo.StandardErrorEncoding = $utf8NoBom

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $startInfo
    try {
        [void]$process.Start()
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        $process.WaitForExit()
        $stdout = $stdoutTask.GetAwaiter().GetResult()
        $stderr = $stderrTask.GetAwaiter().GetResult()
        $exitCode = $process.ExitCode
    } finally {
        $process.Dispose()
    }

    if ($exitCode -ne 0) {
        $detail = $stderr.Trim()
        if ([string]::IsNullOrWhiteSpace($detail)) {
            $detail = "exit code $exitCode"
        }
        throw "Tailscale $Operation failed: $detail"
    }
    if ([string]::IsNullOrWhiteSpace($stdout)) {
        throw "Tailscale $Operation returned an empty response."
    }

    $jsonText = $stdout.TrimStart([char[]]@([char]0xFEFF))
    try {
        return ($jsonText | ConvertFrom-Json -ErrorAction Stop)
    } catch {
        # Do not echo the full response: status JSON contains device metadata
        # and public keys that are irrelevant to troubleshooting this error.
        throw "Tailscale $Operation returned JSON that could not be decoded as UTF-8: $($_.Exception.Message)"
    }
}

function Get-TailscalePeers {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [object]$Status
    )

    # Tailscale has emitted Peer as a key-value object, an array, and null
    # (when no peer details are currently available) across client versions.
    # Keep the share command useful in each case instead of treating an empty
    # peer list as a PowerShell StrictMode error.
    $peerProperty = $Status.PSObject.Properties["Peer"]
    if ($null -eq $peerProperty -or $null -eq $peerProperty.Value) {
        return @()
    }

    $peerValue = $peerProperty.Value
    if ($peerValue -is [System.Collections.IDictionary]) {
        return @($peerValue.Values)
    }
    if ($peerValue -is [System.Array]) {
        return @($peerValue)
    }
    if ($null -ne $peerValue.PSObject.Properties["HostName"] -or
        $null -ne $peerValue.PSObject.Properties["DNSName"]) {
        return @($peerValue)
    }

    return @($peerValue.PSObject.Properties | ForEach-Object { $_.Value })
}
