# Run in PowerShell 7 on Windows x64. This creates local artifacts only.
[CmdletBinding()]
param([switch]$Offline)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).ProviderPath
Push-Location -LiteralPath $root
$oldFlags = $env:CARGO_ENCODED_RUSTFLAGS
try {
    $cargoRoot = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
    $paths = @(
        "--remap-path-prefix=$HOME=/user",
        "--remap-path-prefix=$root=/rustpaste"
    )
    $registry = Join-Path $cargoRoot 'registry\src'
    if (Test-Path -LiteralPath $registry) {
        foreach ($index in Get-ChildItem -LiteralPath $registry -Directory) {
            $paths += "--remap-path-prefix=$($index.FullName)=/cargo"
        }
    }
    $env:CARGO_ENCODED_RUSTFLAGS = $paths -join [char]31
    $options = @("run","build","--ci","--bundles","nsis","--","--locked")
    if ($Offline) { $options += '--offline' }
    & bun @options
    if ($LASTEXITCODE) { throw 'The production build failed.' }
    $version = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
    $installer = Get-Item -LiteralPath "target\release\bundle\nsis\RustPaste_$($version)_x64-setup.exe"
    $app = Get-Item -LiteralPath 'target\release\rustpaste.exe'
    foreach ($binary in @($installer,$app)) {
        if ($binary.VersionInfo.ProductVersion -ne $version -or $binary.VersionInfo.PreRelease) {
            throw 'Unexpected release version or build channel.'
        }
    }
    $inputs = Get-Content -LiteralPath 'target\release\rustpaste.d' -Raw
    if ($inputs -notmatch 'ui-dist' -or $inputs -match 'fixtures|demo\.js|samples\.png|tests[\\/]web') {
        throw 'Unexpected client resources in release.'
    }
    $script = Get-ChildItem 'target\release\nsis' -Recurse -File -Filter installer.nsi |
        Where-Object { (Get-Content -LiteralPath $_.FullName -Raw).Contains($app.FullName) } | Select-Object -First 1
    if (-not $script) { throw 'Could not verify the NSIS source binary.' }
    node scripts/audit-binary.mjs $app.FullName
    if ($LASTEXITCODE) { throw 'Release binary did not pass the local-path check.' }
    New-Item -ItemType Directory -Path dist -Force | Out-Null
    Copy-Item -LiteralPath $installer.FullName -Destination 'dist\RustPaste-Setup-x64.exe' -Force
    Copy-Item -LiteralPath $app.FullName -Destination 'dist\RustPaste.exe' -Force
    Write-Output "RustPaste $version build complete. Use Sign-Release.ps1 on the publishing PC."
} finally {
    $env:CARGO_ENCODED_RUSTFLAGS = $oldFlags
    Pop-Location
}
