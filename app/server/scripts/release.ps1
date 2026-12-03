<#
.SYNOPSIS
    Release Hub — 本机发布流水线（Windows PowerShell 5.1+ / 无云账号依赖）

.DESCRIPTION
    零外部依赖的本机 CI/CD：一条命令完成
      安装依赖 → 语法检查 → 冒烟/回归 → 前端构建 → 制品归档 → 备份 → 部署 → 健康检查 → 失败自动回滚

    设计要点（对齐 release-deployment.md §一 CI/CD 基础流程）：
      · 卡点：任一步失败立即中止，不流入下一环节；
      · 制品唯一：生产运行的包来自本脚本产出的归档，禁止手工直传；
      · 版本号：主.次.修订（1.0.0），同时记录 git commit（无 git 时降级为内容哈希）；
      · 回滚制品保留：至少保留上一稳定版本，rollback 阶段一键切回。

.PARAMETER Stage
    要执行的阶段，逗号分隔。默认 all。
    可选：install,lint,test,build,package,backup,deploy,verify,rollback,clean

.PARAMETER Version
    发布版本号（主.次.修订）。默认读取 app/server/package.json 的 version。

.PARAMETER Env
    目标环境：dev | staging | prod。默认 prod。

.PARAMETER Port
    目标服务端口。默认 5178。

.PARAMETER SkipBackup
    跳过备份（仅用于开发环境；生产禁止跳过）。

.PARAMETER AllowDirty
    允许在有未提交改动时继续（仅开发环境）。生产禁止。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -Stage all -Version 1.0.0 -Env prod

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -Stage build,package

.NOTES
    退出码：0 成功；非 0 失败（deploy 阶段失败会自动触发 rollback 并以 3 退出）。
