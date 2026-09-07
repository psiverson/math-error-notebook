param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$mathRoot = $PSScriptRoot
$mathUrl = 'http://127.0.0.1:3210'
$mathReady = $false
try {
    $mathPage = Invoke-WebRequest -Uri $mathUrl -UseBasicParsing -TimeoutSec 3
    $mathReady = $mathPage.Content.Contains('math-error-notebook')
} catch {}
if (-not $mathReady) {
    $mathNode = (Get-Command node -ErrorAction Stop).Source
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
if (-not $NoBrowser) { Start-Process $mathUrl }
