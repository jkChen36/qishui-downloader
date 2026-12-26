# 确保本机有 Node.js 22+，没有就自动下载免安装版到 %LOCALAPPDATA%\qishui-downloader\node
# 标准输出只打印最终 node.exe 的完整路径（供批处理捕获），提示信息走 stderr。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

function Test-NodeExe($p) {
  if (-not $p -or -not (Test-Path -LiteralPath $p)) { return $false }
  try {
    $v = & $p -p "process.versions.node" 2>$null
    if (-not $v) { return $false }
    $major = [int]($v.Split('.')[0])
    return ($major -ge 22)
  } catch { return $false }
}

function Say($msg) { [Console]::Error.WriteLine($msg) }

$cacheDir = Join-Path $env:LOCALAPPDATA 'qishui-downloader\node'
$cached = Join-Path $cacheDir 'node.exe'

# 1) 已缓存
if (Test-NodeExe $cached) { Write-Output $cached; exit 0 }

# 2) PATH / 常见安装位置
$cands = @()
$cmd = Get-Command node.exe -ErrorAction SilentlyContinue
if ($cmd) { $cands += $cmd.Source }
$cands += @(
  (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
)
foreach ($c in $cands) {
  if (Test-NodeExe $c) { Write-Output $c; exit 0 }
}

# 3) 自动下载便携版 Node 22（免安装，不写注册表、不改 PATH）
Say '未检测到 Node.js 22+，正在自动下载便携版（约 30 MB，只需一次）...'
$tempZip = Join-Path $env:TEMP ('node-portable-' + [guid]::NewGuid().ToString('N') + '.zip')
$extractDir = Join-Path $env:TEMP ('node-portable-' + [guid]::NewGuid().ToString('N'))

$versions = @()
try {
  $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 20
  $versions = @($index | Where-Object { $_.version -like 'v22.*' -and ($_.files -contains 'win-x64-zip') } | Select-Object -First 3 | ForEach-Object { $_.version })
} catch { Say ('获取版本列表失败：' + $_.Exception.Message) }
if (-not $versions -or $versions.Count -eq 0) {
  $versions = @('v22.22.0', 'v22.20.0', 'v22.12.0')
}

$mirrors = @('https://nodejs.org/dist', 'https://npmmirror.com/mirrors/node')
$ok = $false
foreach ($ver in $versions) {
  foreach ($mirror in $mirrors) {
    $url = "$mirror/$ver/node-$ver-win-x64.zip"
    try {
      Say "下载：$url"
      Invoke-WebRequest -Uri $url -OutFile $tempZip -UseBasicParsing -TimeoutSec 180
      if ((Test-Path $tempZip) -and ((Get-Item $tempZip).Length -gt 10MB)) { $ok = $true; break }
    } catch { Say ('下载失败：' + $_.Exception.Message) }
  }
  if ($ok) { break }
}
if (-not $ok) { Say '所有下载源均失败，请手动安装 Node.js 22 LTS：https://nodejs.org/zh-cn/download'; exit 1 }

Say '下载完成，正在解压...'
try {
  Expand-Archive -LiteralPath $tempZip -DestinationPath $extractDir -Force
  $found = Get-ChildItem -LiteralPath $extractDir -Recurse -Filter 'node.exe' | Select-Object -First 1
  if (-not $found) { throw '压缩包中未找到 node.exe' }
  $innerDir = Split-Path -Parent $found.FullName
  if (Test-Path $cacheDir) { Remove-Item -LiteralPath $cacheDir -Recurse -Force -ErrorAction SilentlyContinue }
  New-Item -ItemType Directory -Path (Split-Path -Parent $cacheDir) -Force | Out-Null
  Move-Item -LiteralPath $innerDir -Destination $cacheDir
  if (-not (Test-NodeExe $cached)) { throw '便携版 Node 校验失败' }
  Remove-Item -LiteralPath $tempZip -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
  Say '便携版 Node 已就绪。'
  Write-Output $cached
  exit 0
} catch {
  Say ('解压/安装失败：' + $_.Exception.Message)
  exit 1
}
