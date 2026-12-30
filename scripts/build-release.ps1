<#
  构建便携版（带官方凭据）。

  凭据从仓库根目录的 .env.local 读取（该文件已 gitignore），只在构建时作为
  环境变量传给 cargo，由内核 option_env! 编译期内联进二进制；运行期不读文件、
  不落配置，发布目录里也没有明文 —— 比「写死在源码里」和「运行期读外部文件」
  都更安全。

  为什么分两步：release-ffi 打出来的启动器嵌入的是预先编好的内核动态库
  （src-tauri/lib/<platform>/aelux_core.dll），所以凭据必须在编内核那一步注入，
  只给启动器壳设环境变量是没用的（它的 commands.rs 不读这两个值）。

  用法：
    Copy-Item .env.example .env.local   # 填两个值
    pwsh -File scripts/build-release.ps1              # 编内核 → 拷动态库 → 打单 exe
    pwsh -File scripts/build-release.ps1 -Bundle      # 同上，再打安装包
    pwsh -File scripts/build-release.ps1 -CoreOnly    # 只编内核并拷位，不打启动器
    pwsh -File scripts/build-release.ps1 -SkipCore    # 复用现有动态库，只打启动器
    pwsh -File scripts/build-release.ps1 -DryRun      # 只看凭据有没有读进来

  两个值都可以不填：CurseForge 走 MCIM 免密钥镜像，微软用内置公共 Client ID。
#>
param(
    [switch]$DryRun,
    [switch]$Bundle,
    [switch]$CoreOnly,
    [switch]$SkipCore
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$coreRoot = Join-Path (Split-Path -Parent $root) 'Aelux-Core'
$envFile = Join-Path $root '.env.local'

if (Test-Path -LiteralPath $envFile) {
    foreach ($line in Get-Content -LiteralPath $envFile) {
        $text = $line.Trim()
        if (-not $text -or $text.StartsWith('#')) { continue }
        $i = $text.IndexOf('=')
        if ($i -lt 1) { continue }
        $key = $text.Substring(0, $i).Trim()
        $value = $text.Substring($i + 1).Trim().Trim('"', "'")
        if ($key -eq 'AELUX_CURSEFORGE_API_KEY' -or $key -eq 'AELUX_MSA_CLIENT_ID') {
            if ($value) { Set-Item -Path "env:$key" -Value $value }
        }
    }
}

function Mask([string]$v) {
    if (-not $v) { return '（未设置，走免密钥/内置链路）' }
    if ($v.Length -le 8) { return '****' }
    return $v.Substring(0, 4) + '…' + $v.Substring($v.Length - 4)
}

Write-Host '构建期凭据：'
Write-Host ("  AELUX_CURSEFORGE_API_KEY = " + (Mask $env:AELUX_CURSEFORGE_API_KEY))
Write-Host ("  AELUX_MSA_CLIENT_ID      = " + (Mask $env:AELUX_MSA_CLIENT_ID))
if (-not (Test-Path -LiteralPath $envFile)) {
    Write-Host '  提示：没有 .env.local，按 .env.example 复制一份再填。'
}

if ($DryRun) { return }

$platformKey =
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'windows-arm64' } else { 'windows-x64' }
$libDir = Join-Path $root "src-tauri\lib\$platformKey"

if (-not $SkipCore) {
    if (-not (Test-Path -LiteralPath $coreRoot)) { throw "找不到内核仓库：$coreRoot" }
    Write-Host "`n[1/3] 编内核（凭据在这一步内联）：$coreRoot"
    Push-Location $coreRoot
    try {
        cargo build --release
        if ($LASTEXITCODE -ne 0) { throw "内核编译失败（exit $LASTEXITCODE）" }
    } finally {
        Pop-Location
    }

    $built = Join-Path $coreRoot 'target\release\aelux_core.dll'
    if (-not (Test-Path -LiteralPath $built)) { throw "没找到编译产物：$built" }
    New-Item -ItemType Directory -Force -Path $libDir | Out-Null
    Copy-Item -LiteralPath $built -Destination (Join-Path $libDir 'aelux_core.dll') -Force
    Write-Host "[2/3] 动态库已就位：$libDir"
} else {
    Write-Host '`n[1-2/3] 跳过内核编译，复用 src-tauri/lib 里现有动态库'
}

if ($CoreOnly) {
    Write-Host '只编到内核为止（-CoreOnly），未打启动器。'
    return
}

Write-Host '[3/3] 打启动器：'
Push-Location $root
try {
    if ($Bundle) {
        npm run build:release
    } else {
        npm run build:portable
    }
} finally {
    Pop-Location
}
