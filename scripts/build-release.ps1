<#
  构建便携版（带官方凭据）。

  凭据从仓库根目录的 .env.local 读取（该文件已 gitignore），
  只在构建期作为环境变量传给 cargo，由内核 option_env! 编译期内联；
  运行期不读文件、不落配置，发布目录里也没有明文 —— 这是比
  「写死在源码里」和「运行期读外部文件」都更安全的一种。

  用法：
    Copy-Item .env.example .env.local   # 然后填两个值
    pwsh -File scripts/build-release.ps1            # 单 exe（release-ffi, 不打安装包）
    pwsh -File scripts/build-release.ps1 -Bundle    # 带安装包
    pwsh -File scripts/build-release.ps1 -DryRun    # 只看凭据有没有读进来

  两个值都可以不填：CurseForge 会走 MCIM 免密钥镜像，微软用内置公共 Client ID。
#>
param(
    [switch]$DryRun,
    [switch]$Bundle
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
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
