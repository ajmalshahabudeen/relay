<#
.SYNOPSIS
    Relay Server one-click Docker launcher for Windows (Kiri-first, Docker-compatible).
.DESCRIPTION
    Validates Kiri/Docker, generates .env.docker secrets on first run, checks port
    conflicts (38490 / 38491), builds images, launches the Compose stack, and verifies
    health endpoints with structured try/catch/finally error handling and diagnostics.
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $PSScriptRoot
$ComposeFile = Join-Path $ScriptDir "compose.yaml"
$ComposeDevFile = Join-Path $ScriptDir "compose.dev.yaml"
$EnvFile = Join-Path $ScriptDir ".env.docker"
$EnvExample = Join-Path $ScriptDir ".env.docker.example"
$ProjectName = "relay-server"

$Mode = "prod"
$Action = "up"
$Rebuild = $false
$NoBuild = $false
$DockerContext = ""
$StackStarted = $false

function Write-Info([string]$Message) { Write-Host "[INFO] $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host "[OK]   $Message" -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host "[WARN] $Message" -ForegroundColor Yellow }
function Write-Err([string]$Message)  { Write-Host "[ERR]  $Message" -ForegroundColor Red }

function Show-Help {
    @"
Relay Server Docker Launcher (Windows / Kiri / Docker Compose)

Usage:
  start-relay-server.bat [options]

Options:
  --dev, -Dev            Run with compose.dev.yaml hot-reload overrides
  --rebuild, -Rebuild    Rebuild Docker images with --no-cache before starting
  --no-build, -NoBuild   Skip building images (faster restart)
  --down, -Down          Stop and remove Relay Server containers (keeps volumes/data)
  --logs, -Logs          Follow logs for running Relay Server services
  --status, -Status      Show container status, exposed ports, and health endpoints
  --no-pause, -NoPause   Skip pause prompt in start-relay-server.bat
  -h, --help, -Help      Show this help message

External ports (only Next.js and FastAPI are exposed):
  Next.js Web:  http://localhost:38490  (NEXTJS_PORT)
  FastAPI API:  http://localhost:38491  (FASTAPI_PORT)
Internal-only services on relay-net: postgres, redis, worker, health-monitor
"@ | Write-Host
}

function Parse-Arguments([string[]]$RawArgs) {
    foreach ($arg in $RawArgs) {
        switch ($arg.ToLowerInvariant()) {
            "--dev"      { $script:Mode = "dev" }
            "-dev"       { $script:Mode = "dev" }
            "--rebuild"  { $script:Rebuild = $true }
            "-rebuild"   { $script:Rebuild = $true }
            "--no-build" { $script:NoBuild = $true }
            "-nobuild"   { $script:NoBuild = $true }
            "--down"     { $script:Action = "down" }
            "-down"      { $script:Action = "down" }
            "--logs"     { $script:Action = "logs" }
            "-logs"      { $script:Action = "logs" }
            "--status"   { $script:Action = "status" }
            "-status"    { $script:Action = "status" }
            "--no-pause" { }
            "-nopause"   { }
            "-h"         { Show-Help; exit 0 }
            "--help"     { Show-Help; exit 0 }
            "-help"      { Show-Help; exit 0 }
            default {
                throw "Unknown option: '$arg'. Run with --help for supported flags."
            }
        }
    }

    if ($script:Rebuild -and $script:NoBuild) {
        throw "Cannot use --rebuild and --no-build together."
    }
}

function Get-DockerArgs([string[]]$Tail) {
    $result = @()
    if ($script:DockerContext) {
        $result += @("--context", $script:DockerContext)
    }
    $result += $Tail
    return $result
}

function Invoke-DockerQuiet([string[]]$DockerArgs) {
    $fullArgs = Get-DockerArgs $DockerArgs
    $output = $null
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $output = & docker @fullArgs 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevPref
    }
    return [pscustomobject]@{
        ExitCode = $code
        Output   = ($output | Out-String).Trim()
    }
}

function Invoke-Compose([string[]]$ComposeArgs, [switch]$AllowFailure) {
    $baseArgs = @("compose", "--project-name", $ProjectName, "--env-file", $EnvFile, "-f", $ComposeFile)
    if ($script:Mode -eq "dev") {
        $baseArgs += @("-f", $ComposeDevFile)
    }
    $fullArgs = Get-DockerArgs ($baseArgs + $ComposeArgs)
    & docker @fullArgs
    $code = $LASTEXITCODE
    if (-not $AllowFailure -and $code -ne 0) {
        throw "docker compose command failed (exit code $code): docker $($fullArgs -join ' ')"
    }
    return $code
}

function New-HexSecret([int]$ByteCount = 24) {
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes) -replace "-", "").ToLowerInvariant()
}

