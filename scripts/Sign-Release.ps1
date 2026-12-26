# Sign only the already built public distribution files. Never load the key
# into Vite, cargo, development servers, tests or a build hook.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).ProviderPath
Push-Location -LiteralPath $root
try {
    $keyFile = Join-Path $HOME '.tauri\RustPaste\updater.dpapi'
    $cli = Join-Path $root 'node_modules\@tauri-apps\cli\tauri.js'
    if (-not (Test-Path -LiteralPath $keyFile)) { throw 'This account has no RustPaste publisher key.' }
    if ($env:TAURI_SIGNING_PRIVATE_KEY -or $env:TAURI_SIGNING_PRIVATE_KEY_PATH -or $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
        throw 'Use a clean publisher process. Signing environment variables must be unset.'
    }
    $version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Not a stable version.' }
    $base = "https://github.com/icimence/RustPaste/releases/download/v$version"
    $platforms = [ordered]@{}
    $files = [ordered]@{ 'windows-x86_64'='RustPaste-Setup-x64.exe'; 'windows-x86_64-portable'='RustPaste.exe' }
    foreach ($name in $files.Values) {
        $f = Get-Item -LiteralPath (Join-Path dist $name)
        if ($f.VersionInfo.ProductVersion -ne $version -or $f.VersionInfo.PreRelease) { throw "Unexpected version in $name." }
    }
    $sealed = [IO.File]::ReadAllBytes($keyFile)
    $raw = [Security.Cryptography.ProtectedData]::Unprotect($sealed,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    try {
        $env:TAURI_SIGNING_PRIVATE_KEY = [Text.Encoding]::UTF8.GetString($raw)
        foreach ($entry in $files.GetEnumerator()) {
            $name = $entry.Value
            $file = Join-Path 'dist' $name
            $null = & node $cli signer sign --password '' --app-version $version $file 2>&1
            if ($LASTEXITCODE) { throw "Signing $name failed." }
            $signature = (Get-Content -LiteralPath "$file.sig" -Raw).Trim()
            $platforms[$entry.Key] = [ordered]@{ signature=$signature; url="$base/$name" }
        }
    } finally {
        $env:TAURI_SIGNING_PRIVATE_KEY = $null
        [Array]::Clear($raw,0,$raw.Length)
    }
    $release = [ordered]@{
        version = $version
        notes = "RustPaste $version for Windows"
        pub_date = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
        platforms = $platforms
    }
    $release | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath 'dist\latest.json' -Encoding utf8NoBOM
    & cargo run --quiet --locked --offline --example verify_release -- dist
    if ($LASTEXITCODE) { throw 'Updater artifact verification failed. Do not upload.' }
    $sums = foreach ($name in @('RustPaste-Setup-x64.exe','RustPaste.exe','latest.json')) {
        $sum = Get-FileHash -LiteralPath (Join-Path 'dist' $name) -Algorithm SHA256
        "$($sum.Hash.ToLowerInvariant())  $name"
    }
    $sums | Set-Content -LiteralPath 'dist\SHA256SUMS' -Encoding ascii
    $sums
} finally { Pop-Location }
