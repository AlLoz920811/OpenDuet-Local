# Start or verify the routine scheduler when the Windows API is already running.
$ErrorActionPreference = 'Stop'
$platform = (Resolve-Path (Join-Path $PSScriptRoot '../openbot')).Path
$entry = (Resolve-Path (Join-Path $platform 'worker/src/index.ts')).Path
$logDir = Join-Path $platform '.logs'

function Get-LocalRoutineWorker {
    # Match the same absolute Bun entry as start.sh and stop.sh, including Git Bash's slashes.
    Get-CimInstance Win32_Process -Filter "Name = 'bun.exe'" | Where-Object {
        if (-not $_.CommandLine) { return $false }
        $arguments = $_.CommandLine -replace '^(?:"[^"]*"|\S+)\s+', ''
        $arguments = $arguments -replace '^(?:(?:run|--watch|--env-file=(?:"[^"]+"|\S+))\s+)+', ''
        $arguments.Trim('"').Replace('/', '\') -eq $entry
    }
}

function Wait-NextSweep($statusUrl, $previous, $workerId) {
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        if ($workerId -and -not (Get-Process -Id $workerId -ErrorAction SilentlyContinue)) {
            throw "El worker se detuvo. Consulta los registros en $logDir."
        }
        $sweep = (Invoke-RestMethod -Uri $statusUrl -TimeoutSec 8 -MaximumRedirection 0).sweep
        if ($sweep.working -and $sweep.lastSweptAt -and $sweep.lastSweptAt -ne $previous) {
            return $sweep.lastSweptAt
        }
        Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $deadline)
}

Push-Location -LiteralPath $platform
try {
    # Bun loads this checkout's .env itself. Only its executable and the local API URL are returned.
    $runtimeJson = @'
const url = URL.parse(process.env.SERVER_INTERNAL_URL ?? '');
if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
  throw new Error('Expected a local SERVER_INTERNAL_URL without credentials');
}
console.log(JSON.stringify({exe: process.execPath, url: url.href.replace(/\/+$/, '')}));
'@ | & bun -
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo resolver Bun o la URL local del servidor.' }
    $runtime = $runtimeJson | ConvertFrom-Json
    $statusUrl = "$($runtime.url)/api/routines"
    $before = (Invoke-RestMethod -Uri $statusUrl -TimeoutSec 8 -MaximumRedirection 0).sweep
    if ($null -eq $before) { throw 'No se pudo obtener el estado del programador desde la API local.' }

    $null = [IO.Directory]::CreateDirectory($logDir)
    # A file handle is released on process exit, including after an interrupted launch.
    $lockPath = Join-Path $logDir 'routine-worker-start.lock'
    $launchLock = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(55)
    do {
        try { $launchLock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
        catch [IO.IOException] {
            if ([DateTime]::UtcNow -ge $deadline) { throw }
            Start-Sleep -Milliseconds 200
        }
    } until ($launchLock)
    try {
        $existing = @(Get-LocalRoutineWorker)
        if ($existing.Count -gt 1) { throw 'Hay varios workers de rutinas de este proyecto. Revisa los procesos existentes.' }
        if ($existing.Count -eq 1) {
            $workerId = $existing[0].ProcessId
        } else {
            # The API may already be served by a scheduler launched in watch mode or on another host.
            if ($before.working -and (Wait-NextSweep $statusUrl $before.lastSweptAt $null)) {
                Write-Output 'El programador existente sigue registrando latidos.'
                return
            }
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
            $startOptions = @{
                FilePath = $runtime.exe
                ArgumentList = '"' + $entry + '"'
                WorkingDirectory = $platform
                WindowStyle = 'Hidden'
                RedirectStandardOutput = Join-Path $logDir "worker-$stamp.log"
                RedirectStandardError = Join-Path $logDir "worker-$stamp.error.log"
                PassThru = $true
            }
            $worker = Start-Process @startOptions
            $workerId = $worker.Id
        }
    } finally {
        $launchLock.Dispose()
    }

    $heartbeat = Wait-NextSweep $statusUrl $before.lastSweptAt $workerId
    if (-not $heartbeat) { throw "El worker $workerId sigue sin registrar un latido nuevo. Consulta $logDir." }
    Write-Output "Programador de rutinas activo (PID $workerId). Latido: $heartbeat."
} finally {
    Pop-Location
}
