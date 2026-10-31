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
$mathReady = $false
try {
    $mathPage = Invoke-WebRequest -Uri $mathUrl -UseBasicParsing -TimeoutSec 3
    $mathReady = $mathPage.Content.Contains('math-error-notebook')
} catch {}
if (-not $mathReady) {
    $mathPortableNode = Join-Path $mathRoot 'runtime\node.exe'
    $mathNode = if (Test-Path -LiteralPath $mathPortableNode) { $mathPortableNode } else { (Get-Command node -ErrorAction Stop).Source }
    $mathNext = Join-Path $mathRoot 'node_modules/next/dist/bin/next'
    if (-not (Test-Path -LiteralPath (Join-Path $mathRoot '.next/BUILD_ID'))) {
        throw 'Build missing. Run npm install and npm run build in this folder first.'
    }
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
