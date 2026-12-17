$ErrorActionPreference = 'Stop'

$accessPage = 'https://lilyzono.pages.dev/__lilyzono_maintenance/access'
$keyFile = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Lilyzono\maintenance\owner.dpapi'
if (-not (Test-Path -LiteralPath $keyFile -PathType Leaf)) {
    throw 'No maintenance access code has been saved for this Windows user.'
}

$page = Invoke-WebRequest -Uri $accessPage -TimeoutSec 15
if ($page.Content -notmatch 'id="access-key"') {
    throw 'The Lilyzono maintenance access page is unavailable.'
}

$encryptedKey = Get-Content -Raw -LiteralPath $keyFile
$key = ConvertFrom-SecureString -SecureString (ConvertTo-SecureString $encryptedKey.Trim()) -AsPlainText
if ($key -cnotmatch '^[a-f0-9]{64}$') {
    throw 'The saved maintenance access code is invalid.'
}

Start-Process -FilePath ($accessPage + '#' + $key) -WindowStyle Normal
