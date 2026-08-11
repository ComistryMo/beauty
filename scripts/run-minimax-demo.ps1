param(
    [switch]$Share
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$secureKey = Read-Host "Enter the temporary MiniMax API key (input is hidden)" -AsSecureString
$secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
try {
    $plainKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer)
    if ([string]::IsNullOrWhiteSpace($plainKey)) {
        throw "The MiniMax API key cannot be empty."
    }
    $env:MINIMAX_API_KEY = $plainKey
    $plainKey = $null

    if ($Share) {
        & npm run share:team
    } else {
        & npm run dev
    }
    exit $LASTEXITCODE
} finally {
    $env:MINIMAX_API_KEY = $null
    if ($secretPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
    }
    $secureKey.Dispose()
}