function Read-EnvMap([string]$Path) {
    $map = @{}
    if (-not (Test-Path -LiteralPath $Path)) {
        return $map
    }
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -match '^\s*([^#=]+?)=(.*)$') {
            $k = $Matches[1].Trim()
            $v = $Matches[2].Trim()
            if ($v.Length -ge 2 -and $v.StartsWith('"') -and $v.EndsWith('"')) {
                $v = $v.Substring(1, $v.Length - 2)
            }
            $map[$k] = $v
        }
    }
    return $map
}

function Set-EnvValue([string]$Path, [string]$Key, [string]$Value) {
    $lines = [System.Collections.Generic.List[string]]::new()
    if (Test-Path -LiteralPath $Path) {
        foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
            $lines.Add($line)
        }
    }
    $found = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i].StartsWith("$Key=")) {
            $lines[$i] = "$Key=$Value"
            $found = $true
            break
        }
    }
    if (-not $found) {
        $lines.Add("$Key=$Value")
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllLines($Path, $lines, $utf8NoBom)
}

function Ensure-EnvFile {
    if (-not (Test-Path -LiteralPath $EnvExample)) {
        throw "Missing template file: $EnvExample"
    }

    if (-not (Test-Path -LiteralPath $EnvFile)) {
        Write-Info "Creating .env.docker from .env.docker.example with generated random secrets..."
        Copy-Item -LiteralPath $EnvExample -Destination $EnvFile
    }

    $envMap = Read-EnvMap $EnvFile
    $updated = $false

    $secretSpecs = @(
        @{ Key = "POSTGRES_PASSWORD"; Bytes = 24 },
        @{ Key = "REDIS_PASSWORD"; Bytes = 24 },
        @{ Key = "BETTER_AUTH_SECRET"; Bytes = 32 },
        @{ Key = "OPS_API_TOKEN"; Bytes = 32 },
        @{ Key = "STORAGE_ENCRYPTION_KEY"; Bytes = 32 },
        @{ Key = "TURN_SECRET"; Bytes = 32 }
    )

    foreach ($spec in $secretSpecs) {
        $val = if ($envMap.ContainsKey($spec.Key)) { $envMap[$spec.Key] } else { "" }
        if ([string]::IsNullOrWhiteSpace($val) -or $val.StartsWith("replace-with-") -or $val.StartsWith("change-me-")) {
            Set-EnvValue -Path $EnvFile -Key $spec.Key -Value (New-HexSecret -ByteCount $spec.Bytes)
            $updated = $true
        }
    }

    if ($updated) {
        Write-Ok "Generated strong random secrets in $EnvFile"
    } else {
        Write-Ok "Using existing $EnvFile"
    }
}

function Assert-RequiredFiles {
    $required = @(
        $ComposeFile,
        (Join-Path $ScriptDir "Dockerfile.web"),
        (Join-Path $ScriptDir "backend\Dockerfile"),
        (Join-Path $ScriptDir "redis-start.sh"),
        $EnvExample
    )
    if ($script:Mode -eq "dev") {
        $required += $ComposeDevFile
    }
    foreach ($file in $required) {
        if (-not (Test-Path -LiteralPath $file)) {
            throw "Required file missing: $file"
        }
    }
}

function Connect-ContainerEngine {
    $env:COMPOSE_CONVERT_WINDOWS_PATHS = "1"

    $dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
    if (-not $dockerCmd) {
        throw "Docker CLI ('docker') was not found on PATH. Install Kiri (https://docs.runkiri.com/) and retry."
    }

    $kiriCtxCheck = Invoke-DockerQuiet @("context", "inspect", "kiri")
    if ($kiriCtxCheck.ExitCode -eq 0) {
        $script:DockerContext = "kiri"
        Write-Info "Detected Kiri Docker context ('kiri')."
    } else {
        $script:DockerContext = ""
        Write-Warn "Kiri context ('kiri') not found; using default Docker context."
    }

    $infoCheck = Invoke-DockerQuiet @("info")
    if ($infoCheck.ExitCode -ne 0) {
        $kiriCmd = Get-Command kiri -ErrorAction SilentlyContinue
        if ($script:DockerContext -eq "kiri" -and $kiriCmd) {
            Write-Warn "Kiri engine is not responding; attempting 'kiri start'..."
            $prevPref = $ErrorActionPreference
            $ErrorActionPreference = "Continue"
            try {
                & kiri start 2>&1 | Out-Host
                if ($LASTEXITCODE -ne 0) {
                    & kiri engine start 2>&1 | Out-Host
                }
            } finally {
                $ErrorActionPreference = $prevPref
            }

            $ready = $false
            for ($attempt = 1; $attempt -le 30; $attempt++) {
                Start-Sleep -Seconds 2
                $retry = Invoke-DockerQuiet @("info")
                if ($retry.ExitCode -eq 0) {
                    $ready = $true
                    break
                }
            }
            if (-not $ready) {
                throw "Kiri engine did not become ready within 60 seconds. Run 'kiri doctor' to diagnose."
            }
            Write-Ok "Kiri engine is ready."
        } else {
            throw "Container engine is not reachable ($($infoCheck.Output)). Start Kiri or Docker and retry."
        }
    }

    $composeCheck = Invoke-DockerQuiet @("compose", "version")
    if ($composeCheck.ExitCode -ne 0) {
        throw "Docker Compose v2 plugin is unavailable: $($composeCheck.Output)"
    }

    $verCheck = Invoke-DockerQuiet @("version", "--format", "{{.Server.Version}}")
    $engineVersion = if ($verCheck.ExitCode -eq 0 -and $verCheck.Output) { $verCheck.Output } else { "unknown" }
    $ctxLabel = if ($script:DockerContext) { $script:DockerContext } else { "default" }
    Write-Ok "Connected to container engine (context='$ctxLabel', version='$engineVersion')."
}

