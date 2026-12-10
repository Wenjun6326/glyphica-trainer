<#
.SYNOPSIS
    Glyphica Trainer -- Node.js portable runtime bootstrapper (no Node.js required).

.DESCRIPTION
    Called by start.cmd when no usable Node.js is found:
      1. tries the official download and several mirrors for a portable Windows zip
      2. verifies SHA-256 against SHASUMS256.txt when the mirror exposes it
         (a mismatch rejects that mirror and continues with the next one)
      3. extracts to <repo>\runtime\node\ and checks that node.exe runs
    Returns 0 on success, non-zero on failure. Never edits PATH or the registry.

.NOTES
    Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools\bootstrap-node.ps1 [-Version 22.14.0]
#>
[CmdletBinding()]
param(
    [string]$Version = '22.14.0'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# Launched from PowerShell 7, PSModulePath may contain only PS7 modules and Windows
# PowerShell 5.1 then cannot load its own cmdlets. Repair defensively.
$psHomeModules = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
if ($env:PSModulePath -notlike "*WindowsPowerShell\v1.0\Modules*") {
    if ($env:PSModulePath) { $env:PSModulePath = $psHomeModules + ';' + $env:PSModulePath }
    else { $env:PSModulePath = $psHomeModules }
}

$root = Split-Path -Parent $PSScriptRoot
$runtimeDir = Join-Path $root 'runtime'
$nodeDir = Join-Path $runtimeDir 'node'
$nodeExe = Join-Path $nodeDir 'node.exe'

function Say([string]$zh, [string]$en = '') {
    if ($en) { Write-Host "[setup] $zh / $en" } else { Write-Host "[setup] $zh" }
}

# SHA-256 without module dependencies (works in a broken PSModulePath environment).
function Get-Sha256Hex([string]$path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($path)
        try { $hash = $sha.ComputeHash($stream) } finally { $stream.Dispose() }
        return (($hash | ForEach-Object { $_.ToString('x2') }) -join '')
    } finally {
        $sha.Dispose()
    }
}

# Already bootstrapped and working?
if (Test-Path -LiteralPath $nodeExe) {
    $v = & $nodeExe -v 2>$null
    if ($LASTEXITCODE -eq 0) {
        Say "已存在可用的便携版 Node.js $v" "portable Node.js $v already present"
        exit 0
    }
    Say "现有运行时不可用，重新下载" "existing runtime broken, re-downloading"
}

$arch = 'x64'
if ($env:PROCESSOR_ARCHITECTURE -match 'ARM64') { $arch = 'arm64' }
$pkgName = "node-v$Version-win-$arch"
$zipName = "$pkgName.zip"

$sources = @(
    "https://nodejs.org/dist/v$Version/$zipName",
    "https://npmmirror.com/mirrors/node/v$Version/$zipName",
    "https://mirrors.tuna.tsinghua.edu.cn/nodejs-release/v$Version/$zipName",
    "https://mirrors.aliyun.com/nodejs-release/v$Version/$zipName",
    "https://mirrors.huaweicloud.com/nodejs/v$Version/$zipName"
)

$proxyArgs = @{}
if ($env:HTTPS_PROXY) { $proxyArgs['Proxy'] = $env:HTTPS_PROXY }
elseif ($env:HTTP_PROXY) { $proxyArgs['Proxy'] = $env:HTTP_PROXY }

New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
$tmpZip = Join-Path $runtimeDir "$zipName.download"

Say "未检测到 Node.js，准备下载便携版 $pkgName" "Node.js not found, downloading portable $pkgName"
Say "下载约 30 MB，首次运行需要一点时间…" "about 30 MB, first run may take a while..."

$downloaded = $null
foreach ($url in $sources) {
    # ---- download ----
    $ok = $false
    try {
        Write-Host "[setup]   trying $url"
        if (Test-Path -LiteralPath $tmpZip) { Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue }
        Invoke-WebRequest -Uri $url -OutFile $tmpZip -UseBasicParsing -TimeoutSec 600 @proxyArgs
        if ((Test-Path -LiteralPath $tmpZip) -and ((Get-Item -LiteralPath $tmpZip).Length -gt 1MB)) { $ok = $true }
        else { Write-Host "[setup]   file too small, trying next source" }
    } catch {
        Write-Host ("[setup]   failed: " + $_.Exception.Message)
    }
    if (-not $ok) { continue }

    # ---- verify (when this mirror exposes SHASUMS256.txt) ----
    $base = $url.Substring(0, $url.LastIndexOf('/') + 1)
    $shasums = $null
    try {
        $shasums = (Invoke-WebRequest -Uri ($base + 'SHASUMS256.txt') -UseBasicParsing -TimeoutSec 60 @proxyArgs).Content
    } catch {
        Write-Host ("[setup]   SHASUMS256.txt unavailable: " + $_.Exception.Message)
    }
    if ($shasums) {
        $line = ($shasums -split "`n" | Where-Object { $_ -match [regex]::Escape($zipName) } | Select-Object -First 1)
        if ($line) {
            $expected = (($line -split '\s+') | Where-Object { $_ } | Select-Object -First 1).ToLower()
            $actual = Get-Sha256Hex $tmpZip
            if ($expected -ne $actual) {
                Write-Host "[setup]   SHA-256 mismatch, rejecting this source"
                Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue
                continue
            }
            Say "SHA-256 校验通过" "SHA-256 verified"
        } else {
            Say "该源未列出本文件哈希，跳过校验" "no hash entry for this file, skipped"
        }
    } else {
        Say "跳过哈希校验（源未提供 SHASUMS256.txt）" "hash check skipped (no SHASUMS256.txt)"
    }

    $downloaded = $url
    break
}

if (-not $downloaded) {
    Write-Host ''
    Say "下载失败：所有镜像均不可用或校验未通过。" "download failed: no mirror usable."
    Say "可手动安装 Node.js 18+ 后重试： https://nodejs.org/" "install Node.js 18+ manually then retry: https://nodejs.org/"
    Say "或手动下载后解压到： $nodeDir" "or download and extract to: $nodeDir"
    exit 2
}

# ---- extract (prefer the system tar.exe; it handles large zips more reliably) ----
Say "解压中…" "extracting..."
$extractDir = Join-Path $runtimeDir '_extract'
if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $extractDir | Out-Null

$inner = Join-Path $extractDir $pkgName
$ok = $false
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (Test-Path -LiteralPath $tar) {
    try {
        & $tar -xf $tmpZip -C $extractDir
        if (Test-Path -LiteralPath $inner) { $ok = $true }
    } catch {
        Write-Host ("[setup]   tar failed: " + $_.Exception.Message)
    }
}
if (-not $ok) {
    try {
        Expand-Archive -LiteralPath $tmpZip -DestinationPath $extractDir -Force
        if (Test-Path -LiteralPath $inner) { $ok = $true }
    } catch {
        Write-Host ("[setup]   Expand-Archive failed: " + $_.Exception.Message)
    }
}
if (-not $ok) {
    Say "解压失败：$inner 不存在" "extraction failed: $inner missing"
    exit 4
}

if (Test-Path -LiteralPath $nodeDir) { Remove-Item -LiteralPath $nodeDir -Recurse -Force }
Move-Item -LiteralPath $inner -Destination $nodeDir
Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue

$ver = & $nodeExe -v 2>$null
if ($LASTEXITCODE -ne 0) {
    Say "安装后无法运行 node.exe" "node.exe does not run after install"
    exit 5
}

Say "完成：Node.js $ver -> $nodeDir" "done: Node.js $ver -> $nodeDir"
exit 0
