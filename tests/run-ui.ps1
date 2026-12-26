param(
  [string]$Scene = "test",
  [int[]]$Widths = @(1440, 1024, 680, 400),
  [int]$Height = 760,
  [string]$Language = "zh",
  [string]$Theme = "light"
)
$ErrorActionPreference="Stop"
$repo=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$edge=Join-Path ([Environment]::GetFolderPath("ProgramFilesX86")) "Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path -LiteralPath $edge)) { throw "This visual regression test needs Microsoft Edge." }
if ($Scene -notmatch '^[a-z]+$') { throw "Invalid scene" }
$test=Join-Path $repo "target\ui-spec"
New-Item -ItemType Directory -Force -Path $test | Out-Null
$profile=Join-Path $test "edge"
$page=Join-Path $test "index.html"
$src=[IO.File]::ReadAllText((Join-Path $repo "ui\index.html"))
$src=$src.Replace('<script src="panel.js" defer></script>','<script src="../tests/fixtures/catalog.js" defer></script><script src="../tests/fixtures/bridge.js" defer></script><script src="panel.js" defer></script>')
$src=$src.Replace('</head>','<style>body{background:linear-gradient(120deg,#ed9465,#ffb839 40%,#f27821 40.2%,#ffcc59)}.native.acrylic .glass{backdrop-filter:blur(32px) saturate(1.35)}</style></head>')
$src=$src.Replace("<head>",'<head><base href="../../ui/">').Replace("</head>",'<style>*{animation:none!important;transition:none!important;scroll-behavior:auto!important}</style><script src="../tests/panel.browser.js" defer></script></head>')
[IO.File]::WriteAllText($page,$src)
$url=([uri]$page).AbsoluteUri+"?scene=$Scene&lang=$Language&theme=$Theme"
foreach($width in $Widths) {
    $options=@("--headless","--disable-extensions","--no-first-run","--disable-background-networking","--disable-sync","--disable-gpu","--force-device-scale-factor=1","--user-data-dir=$profile","--window-size=$width,$Height","--virtual-time-budget=2600")
    if ($Scene -in @("test","onboarding","paused")) {
        $dom=(& $edge @options --dump-dom $url 2>$null | Out-String)
        $title=[regex]::Match($dom,'<title>(.*?)</title>').Groups[1].Value
        Write-Output "$width x $Height $title"
        if (-not $title.StartsWith("PASS")) {throw "UI test failed at $width px"}
    } else {
        $out=Join-Path $test "$Scene-$Language-$Theme-$width.png"
        & $edge @options "--screenshot=$out" $url 2>&1 | Out-Null
        if(-not (Test-Path -LiteralPath $out)) {throw "No screenshot at $width px"}
        Write-Output $out
    }
}
