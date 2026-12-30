<#
  读 .env.local 里的构建期凭据到当前进程环境变量。

  只有 AELUX_CURSEFORGE_API_KEY / AELUX_MSA_CLIENT_ID 两个键会被采纳，
  其余行（含注释、空行、其他键）一律忽略，避免 .env.local 里放了无关内容
  被顺手带进构建进程。

  注意：值随进程环境变量存在，编内核那一步必须能看到它们（option_env! 编译期内联）。
#>

function Import-AeluxEnv {
    param(
        [Parameter(Mandatory)][string]$EnvFile
    )

    if (-not (Test-Path -LiteralPath $EnvFile)) { return $false }

    foreach ($line in Get-Content -LiteralPath $EnvFile) {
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
    return $true
}

function Format-Masked([string]$Value) {
    if (-not $Value) { return '（未设置，走免密钥/内置链路）' }
    if ($Value.Length -le 8) { return '****' }
    return $Value.Substring(0, 4) + '…' + $Value.Substring($Value.Length - 4)
}