function Test-PortOwnedByContainer([int]$Port, [string]$ContainerName) {
    $res = Invoke-DockerQuiet @("port", $ContainerName)
    if ($res.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($res.Output)) {
        return $false
    }
    return ($res.Output -match ":$Port(\r?\n|$)")
}

function Test-PortListening([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
        $connected = $async.AsyncWaitHandle.WaitOne(400, $false)
        if ($connected -and $client.Connected) {
            $client.EndConnect($async)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
        $client.Dispose()
    }
}

function Assert-PortsAvailable([int]$NextPort, [int]$ApiPort) {
    if ($NextPort -eq $ApiPort) {
        throw "NEXTJS_PORT and FASTAPI_PORT cannot be the same ($NextPort)."
    }

    if ((Test-PortListening $NextPort) -and -not (Test-PortOwnedByContainer -Port $NextPort -ContainerName "relay-server-web")) {
        throw "Port $NextPort (Next.js) is already in use by another process or container. Stop it or change NEXTJS_PORT in $EnvFile."
    }

    if ((Test-PortListening $ApiPort) -and -not (Test-PortOwnedByContainer -Port $ApiPort -ContainerName "relay-server-api")) {
        throw "Port $ApiPort (FastAPI) is already in use by another process or container. Stop it or change FASTAPI_PORT in $EnvFile."
    }
}

function Wait-HttpEndpoint([string]$Label, [string]$Url, [int]$TimeoutSeconds = 90) {
    Write-Info "Waiting for $Label at $Url ..."
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec 3 -UseBasicParsing
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
                Write-Ok "$Label is responding."
                return $true
            }
        } catch {
            # Keep polling until timeout expires
        }
        Start-Sleep -Seconds 2
    }
    Write-Err "$Label failed to respond at $Url within ${TimeoutSeconds}s."
    return $false
}

function Write-Diagnostics {
    if (-not (Test-Path -LiteralPath $EnvFile) -or -not (Test-Path -LiteralPath $ComposeFile)) {
        return
    }
    Write-Warn "Collecting Relay Server container diagnostics..."
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        Invoke-Compose @("ps", "-a") -AllowFailure | Out-Null
        foreach ($svc in @("db-push", "postgres", "redis", "api", "worker", "health-monitor", "web")) {
            $cidResult = Invoke-DockerQuiet @(
                "compose", "--project-name", $ProjectName,
                "--env-file", $EnvFile, "-f", $ComposeFile,
                "ps", "-a", "-q", $svc
            )
            if ($cidResult.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($cidResult.Output)) {
                $cid = ($cidResult.Output -split '\r?\n')[0].Trim()
                $stateResult = Invoke-DockerQuiet @(
                    "inspect", "-f",
                    "{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.State.ExitCode}}",
                    $cid
                )
                $state = $stateResult.Output
                if ($state -ne "running|healthy|0" -and $state -ne "exited|none|0") {
                    Write-Warn "Recent logs for service '$svc' (state=$state):"
                    Invoke-Compose @("logs", "--no-color", "--tail=40", $svc) -AllowFailure | Out-Null
                }
            }
        }
    } finally {
        $ErrorActionPreference = $prevPref
    }
}

$ExitCode = 0

