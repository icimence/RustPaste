# One-time publisher setup. Keep the signing secret out of the checkout,
# command line, process output and environment of the build itself.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $root 'node_modules\@tauri-apps\cli\tauri.js'
$configPath = Join-Path $root 'tauri.conf.json'
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json -AsHashtable
$directory = Join-Path $HOME '.tauri\RustPaste'
$keyFile = Join-Path $directory 'updater.dpapi'
if ((Test-Path -LiteralPath $keyFile) -or $config.plugins.updater.pubkey) {
    throw 'A publisher key already exists. Do not rotate a released key.'
}
if (-not (Test-Path -LiteralPath $cli)) { throw 'Install the locked dependencies first.' }
New-Item -ItemType Directory -Force -Path $directory | Out-Null
# Capture the two standard CLI output lines in memory only. The DPAPI wrapper
# provides the at-rest protection instead of a password supplied in argv.
$result = & node $cli signer generate --ci 2>&1
if ($LASTEXITCODE) { throw 'The Tauri signer could not generate a key.' }
$lines = @($result | ForEach-Object { "$_".Trim() } | Where-Object { $_ -match '^[A-Za-z0-9+/]{64,}={0,2}$' })
if ($lines.Count -ne 2 -or $lines[0].Length -le $lines[1].Length) {
    throw 'Unexpected output format from the Tauri signer.'
}
$public = $lines[1]
$decodedPublic = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($public))
if ($decodedPublic -notmatch 'untrusted comment:.*public key' -or $decodedPublic -match 'secret key|private key') {
    throw 'Unexpected public key format.'
}
$plain = [Text.Encoding]::UTF8.GetBytes($lines[0])
try {
    $sealed = [Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $stream = [IO.File]::Open($keyFile,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try { $stream.Write($sealed,0,$sealed.Length) } finally { $stream.Dispose() }
} finally {
    [Array]::Clear($plain,0,$plain.Length)
    $lines = $null
    $result = $null
}
if (-not $config.ContainsKey('plugins')) { $config['plugins'] = [ordered]@{} }
$config.plugins['updater'] = [ordered]@{
    pubkey = $public
    endpoints = @('https://github.com/icimence/RustPaste/releases/latest/download/latest.json')
    windows = [ordered]@{installMode='quiet'}
}
[IO.File]::WriteAllText($configPath,($config | ConvertTo-Json -Depth 18)+[environment]::NewLine,[Text.UTF8Encoding]::new($false))
Write-Output 'Publisher public key configured. Private material protected with Windows DPAPI outside the repository.'