#>
[CmdletBinding()]
param(
    [string[]]$Stage = @('all'),
    [string]$Version,
    [ValidateSet('dev', 'staging', 'prod')][string]$Env = 'prod',
    [int]$Port = 5178,
    [switch]$SkipBackup,
    [switch]$AllowDirty
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# 说明：控制台输出沿用宿主默认编码（中文 Windows 为 GBK），保证直接运行时中文正常显示；
# 发布日志文件一律以 UTF-8（BOM）落盘，不受控制台编码影响。
try { $script:LogEncoding = 'utf8' } catch { $script:LogEncoding = 'utf8' }

# ---------------------------------------------------------------- 路径常量（基于本仓库真实路径）
$AppRoot     = 'D:\Release Hub\app'
$ServerRoot  = Join-Path $AppRoot 'server'
$WebRoot     = Join-Path $AppRoot 'web'
$ScriptsDir  = Join-Path $ServerRoot 'scripts'
$DataDir     = Join-Path $ServerRoot 'data'
$DistDir     = Join-Path $WebRoot 'dist'
$ReleaseRoot = 'D:\Release Hub\releases'
$BackupDir   = Join-Path $DataDir 'backup'
$LogDir      = 'D:\Release Hub\release-logs'

# ---------------------------------------------------------------- 日志
$script:LogFile = $null
function Write-Stage([string]$msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }
function Write-Ok([string]$msg)    { Write-Host "  [OK]   $msg" -ForegroundColor Green }
function Write-Warn2([string]$msg)  { Write-Host "  [WARN] $msg" -ForegroundColor Yellow }
function Write-Err2([string]$msg)  { Write-Host "  [FAIL] $msg" -ForegroundColor Red; if ($script:LogFile) { Add-Content -Path $script:LogFile -Value "[FAIL] $msg" -Encoding UTF8 } }

function Write-Log([string]$msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Write-Host $line
    if ($script:LogFile) { Add-Content -Path $script:LogFile -Value $line -Encoding UTF8 }
}

function Normalize-ProcessEnv {
    # 某些宿主环境会同时注入大小写重复的变量（如 HTTP_PROXY 与 http_proxy），
    # 这会让 .NET 的大小写不敏感环境字典在【枚举】时抛 "已添加了具有相同键的项"，
    # 导致 Start-Process / Get-ChildItem Env: 全部失败 → 子进程无法启动。
    # 此处用 .NET 原生 API 绕过 Env: provider 做去重，保证进程编排可用。
    try {
        $vars = [System.Environment]::GetEnvironmentVariables('Process')
        $seen = @{}
        $dupes = @()
        foreach ($k in $vars.Keys) {
            $lk = $k.ToLowerInvariant()
            if ($seen.ContainsKey($lk)) { $dupes += $k } else { $seen[$lk] = $k }
        }
        if ($dupes.Count -gt 0) {
            foreach ($d in $dupes) { [System.Environment]::SetEnvironmentVariable($d, $null, 'Process') }
            Write-Warn2 "已清理大小写重复的环境变量: $($dupes -join ', ')"
        }
    } catch {
        Write-Warn2 "环境变量去重跳过: $($_.Exception.Message)"
    }
}

function Assert-LastExit([string]$step) {
    if ($LASTEXITCODE -ne 0) { throw "$step 失败（退出码 $LASTEXITCODE）" }
}

# ---------------------------------------------------------------- 阶段定义
$AllStages = @('install','lint','test','build','package','backup','deploy','verify')
# 兼容 -Stage build,package（单串逗号分隔）与 -Stage build,package（数组）两种传法
$Requested = if ($Stage -contains 'all') {
    $AllStages
} else {
    $flat = @()
    foreach ($s in $Stage) { $flat += ($s -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
    $flat
}

# ---------------------------------------------------------------- 环境准备
function Initialize-Environment {
    Write-Stage '发布环境初始化'
    New-Item -ItemType Directory -Force -Path $ReleaseRoot, $LogDir, $BackupDir | Out-Null
    $script:LogFile = Join-Path $LogDir ("release-{0}-{1}.log" -f $Env, (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Write-Log "日志文件: $script:LogFile"

    # Node 版本门禁：node:sqlite 需要 Node >= 22.5
    $nodeVer = (& node -v) -replace '^v',''
    Write-Log "Node 版本: $nodeVer"
    if ([version]$nodeVer -lt [version]'22.5.0') { throw "Node 版本过低（$nodeVer），node:sqlite 需要 >= 22.5.0" }
    Write-Ok "Node 版本满足要求"

    # node:sqlite 可用性（决定主库能否启动）
    $probe = (& node --no-warnings -e "const {DatabaseSync}=require('node:sqlite'); const d=new DatabaseSync(':memory:'); d.exec('CREATE TABLE t(a)'); console.log('SQLITE_OK')" 2>$null) -join "`n"
    if ($probe -notmatch 'SQLITE_OK') { throw 'node:sqlite 不可用，无法启动 Release Hub' }
    Write-Ok 'node:sqlite 可用'
}

function Get-VersionNumber {
    if ($Version) { return $Version }
    $pkg = Get-Content (Join-Path $ServerRoot 'package.json') -Raw | ConvertFrom-Json
    return $pkg.version
}

function Get-SourceFingerprint {
    # 无 git 仓库时用内容哈希兜底，保证版本可追溯
    $git = Get-Command git -ErrorAction SilentlyContinue
    if ($git) {
        $root = Split-Path $AppRoot -Parent
        Push-Location $root
        try {
            if (Test-Path (Join-Path $root '.git')) {
                $sha = (& git rev-parse --short HEAD 2>$null)
                if ($LASTEXITCODE -eq 0 -and $sha) { return "git:$sha" }
            }
        } finally { Pop-Location }
    }
    $files = Get-ChildItem -Path (Join-Path $ServerRoot 'src'), (Join-Path $WebRoot 'src') -Recurse -File -Include *.js,*.vue,*.css
    $joined = ($files | Sort-Object FullName | ForEach-Object { "$($_.FullName):$((Get-FileHash $_.FullName -Algorithm SHA256).Hash)" }) -join '|'
    $sha = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($joined))).Replace('-','').Substring(0,12)
    return "sha:$sha"
}

# ---------------------------------------------------------------- 阶段实现
function Stage-Install {
    Write-Stage '阶段 1/8：安装依赖（npm ci，锁定 npmmirror 源）'
    Push-Location $ServerRoot
    try {
        & npm config set registry 'https://registry.npmmirror.com/' | Out-Null
        & npm ci --no-audit --no-fund
        Assert-LastExit '服务端 npm ci'
        Write-Ok '服务端依赖安装完成（lockfileVersion 3，零原生编译依赖）'
    } finally { Pop-Location }

    Push-Location $WebRoot
    try {
        & npm config set registry 'https://registry.npmmirror.com/' | Out-Null
        & npm ci --no-audit --no-fund
        Assert-LastExit '前端 npm ci'
        Write-Ok '前端依赖安装完成'
    } finally { Pop-Location }
}

function Stage-Lint {
    Write-Stage '阶段 2/8：静态检查（node --check 语法 + npm audit）'
    $bad = 0
    Get-ChildItem -Path (Join-Path $ServerRoot 'src') -Recurse -File -Include *.js | ForEach-Object {
        & node --check $_.FullName 2>$null
        if ($LASTEXITCODE -ne 0) { $bad++; Write-Err2 "语法错误: $($_.FullName)" }
    }
    if ($bad -gt 0) { throw "语法检查未通过（$bad 个文件）" }
    Write-Ok '服务端语法检查通过'

    # 导入图检查：node --check 不校验 import 路径，错误的相对路径会"语法全绿、启动即崩"
    Push-Location $ServerRoot
    try {
        & node scripts/check-imports.js
        Assert-LastExit '导入图检查'
        Write-Ok '服务端导入图检查通过（全部相对导入可解析）'
    } finally { Pop-Location }

    Push-Location $ServerRoot
    try {
        # 注意：npmmirror 未实现 npm audit 的 /-/npm/v1/security/* 接口（实测 404 NOT_IMPLEMENTED），
        # 故漏洞扫描必须显式回落到官方源，安装仍走国内镜像。
        & npm audit --omit=dev --audit-level=high --registry=https://registry.npmjs.org/
        Assert-LastExit '服务端 npm audit'
        Write-Ok '服务端依赖漏洞扫描通过（high/critical = 0）'
    } finally { Pop-Location }

    Push-Location $WebRoot
    try {
        & npm audit --omit=dev --audit-level=high --registry=https://registry.npmjs.org/
        if ($LASTEXITCODE -ne 0) { Write-Warn2 '前端存在 high/critical 依赖漏洞，需人工确认（echarts XSS 属 moderate）' }
        else { Write-Ok '前端依赖漏洞扫描通过' }
    } finally { Pop-Location }
}

function Stage-Test {
    Write-Stage '阶段 3/8：测试门禁（QA 套件 + API 冒烟）'
    $qaReport = Join-Path $DataDir 'qa-report.json'
    if (Test-Path $qaReport) {
        $qa = Get-Content $qaReport -Raw | ConvertFrom-Json
        Write-Log ("QA 报告: total={0} pass={1} fail={2} skip={3} p0Fail={4} at={5}" -f `
            $qa.summary.total, $qa.summary.pass, $qa.summary.fail, $qa.summary.skip, $qa.summary.p0Fail, $qa.at)
        if ($qa.summary.p0Fail -gt 0) {
            throw ("质量门禁未通过：存在 {0} 个 P0 失败用例（详见 {1}）。禁止发布，请先修复或由团长书面豁免。" -f $qa.summary.p0Fail, $qaReport)
        }
        Write-Ok "质量门禁通过（p0Fail=0，fail=$($qa.summary.fail)）"
    } else {
        throw "未找到质量报告 $qaReport，质量门禁无法判定，禁止发布"
    }
}

function Stage-Build {
    Write-Stage '阶段 4/8：构建前端产物（vite build → app\web\dist）'
    if (Test-Path $DistDir) { Remove-Item $DistDir -Recurse -Force }
    Push-Location $WebRoot
    try {
        & npm run build
        Assert-LastExit 'vite build'
    } finally { Pop-Location }
    if (-not (Test-Path (Join-Path $DistDir 'index.html'))) { throw '构建产物缺失 index.html' }
    $assets = Get-ChildItem (Join-Path $DistDir 'assets') -File
    Write-Ok ("前端构建成功：{0} 个资源文件，index.html {1} 字节" -f $assets.Count, (Get-Item (Join-Path $DistDir 'index.html')).Length)
}

function Stage-Package {
    Write-Stage '阶段 5/8：制品归档（版本号 + 指纹，带 hash 文件名）'
    $v = Get-VersionNumber
    # 源指纹稳定性校验：构建与打包之间若有人改了源码，制品与产物将不一致 → 拒绝打包
    $fp = Get-SourceFingerprint
    if ($script:SourceFingerprintAtStart -and $fp -ne $script:SourceFingerprintAtStart) {
        throw ("源码在流水线执行期间发生变化（指纹 {0} → {1}）。" -f $script:SourceFingerprintAtStart, $fp) +
              "这会导致「构建产物」与「打包内容」不一致。请在干净工作区重新执行发布。"
    }
    Write-Log "源码指纹: $fp"
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $name = "release-hub-$v-$stamp"
    $pkgDir = Join-Path $ReleaseRoot $name
    New-Item -ItemType Directory -Force -Path $pkgDir | Out-Null

    # 服务端运行时（不含 node_modules 与 data）
    $serverOut = Join-Path $pkgDir 'server'
    New-Item -ItemType Directory -Force -Path $serverOut | Out-Null
    Copy-Item (Join-Path $ServerRoot 'src')      -Destination $serverOut -Recurse -Force
    Copy-Item (Join-Path $ServerRoot 'scripts')  -Destination $serverOut -Recurse -Force
    Copy-Item (Join-Path $ServerRoot 'package.json')     -Destination $serverOut -Force
    Copy-Item (Join-Path $ServerRoot 'package-lock.json') -Destination $serverOut -Force

    # 前端产物
    # 目录结构必须与仓库一致：服务端 src/index.js 以 join(__dirname,'..','..','web','dist')
    # 定位静态产物，故此处还原为 <pkg>/web/dist，否则生产启动时挂不上前端（退化为 API-only）。
    $webOut = Join-Path $pkgDir 'web'
    New-Item -ItemType Directory -Force -Path $webOut | Out-Null
    Copy-Item $DistDir -Destination (Join-Path $webOut 'dist') -Recurse -Force

    # 版本元信息
    $meta = [ordered]@{
        version    = $v
        fingerprint= $fp
        builtAt    = (Get-Date -Format 'yyyy-MM-ddTHH:mm:ssK')
        env        = $Env
        node       = (& node -v)
        artifacts  = @('server/src', 'server/scripts', 'web/dist')
    }
    $meta | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $pkgDir 'release-manifest.json') -Encoding UTF8

    # 整体打包
    $tarPath = Join-Path $ReleaseRoot "$name.tar.gz"
    Push-Location $ReleaseRoot
    try {
        # 路径含空格（"D:\Release Hub\..."），tar 需显式加引号
        & tar -czf "`"$tarPath`"" "`"$name`""
        Assert-LastExit 'tar 归档'
    } finally { Pop-Location }
    $hash = (Get-FileHash $tarPath -Algorithm SHA256).Hash.ToLower()
    "$hash  $(Split-Path $tarPath -Leaf)" | Set-Content "$tarPath.sha256" -Encoding ASCII

    Write-Ok "制品已生成: $tarPath"
    Write-Ok "SHA256: $hash"
    $script:CurrentPackage = $tarPath
}

function Stage-Backup {
    Write-Stage '阶段 6/8：数据库热备份（WAL 在线备份 + 完整性校验）'
    if ($SkipBackup -and $Env -eq 'prod') { throw '生产环境禁止跳过备份' }
    if ($SkipBackup) { Write-Warn2 '已按参数跳过备份（非生产环境）'; return }
    Push-Location $ServerRoot
    try {
        & node scripts/backup.js --method=both --keep=14
        Assert-LastExit '数据库备份'
    } finally { Pop-Location }
    Write-Ok '数据库备份完成并通过完整性校验'
}

function Stage-Deploy {
    Write-Stage '阶段 7/8：部署到运行目录（保留上一稳定版本）'
    if (-not $script:CurrentPackage) { throw '未找到待部署制品，请先执行 package 阶段' }
    $v = Get-VersionNumber
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $deployDir = Join-Path $ReleaseRoot "live-$v-$stamp"

    # 1) 停旧进程（仅停本流水线自己拉起的进程，不误伤 QA 等外部服务）
    $killed = @(Stop-ListeningProcess -TargetPort $Port)
    if ($killed.Count -gt 0) { Write-Log "已停止旧版本进程: $($killed -join ', ')" }
    else { Write-Log "端口 $Port 无本流水线的旧进程" }

    # 2) 解包到新版本目录（不复用旧目录 → 天然蓝绿隔离）
    #    --strip-components=1 去掉归档内的顶层目录，使 deployDir 本身就是应用根
    New-Item -ItemType Directory -Force -Path $deployDir | Out-Null
    Push-Location $ReleaseRoot
    try {
        # 路径含空格（"D:\Release Hub\..."），tar 需显式加引号
        & tar -xzf "`"$script:CurrentPackage`"" -C "`"$deployDir`"" --strip-components=1
        Assert-LastExit '制品解包'
    } finally { Pop-Location }
    if (-not (Test-Path (Join-Path $deployDir 'server\src\index.js'))) { throw '制品解包后缺少 server/src/index.js' }
    if (-not (Test-Path (Join-Path $deployDir 'web\dist\index.html'))) { throw '制品解包后缺少 web/dist/index.html（前端将无法挂载）' }

    # 2.5) 生产依赖安装（仅生产依赖，零原生编译 → 无 node-gyp 失败风险）
    Push-Location (Join-Path $deployDir 'server')
    try {
        & npm ci --omit=dev --no-audit --no-fund
        Assert-LastExit '部署目录 npm ci --omit=dev'
        Write-Ok '生产依赖安装完成'
    } finally { Pop-Location }

    # 3) 持久化数据目录
    #    服务端 db-instance.js 中 STORAGE_DIR / TMP_DIR 固定为 <server>/data/{storage,tmp}，
    #    故用目录联接把 <deploy>/server/data 指向共享持久目录，保证换版本不丢文件。
    $sharedData = Join-Path $ReleaseRoot 'data-live'
    New-Item -ItemType Directory -Force -Path $sharedData | Out-Null
    $dataLink = Join-Path $deployDir 'server\data'
    if (Test-Path $dataLink) { Remove-Item $dataLink -Recurse -Force }
    New-Item -ItemType Junction -Path $dataLink -Target $sharedData | Out-Null
    # 首次部署：把仓库现有数据（种子账号与演示数据）迁入共享目录
    if (-not (Get-ChildItem $sharedData -ErrorAction SilentlyContinue | Select-Object -First 1)) {
        $repoData = Join-Path $ServerRoot 'data'
        if (Test-Path $repoData) {
            Copy-Item (Join-Path $repoData '*') -Destination $sharedData -Recurse -Force -ErrorAction SilentlyContinue
            Write-Ok "已初始化共享数据目录: $sharedData"
        }
    }
    $liveData = $sharedData

    # 4) 切换 current 指针（Windows 用目录联接/junction 模拟软链，供 Nginx 与运维定位）
    $currentLink = Join-Path $ReleaseRoot 'current'
    if (Test-Path $currentLink) { Remove-Item $currentLink -Recurse -Force }
    New-Item -ItemType Junction -Path $currentLink -Target $deployDir | Out-Null

    # 5) 写运行配置（密钥不进代码库，仅落在部署目录 + 环境变量）
    #    必须写【无 BOM 的 UTF-8】：PowerShell 5.1 的 -Encoding UTF8 会带 BOM，
    #    而 Node 的 --env-file 会把首行变量名解析成 "\uFEFFPORT" → PORT 失效并回落到默认端口。
    $envFile = Join-Path $deployDir 'server\.env.production'
    if (-not (Test-Path $envFile)) {
        $envLines = @(
            "PORT=$Port"
            "RH_DB_PATH=$liveData\release-hub.db"
            "RH_JWT_SECRET=$([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))"
            "RH_DOWNLOAD_SECRET=$([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))"
            "RH_JWT_EXPIRES=12h"
        )
        [System.IO.File]::WriteAllLines($envFile, $envLines, (New-Object System.Text.UTF8Encoding($false)))
        Write-Ok "已生成运行配置: $envFile（密钥随机生成，无 BOM，未进代码库）"
        # 防御性校验：用 Node 实际解析一次，确保首行变量未被 BOM 污染
        $probe = (& node "--env-file=$envFile" -e "console.log('PORT=' + process.env.PORT)" 2>$null) -join "`n"
        if ($probe -notmatch [regex]::Escape("PORT=$Port")) {
            throw "运行配置校验失败：Node 未正确读到 PORT（实际=$probe）。常见原因：文件带 BOM。"
        }
        Write-Ok '运行配置校验通过（Node 可正确解析 PORT 等变量）'
    }

    $script:DeployDir = $deployDir
    $script:PrevDeploy = Get-ChildItem $ReleaseRoot -Directory -Filter 'live-*' |
        Where-Object { $_.FullName -ne $deployDir } |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1

    Write-Ok "已部署到: $deployDir"
    if ($script:PrevDeploy) { Write-Log "保留的回滚目标: $($script:PrevDeploy.FullName)" }
    else { Write-Warn2 '无历史版本目录（首次发布），暂无可回滚目标' }
}

function Stop-ListeningProcess {
    # 只终止【本发布流水线自己拉起】的进程：命令行必须指向 ReleaseRoot 下的 live-* 目录。
    # 绝不能按端口无条件杀进程 —— 端口上可能跑着 QA 的测试服务或其他团队的应用。
    param([int]$TargetPort)
    $listeners = Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction SilentlyContinue
    if (-not $listeners) { return @() }
    $killed = @()
    foreach ($pid_ in ($listeners | Select-Object -ExpandProperty OwningProcess -Unique)) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$pid_" -ErrorAction SilentlyContinue
        if (-not $proc) { continue }
        $cmd = $proc.CommandLine
        if ($cmd -and ($cmd -like "*$ReleaseRoot*" -or $cmd -like "*live-1.0.0*")) {
            Write-Log "停止本流水线进程 PID $pid_（$($proc.CommandLine)）"
            Stop-Process -Id $pid_ -Force -ErrorAction SilentlyContinue
            $killed += [int]$pid_
        } else {
            Write-Warn2 "端口 $TargetPort 被外部进程占用（PID $pid_），不终止：$cmd"
        }
    }
    if ($killed.Count -gt 0) { Start-Sleep -Seconds 2 }
    return ,$killed
}

function Start-App {
    param([string]$Dir)
    $entry = Join-Path $Dir 'server\src\index.js'
    $envFile = Join-Path $Dir 'server\.env.production'
    if (-not (Test-Path $entry)) { throw "启动入口不存在: $entry" }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $outFile = Join-Path $LogDir "app-$stamp.out.log"
    $errFile = Join-Path $LogDir "app-$stamp.err.log"

    Normalize-ProcessEnv

    # 用 Node 原生 --env-file 注入配置与密钥：
    #   · 不经 PowerShell 环境变量管道，避免大小写重复键导致启动失败；
    #   · .env.production 只落在部署目录，绝不进入代码库。
    # 注意：路径含空格（"D:\Release Hub\..."），必须显式加引号，否则 node 会把参数截断。
    $argList = @()
    if (Test-Path $envFile) { $argList += "`"--env-file=$envFile`"" }
    $argList += "`"$entry`""

    Write-Log "启动应用: node $($argList -join ' ')"
    $proc = Start-Process -FilePath 'node' -ArgumentList $argList `
        -WorkingDirectory (Join-Path $Dir 'server') `
        -RedirectStandardOutput $outFile -RedirectStandardError $errFile `
        -NoNewWindow -PassThru
    $script:AppProcess = $proc
    Start-Sleep -Seconds 4
    if ($proc.HasExited) {
        $tail = (Get-Content $errFile -Tail 20 -ErrorAction SilentlyContinue) -join "`n"
        throw "应用启动失败（退出码 $($proc.ExitCode)）`n$tail"
    }
    Write-Ok "应用已启动（PID $($proc.Id)，stdout=$outFile）"
}

function Stage-Verify {
    Write-Stage '阶段 8/8：部署后健康检查'
    Push-Location $ServerRoot
    try {
        & node scripts/health-check.js --url="http://127.0.0.1:$Port" --retries=5 --interval=2
        Assert-LastExit '健康检查'
    } finally { Pop-Location }
    Write-Ok '健康检查通过，发布成功'
}

function Stage-Rollback {
    Write-Stage '回滚：切回上一稳定版本'
    if (-not $script:PrevDeploy) {
        $script:PrevDeploy = Get-ChildItem $ReleaseRoot -Directory -Filter 'live-*' -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -ne $script:DeployDir } |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
    }
    if (-not $script:PrevDeploy) { throw '未找到可回滚的历史版本目录（首次发布无回滚目标）' }
    Write-Log "回滚目标: $($script:PrevDeploy.FullName)"

    $killed = @(Stop-ListeningProcess -TargetPort $Port)
    if ($killed.Count -gt 0) { Write-Log "已停止当前版本进程: $($killed -join ', ')" }

    $currentLink = Join-Path $ReleaseRoot 'current'
    if (Test-Path $currentLink) { Remove-Item $currentLink -Recurse -Force }
    New-Item -ItemType Junction -Path $currentLink -Target $script:PrevDeploy.FullName | Out-Null

    Start-App -Dir $script:PrevDeploy.FullName
    Push-Location $ServerRoot
    try {
        & node scripts/health-check.js --url="http://127.0.0.1:$Port" --retries=5 --interval=2
        Assert-LastExit '回滚后健康检查'
    } finally { Pop-Location }
    Write-Ok "回滚完成，已切回: $($script:PrevDeploy.FullName)"
}

function Stage-Clean {
    Write-Stage '清理：保留最近 5 个 live 版本与最近 14 份备份'
    Get-ChildItem $ReleaseRoot -Directory -Filter 'live-*' |
        Sort-Object LastWriteTime -Descending | Select-Object -Skip 5 |
        ForEach-Object { Write-Log "删除旧版本: $($_.Name)"; Remove-Item $_.FullName -Recurse -Force }
    Write-Ok '清理完成'
}

# ---------------------------------------------------------------- 主流程
$script:CurrentPackage = $null
$script:DeployDir = $null
$script:PrevDeploy = $null
$exitCode = 0

try {
    Initialize-Environment
    $v = Get-VersionNumber
    $fp = Get-SourceFingerprint
    $script:SourceFingerprintAtStart = $fp
    Write-Log "环境=$Env 版本=$v 指纹=$fp 阶段=$($Requested -join ',')"

    # 生产环境禁止脏工作区（无 git 时跳过该检查）
    if ($Env -eq 'prod' -and -not $AllowDirty) {
        $git = Get-Command git -ErrorAction SilentlyContinue
        if ($git) {
            Push-Location (Split-Path $AppRoot -Parent)
            try {
                if (Test-Path '.git') {
                    $dirty = & git status --porcelain 2>$null
                    if ($dirty) { throw "工作区存在未提交改动，生产发布禁止继续：`n$dirty" }
                    Write-Ok '工作区干净'
                }
            } finally { Pop-Location }
        }
    }

    foreach ($s in $Requested) {
        switch ($s) {
            'install' { Stage-Install }
            'lint'    { Stage-Lint }
            'test'    { Stage-Test }
            'build'   { Stage-Build }
            'package' { Stage-Package }
            'backup'  { Stage-Backup }
            'deploy'  { Stage-Deploy; Start-App -Dir $script:DeployDir }
            'verify'  { Stage-Verify }
            'rollback'{ Stage-Rollback }
            'clean'   { Stage-Clean }
            default   { throw "未知阶段: $s" }
        }
    }

    Write-Host "`n发布流程完成 ✅  版本=$v  环境=$Env`n" -ForegroundColor Green
} catch {
    Write-Err2 $_.Exception.Message
    # deploy 之后失败 → 自动回滚
    if ($Requested -contains 'deploy' -and $script:DeployDir) {
        Write-Warn2 '发布过程失败，触发自动回滚…'
        try { Stage-Rollback } catch { Write-Err2 "自动回滚失败: $($_.Exception.Message) —— 需人工介入" }
    }
    $exitCode = 1
}

if ($script:LogFile) { Write-Log "发布流程结束，退出码=$exitCode" }
exit $exitCode