try {
    Parse-Arguments $args
    Assert-RequiredFiles
    Connect-ContainerEngine
    Ensure-EnvFile

    $envMap = Read-EnvMap $EnvFile
    $nextPort = if ($envMap.ContainsKey("NEXTJS_PORT") -and $envMap["NEXTJS_PORT"]) { [int]$envMap["NEXTJS_PORT"] } else { 38490 }
    $apiPort  = if ($envMap.ContainsKey("FASTAPI_PORT") -and $envMap["FASTAPI_PORT"]) { [int]$envMap["FASTAPI_PORT"] } else { 38491 }

    switch ($Action) {
        "down" {
            Write-Info "Stopping Relay Server stack (volumes preserved)..."
            Invoke-Compose @("down", "--remove-orphans") | Out-Null
            Write-Ok "Relay Server stopped."
            break
        }
        "logs" {
            Write-Info "Streaming Relay Server logs (Ctrl+C to exit)..."
            Invoke-Compose @("logs", "-f", "--tail=100") | Out-Null
            break
        }
        "status" {
            Invoke-Compose @("ps", "-a") -AllowFailure | Out-Null
            Write-Host ""
            [void](Wait-HttpEndpoint -Label "Next.js Health" -Url "http://127.0.0.1:$nextPort/api/health" -TimeoutSeconds 5)
            [void](Wait-HttpEndpoint -Label "FastAPI Health" -Url "http://127.0.0.1:$apiPort/health" -TimeoutSeconds 5)
            [void](Wait-HttpEndpoint -Label "FastAPI Ready"  -Url "http://127.0.0.1:$apiPort/ready" -TimeoutSeconds 5)
            break
        }
        "up" {
            Assert-PortsAvailable -NextPort $nextPort -ApiPort $apiPort

            Write-Info "Validating Compose configuration ($Mode mode)..."
            Invoke-Compose @("config", "-q") | Out-Null
            Write-Ok "Compose configuration is valid."

            if (-not $NoBuild) {
                $buildArgs = @("build")
                if ($Rebuild) {
                    $buildArgs += "--no-cache"
                }
                Write-Info "Building Relay Server Docker images..."
                Invoke-Compose $buildArgs | Out-Null
                Write-Ok "Docker images built successfully."
            } else {
                Write-Info "Skipping Docker image build (--no-build)."
            }

            $StackStarted = $true
            Write-Info "Starting Relay Server services (postgres, redis, db-push, api, worker, health-monitor, web)..."
            Invoke-Compose @("up", "-d", "--remove-orphans") | Out-Null

            if (-not (Wait-HttpEndpoint -Label "FastAPI Health" -Url "http://127.0.0.1:$apiPort/health" -TimeoutSeconds 90)) {
                throw "FastAPI service did not become healthy."
            }
            if (-not (Wait-HttpEndpoint -Label "FastAPI Ready" -Url "http://127.0.0.1:$apiPort/ready" -TimeoutSeconds 60)) {
                throw "FastAPI readiness check (Postgres/Redis) failed."
            }
            if (-not (Wait-HttpEndpoint -Label "Next.js Health" -Url "http://127.0.0.1:$nextPort/api/health" -TimeoutSeconds 90)) {
                throw "Next.js service did not become healthy."
            }
            if (-not (Wait-HttpEndpoint -Label "Next.js Ready" -Url "http://127.0.0.1:$nextPort/api/ready" -TimeoutSeconds 60)) {
                throw "Next.js readiness check (Postgres/FastAPI) failed."
            }

            Write-Host ""
            Write-Host "============================================================" -ForegroundColor White
            Write-Host "  Relay Server is running ($Mode mode)" -ForegroundColor Green
            Write-Host "============================================================" -ForegroundColor White
            Write-Host "  Next.js Web:   http://localhost:$nextPort"
            Write-Host "  Web Health:    http://localhost:$nextPort/api/health"
            Write-Host "  Web Ready:     http://localhost:$nextPort/api/ready"
            Write-Host "  FastAPI API:   http://localhost:$apiPort"
            Write-Host "  API Docs:      http://localhost:$apiPort/docs"
            Write-Host "  API Ready:     http://localhost:$apiPort/ready"
            Write-Host "  Internal-only: postgres:5432, redis:6379, worker, health-monitor (relay-net)"
            Write-Host "============================================================" -ForegroundColor White
            break
        }
    }
} catch {
    $ExitCode = 1
    $errMsg = $_.Exception.Message
    Write-Err $errMsg
    if ($_.InvocationInfo -and $_.InvocationInfo.ScriptLineNumber) {
        Write-Err "Location: line $($_.InvocationInfo.ScriptLineNumber) -> $($_.InvocationInfo.Line.Trim())"
    }
    if ($Action -eq "up" -and $StackStarted) {
        Write-Diagnostics
    }
    Write-Err "Tip: Run 'start-relay-server.bat --logs' or 'kiri doctor' for deeper troubleshooting."
} finally {
    if ($ExitCode -ne 0) {
        exit $ExitCode
    }
}
