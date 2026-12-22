$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

$distDir = Join-Path $root 'dist'
$liteOutExe = Join-Path $distDir 'OWCompanion-Lite.exe'
$fullOutExe = Join-Path $distDir 'OWCompanion-Full.exe'
$pubLiteDir = Join-Path $root 'obj\publish-lite'
$pubFullDir = Join-Path $root 'obj\publish-full'
$toolsFfmpegDir = Join-Path $root 'tools\ffmpeg'
$cachedFfmpeg = Join-Path $toolsFfmpegDir 'ffmpeg.exe'
$cachedFfmpegGz = Join-Path $toolsFfmpegDir 'ffmpeg.exe.gz'

if (-not (Test-Path $distDir)) { New-Item -ItemType Directory -Path $distDir -Force | Out-Null }
Remove-Item (Join-Path $distDir 'OwPotgManager-Lite') -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $distDir 'OwPotgManager-Full') -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $distDir 'OwPotgManager-Lite.exe') -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $distDir 'OwPotgManager-Full.exe') -Force -ErrorAction SilentlyContinue

Write-Host "=== 0. 构建前端 (React + Vite + Tailwind v4 -> wwwroot/) ===" -ForegroundColor Cyan
$frontendDir = Join-Path $root 'frontend'
Push-Location $frontendDir
try {
    if (-not (Test-Path (Join-Path $frontendDir 'node_modules'))) {
        if (Test-Path (Join-Path $frontendDir 'package-lock.json')) {
            npm ci --no-audit --no-fund
        } else {
            npm install --no-audit --no-fund
        }
        if ($LASTEXITCODE -ne 0) { throw "Frontend npm install failed." }
    }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed." }
} finally {
    Pop-Location
}

Write-Host "=== 1. 构建单文件轻量版 守望先锋小助手 (OWCompanion-Lite.exe) ===" -ForegroundColor Cyan
if (Test-Path $pubLiteDir) { Remove-Item $pubLiteDir -Recurse -Force }
Remove-Item (Join-Path $root 'bin\Release') -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $root 'obj\Release') -Recurse -Force -ErrorAction SilentlyContinue
dotnet publish (Join-Path $root 'OwPotgManager.csproj') `
    -c Release `
    -r win-x64 `
    --self-contained false `
    -p:BundleFfmpeg=false `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -o $pubLiteDir

if ($LASTEXITCODE -ne 0) { throw "Lite publish failed." }
Copy-Item (Join-Path $pubLiteDir 'OwPotgManager.exe') -Destination $liteOutExe -Force

Write-Host "=== 2. 准备并压缩 FFmpeg (用于单文件完整版) ===" -ForegroundColor Cyan
if (-not (Test-Path $cachedFfmpeg)) {
    New-Item -ItemType Directory -Path $toolsFfmpegDir -Force | Out-Null
    $zipPath = Join-Path $toolsFfmpegDir 'ffmpeg.zip'
    $urls = @(
        'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
        'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip'
    )

    $downloaded = $false
    foreach ($u in $urls) {
        try {
            Write-Host "尝试下载 FFmpeg: $u"
            Invoke-WebRequest -Uri $u -OutFile $zipPath -UseBasicParsing -TimeoutSec 120
            $downloaded = $true
            break
        } catch {
            Write-Warning "下载失败 ($u): $($_.Exception.Message)"
        }
    }

    if (-not $downloaded) {
        throw "无法下载 FFmpeg 静态包，请手动将 ffmpeg.exe 放到 $cachedFfmpeg 后重试。"
    }

    $extractTmp = Join-Path $toolsFfmpegDir 'extract_tmp'
    if (Test-Path $extractTmp) { Remove-Item $extractTmp -Recurse -Force }
    Expand-Archive -Path $zipPath -DestinationPath $extractTmp -Force
    $foundExe = Get-ChildItem -Path $extractTmp -Filter 'ffmpeg.exe' -Recurse | Select-Object -First 1
    if (-not $foundExe) { throw "压缩包中未找到 ffmpeg.exe" }
    Copy-Item $foundExe.FullName -Destination $cachedFfmpeg -Force
    Remove-Item $extractTmp -Recurse -Force
    Remove-Item $zipPath -Force
}

$needGz = (-not (Test-Path $cachedFfmpegGz)) -or ((Get-Item $cachedFfmpeg).LastWriteTimeUtc -gt (Get-Item $cachedFfmpegGz).LastWriteTimeUtc)
if ($needGz) {
    Write-Host "正在 GZip 压缩 ffmpeg.exe..."
    $inFs = [System.IO.File]::OpenRead($cachedFfmpeg)
    try {
        $outFs = [System.IO.File]::Create($cachedFfmpegGz)
        try {
            $gz = New-Object System.IO.Compression.GZipStream($outFs, [System.IO.Compression.CompressionLevel]::Optimal)
            try {
                $inFs.CopyTo($gz)
            } finally {
                $gz.Dispose()
            }
        } finally {
            $outFs.Dispose()
        }
    } finally {
        $inFs.Dispose()
    }
}

Write-Host "=== 3. 构建单文件完整版 守望先锋小助手 (OWCompanion-Full.exe) ===" -ForegroundColor Cyan
if (Test-Path $pubFullDir) { Remove-Item $pubFullDir -Recurse -Force }
Remove-Item (Join-Path $root 'bin\Release') -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $root 'obj\Release') -Recurse -Force -ErrorAction SilentlyContinue
dotnet publish (Join-Path $root 'OwPotgManager.csproj') `
    -c Release `
    -r win-x64 `
    --self-contained false `
    -p:BundleFfmpeg=true `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -o $pubFullDir

if ($LASTEXITCODE -ne 0) { throw "Full publish failed." }
Copy-Item (Join-Path $pubFullDir 'OwPotgManager.exe') -Destination $fullOutExe -Force

Write-Host "=== 4. 单文件产物体积统计 ===" -ForegroundColor Green
$liteSize = (Get-Item $liteOutExe).Length / 1MB
$fullSize = (Get-Item $fullOutExe).Length / 1MB
Write-Host ("轻量单文件版 守望先锋小助手 (OWCompanion-Lite.exe): {0:N2} MB -> {1}" -f $liteSize, $liteOutExe)
Write-Host ("完整单文件版 守望先锋小助手 (OWCompanion-Full.exe): {0:N2} MB -> {1}" -f $fullSize, $fullOutExe)
