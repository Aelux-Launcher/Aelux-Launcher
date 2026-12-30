<#
  本地开发（源码联调，带官方凭据）。

  和 build-release.ps1 的区别：这里走 dev-path，内核是作为 path 依赖随启动器
  一起从源码编的，所以 .env.local 里的凭据会被编进本机 dev 二进制，开发时就能
  验证 official 链路和自有 Client ID 的登录，不必每次打发布包。

  用法：
    Copy-Item .env.example .env.local   # 填两个值（可只填一个）
    pwsh -File scripts/dev.ps1          # = npm run dev（tauri dev，默认 dev-path）
    pwsh -File scripts/dev.ps1 -Web     # 只起前端 vite（不编 Rust，凭据不参与）
    pwsh -File scripts/dev.ps1 -DryRun  # 只打印凭据是否读到

  改了 .env.local 后必须重启一次：option_env! 是编译期取值，重新编译才生效。
#>
param(
    [switch]$DryRun,
    [switch]$Web
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root '.env.local'

. (Join-Path $PSScriptRoot 'lib\load-env.ps1')
$null = Import-AeluxEnv -EnvFile $envFile

Write-Host '开发期凭据：'
Write-Host ("  AELUX_CURSEFORGE_API_KEY = " + (Format-Masked $env:AELUX_CURSEFORGE_API_KEY))
Write-Host ("  AELUX_MSA_CLIENT_ID      = " + (Format-Masked $env:AELUX_MSA_CLIENT_ID))
if (-not (Test-Path -LiteralPath $envFile)) {
    Write-Host '  提示：没有 .env.local，按 .env.example 复制一份再填；不填也能开发。'
}
if ($DryRun) { return }

Push-Location $root
try {
    if ($Web) { npm run dev:web } else { npm run dev }
} finally {
    Pop-Location
}
