param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$mathRoot = $PSScriptRoot
$mathLogDir = Join-Path $mathRoot 'tmp'
New-Item -ItemType Directory -Path $mathLogDir -Force | Out-Null
Start-Transcript -Path (Join-Path $mathLogDir 'launcher.log') -Append | Out-Null
trap {
    Write-Host ($_ | Out-String) -ForegroundColor Red
    Stop-Transcript -ErrorAction SilentlyContinue | Out-Null
    Read-Host 'Startup failed. Press Enter to close'
    exit 1
}
$env:NEXT_TELEMETRY_DISABLED = '1'
# The application resolves the current desktop or CLI runtime automatically.
# Preserve CODEX_BINARY only when the user explicitly configured it.
$mathUrl = 'http://127.0.0.1:3210'
# Build before probing the server: an existing server may serve an older build.
$mathPortableNode = Join-Path $mathRoot 'runtime\node.exe'
$mathNode = if (Test-Path -LiteralPath $mathPortableNode) { $mathPortableNode } else { (Get-Command node -ErrorAction Stop).Source }
$mathNext = Join-Path $mathRoot 'node_modules/next/dist/bin/next'
$mathBuildId = Join-Path $mathRoot '.next/BUILD_ID'
$mathBuildStamp = Join-Path $mathRoot '.next/launcher-source.sha256'
$mathInputs = @(
    # verification/ holds the model adapters that are bundled into the server build.
    foreach ($mathDirectory in @('app', 'lib', 'public', 'verification')) {
        $mathSourcePath = Join-Path $mathRoot $mathDirectory
        if (Test-Path -LiteralPath $mathSourcePath) {
            Get-ChildItem -LiteralPath $mathSourcePath -Recurse -File
        }
    }
    Get-ChildItem -LiteralPath $mathRoot -File | Where-Object {
        $_.Name -match '^(package(-lock)?\.json|next\.config\..+|tsconfig\.json|\.env.*)$'
    }
) | Sort-Object FullName
$mathFingerprintText = ($mathInputs | ForEach-Object {
    $_.FullName.Substring($mathRoot.Length) + ':' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
}) -join "`n"
$mathHasher = [System.Security.Cryptography.SHA256]::Create()
try { $mathFingerprint = [BitConverter]::ToString($mathHasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($mathFingerprintText))) }
finally { $mathHasher.Dispose() }
function Get-MathPortOwner {
    $mathPids = @()
    try {
        $mathPids = @(Get-NetTCPConnection -LocalPort 3210 -State Listen -ErrorAction Stop | Select-Object -ExpandProperty OwningProcess)
    } catch {
        foreach ($mathLine in (& netstat.exe -ano | Select-String ':3210')) {
            $mathParts = ([string]$mathLine).Trim() -split '\s+'
            if ($mathParts.Count -ge 5 -and $mathParts[1] -like '*:3210' -and $mathParts[3] -eq 'LISTENING') { $mathPids += [int]$mathParts[4] }
        }
    }
    return @($mathPids | Where-Object { $_ -gt 0 } | Sort-Object -Unique)
}
function Stop-MathServer {
    for ($mathPass = 0; $mathPass -lt 4; $mathPass++) {
        $mathOwners = @(Get-MathPortOwner)
        if (-not $mathOwners.Count) { return }
        foreach ($mathOwner in $mathOwners) {
            $mathProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $mathOwner" -ErrorAction SilentlyContinue
            $mathCommand = [string]$mathProcess.CommandLine
            $mathRootPattern = $mathRoot.Replace('/', '\').ToLowerInvariant() + '\'
            if ($mathCommand -notmatch 'next' -or -not $mathCommand.Replace('/', '\').ToLowerInvariant().Contains($mathRootPattern)) {
                throw 'Port 3210 belongs to a process that cannot be verified as this project. Close its server window, then launch again. No process was stopped.'
            }
            Write-Host 'Stopping the previous server of this project...'
            Stop-Process -Id $mathOwner -ErrorAction Stop
            Wait-Process -Id $mathOwner -Timeout 15 -ErrorAction SilentlyContinue
        }
        Start-Sleep -Milliseconds 500
    }
    if (@(Get-MathPortOwner).Count) { throw 'The previous server did not release port 3210. Close its window, then launch again.' }
}
$mathNeedsBuild = -not (Test-Path -LiteralPath $mathBuildId)
if (-not (Test-Path -LiteralPath $mathBuildStamp)) { $mathNeedsBuild = $true }
elseif ((Get-Content -LiteralPath $mathBuildStamp -Raw).Trim() -ne $mathFingerprint) { $mathNeedsBuild = $true }
$mathMustStart = $false
if ($mathNeedsBuild) {
    Write-Host 'Source changed. Preparing a fresh production build...'
    # Stop the running server first: it serves files from .next while the build rewrites them.
    Stop-MathServer
    Push-Location $mathRoot
    try {
        $mathTimer = [Diagnostics.Stopwatch]::StartNew()
        & $mathNode $mathNext build
        if ($LASTEXITCODE -ne 0) { throw 'Build failed. See tmp/launcher.log. The previous server was stopped, so the app will stay closed until a build succeeds.' }
        Set-Content -LiteralPath $mathBuildStamp -Value $mathFingerprint -Encoding ASCII
        Write-Host ("Build finished in {0:n0}s." -f $mathTimer.Elapsed.TotalSeconds)
    } finally { Pop-Location }
    $mathMustStart = $true
}
$mathReady = $false
if (-not $mathMustStart) {
    try {
        $mathPage = Invoke-WebRequest -Uri $mathUrl -UseBasicParsing -TimeoutSec 3
        $mathReady = $mathPage.Content.Contains('math-error-notebook')
    } catch {}
    if (-not $mathReady) { $mathMustStart = $true }
}
if ($mathMustStart) {
    $mathLogDir = Join-Path $mathRoot 'tmp'
    New-Item -ItemType Directory -Path $mathLogDir -Force | Out-Null
    Start-Process -FilePath $mathNode -ArgumentList @(('"' + $mathNext + '"'), 'start', '--hostname', '127.0.0.1', '--port', '3210') -WorkingDirectory $mathRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $mathLogDir 'server.stdout.log') -RedirectStandardError (Join-Path $mathLogDir 'server.stderr.log') | Out-Null
    for ($mathAttempt = 0; $mathAttempt -lt 30; $mathAttempt++) {
        try {
            $mathPage = Invoke-WebRequest -Uri $mathUrl -UseBasicParsing -TimeoutSec 1
            if ($mathPage.Content.Contains('math-error-notebook')) { $mathReady = $true; break }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    if (-not $mathReady) { throw 'Could not start the local app. See tmp/server.stderr.log.' }
}
if (-not $NoBrowser) {
    $mathBrowser = @(
        'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
        'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
        'C:\Program Files\Google\Chrome\Application\chrome.exe'
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($mathBrowser) { Start-Process -FilePath $mathBrowser -ArgumentList @('--new-window', $mathUrl) }
    else { Start-Process $mathUrl }
    Write-Host "Opened $mathUrl"
}
Stop-Transcript | Out-Null
