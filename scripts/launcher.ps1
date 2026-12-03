<#
.SYNOPSIS
  SkyGuard Risk Monitor - One-Click Installer & Launcher (Windows)

.DESCRIPTION
  Checks prerequisites, installs dependencies (cached via lockfile hashes),
  guides initial .env setup without ever overwriting an existing .env,
  starts the backend on a free port, waits for health, and opens the browser.

  License-compatible notice: This script only invokes official package managers
  (winget, npm) after explicit user confirmation and downloads nothing else.
#>
[CmdletBinding()]
param(
  [switch]$Share,
  [switch]$Stop,
  [switch]$NoBrowser
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$CacheDir = Join-Path $RootDir '.setup-cache'
$LogsDir = Join-Path $RootDir 'logs'
$PidFile = Join-Path $CacheDir 'launcher.pids'
$HashFile = Join-Path $CacheDir 'lockfiles.sha256'
$EnvFile = Join-Path $RootDir '.env'
$EnvExampleFile = Join-Path $RootDir '.env.example'

$script:ChildProcesses = [System.Collections.Generic.List[System.Diagnostics.Process]]::new()

function Write-Step {
  param([string]$Step, [string]$Message)
  Write-Host "`n[$Step] " -ForegroundColor Cyan -NoNewline
  Write-Host $Message -ForegroundColor White
}

function Write-Ok {
  param([string]$Message)
  Write-Host "  [OK] $Message" -ForegroundColor Green
}

function Write-Info {
  param([string]$Message)
  Write-Host "  [INFO] $Message" -ForegroundColor Gray
}

function Write-Warn {
  param([string]$Message)
  Write-Host "  [WARN] $Message" -ForegroundColor Yellow
}

function Write-Err {
  param([string]$Message)
  Write-Host "  [ERROR] $Message" -ForegroundColor Red
}

function Confirm-YesNo {
  param([string]$Prompt, [bool]$DefaultYes = $false)
  $suffix = if ($DefaultYes) { '[Y/n]' } else { '[y/N]' }
  while ($true) {
    $ans = Read-Host "  $Prompt $suffix"
    if ([string]::IsNullOrWhiteSpace($ans)) {
      return $DefaultYes
    }
    switch ($ans.Trim().ToLowerInvariant()) {
      'y'   { return $true }
      'yes' { return $true }
      'n'   { return $false }
      'no'  { return $false }
      default { Write-Host '  Please enter Y or N.' -ForegroundColor Yellow }
    }
  }
}

function Save-PidFile {
  if (-not (Test-Path $CacheDir)) {
    New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null
  }
  $pids = @($script:ChildProcesses | Where-Object { $_ -and -not $_.HasExited } | ForEach-Object { $_.Id })
  if ($pids.Count -gt 0) {
    $pids -join "`n" | Set-Content -Path $PidFile -Encoding UTF8
  } elseif (Test-Path $PidFile) {
    Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
  }
}

function Stop-TrackedProcesses {
  foreach ($proc in $script:ChildProcesses) {
    try {
      if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
      }
    } catch { }
  }
  if (Test-Path $PidFile) {
    $lines = Get-Content -Path $PidFile -ErrorAction SilentlyContinue
    foreach ($line in $lines) {
      $pidVal = 0
      if ([int]::TryParse($line.Trim(), [ref]$pidVal) -and $pidVal -gt 0) {
        $existing = Get-Process -Id $pidVal -ErrorAction SilentlyContinue
        if ($existing -and ($existing.ProcessName -match 'node|cloudflared')) {
          Stop-Process -Id $pidVal -Force -ErrorAction SilentlyContinue
        }
      }
    }
    Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
  }
}

if ($Stop) {
  Write-Step 'STOP' 'Stopping any running SkyGuard background processes...'
  if (Test-Path $PidFile) {
    Stop-TrackedProcesses
    Write-Ok 'Stopped tracked SkyGuard processes.'
  } else {
    Write-Info 'No tracked SkyGuard processes found.'
  }
  exit 0
}

function Refresh-SessionPath {
  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machinePath;$userPath"
}

function Find-Cloudflared {
  $cmd = Get-Command 'cloudflared' -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    'C:\Program Files (x86)\cloudflared\cloudflared.exe',
    'C:\Program Files\cloudflared\cloudflared.exe'
  )
  foreach ($c in $candidates) {
    if (Test-Path $c) { return $c }
  }
  return $null
}

function Test-PortFree {
  param([int]$Port)
  try {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
    $listener.Start()
    $listener.Stop()
    return $true
  } catch {
    return $false
  }
}

function Find-FreePort {
  param([int]$PreferredPort)
  for ($p = $PreferredPort; $p -lt ($PreferredPort + 30); $p++) {
    if (Test-PortFree -Port $p) {
      return $p
    }
  }
  throw "No free port found in range $PreferredPort..$($PreferredPort + 29)."
}

function Get-LockfilesHash {
  $lockFiles = @(
    (Join-Path $RootDir 'package-lock.json'),
    (Join-Path $RootDir 'backend\package-lock.json'),
    (Join-Path $RootDir 'frontend\package-lock.json')
  )
  $parts = foreach ($f in $lockFiles) {
    if (Test-Path $f) {
      (Get-FileHash -Path $f -Algorithm SHA256).Hash
    } else {
      'missing'
    }
  }
  $joined = $parts -join '|'
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($joined)
    $hashBytes = $sha.ComputeHash($bytes)
    return ([BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Read-SecretPlainText {
  param([string]$Prompt)
  $secure = Read-Host -Prompt "  $Prompt" -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    return [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  } finally {
    if ($bstr -ne [IntPtr]::Zero) {
      [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
  }
}

function Set-EnvKeyValue {
  param([string]$FilePath, [string]$Key, [string]$Value)
  $content = Get-Content -Path $FilePath -Raw -Encoding UTF8
  $escapedKey = [Regex]::Escape($Key)
  if ($content -match "(?m)^$escapedKey=.*$") {
    $updated = [Regex]::Replace($content, "(?m)^$escapedKey=.*$", { param($m) "$Key=$Value" })
  } else {
    $updated = $content.TrimEnd("`r", "`n") + "`r`n$Key=$Value`r`n"
  }
  Set-Content -Path $FilePath -Value $updated -Encoding UTF8 -NoNewline
}

function Get-EnvPort {
  param([string]$FilePath, [int]$DefaultPort = 3001)
  if (-not (Test-Path $FilePath)) { return $DefaultPort }
  foreach ($line in (Get-Content -Path $FilePath -ErrorAction SilentlyContinue)) {
    if ($line -match '^\s*PORT\s*=\s*(\d+)\s*$') {
      return [int]$Matches[1]
    }
  }
  return $DefaultPort
}

Write-Host '============================================================' -ForegroundColor Red
Write-Host '  SkyGuard Risk Monitor - One-Click Installer & Launcher' -ForegroundColor White
Write-Host '============================================================' -ForegroundColor Red

# ---------------------------------------------------------------------------
# [1/5] Check prerequisites
# ---------------------------------------------------------------------------
Write-Step '1/5' 'Checking prerequisites (Node.js LTS, optional git)...'

$nodeCmd = Get-Command 'node' -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Warn 'Node.js LTS was not found on PATH.'
  $wingetCmd = Get-Command 'winget' -ErrorAction SilentlyContinue
  if ($wingetCmd) {
    if (Confirm-YesNo -Prompt 'Install Node.js LTS via official winget (OpenJS.NodeJS.LTS)?' -DefaultYes $true) {
      Write-Info 'Running winget install OpenJS.NodeJS.LTS...'
      & winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements
      if ($LASTEXITCODE -ne 0) {
        Write-Err 'winget installation did not complete successfully.'
        Write-Host '  Download Node.js LTS manually from: https://nodejs.org/en/download' -ForegroundColor Yellow
        exit 1
      }
      Refresh-SessionPath
      $nodeCmd = Get-Command 'node' -ErrorAction SilentlyContinue
      if (-not $nodeCmd) {
        Write-Warn 'Node.js was installed, but PATH requires a new terminal session. Please re-run install-and-run.bat.'
        exit 0
      }
    } else {
      Write-Info 'Installation declined.'
      Write-Host '  Download Node.js LTS from: https://nodejs.org/en/download' -ForegroundColor Yellow
      exit 0
    }
  } else {
    Write-Err 'winget is not available to install Node.js automatically.'
    Write-Host '  Download Node.js LTS from: https://nodejs.org/en/download' -ForegroundColor Yellow
    exit 1
  }
}

$nodeVersion = (& node -v).Trim()
Write-Ok "Node.js $nodeVersion detected."

$npmCmd = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
if (-not $npmCmd) {
  Write-Err 'npm.cmd was not found alongside Node.js.'
  Write-Host '  Reinstall Node.js LTS from: https://nodejs.org/en/download' -ForegroundColor Yellow
  exit 1
}

$gitCmd = Get-Command 'git' -ErrorAction SilentlyContinue
if ($gitCmd) {
  Write-Ok 'git detected (optional).'
} else {
  Write-Info 'git not found (optional — only needed for contributing).'
}

# ---------------------------------------------------------------------------
# [2/5] Install dependencies & build (cached by lockfile hash)
# ---------------------------------------------------------------------------
Write-Step '2/5' 'Checking dependencies and build artifacts...'

if (-not (Test-Path $CacheDir)) {
  New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null
}

$currentHash = Get-LockfilesHash
$cachedHash = if (Test-Path $HashFile) { (Get-Content -Path $HashFile -Raw).Trim() } else { '' }
$modulesPresent = (Test-Path (Join-Path $RootDir 'node_modules')) -and
                  (Test-Path (Join-Path $RootDir 'backend\node_modules')) -and
                  (Test-Path (Join-Path $RootDir 'frontend\node_modules'))

$depsChanged = $false
if ($modulesPresent -and ($currentHash -eq $cachedHash)) {
  Write-Ok 'Dependencies unchanged (lockfile cache hit) — skipping npm ci.'
} else {
  $depsChanged = $true
  Write-Info 'Installing dependencies with npm ci (first run or lockfiles changed)...'
  Push-Location $RootDir
  try {
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw 'Root npm ci failed.' }
    & npm.cmd --prefix backend ci
    if ($LASTEXITCODE -ne 0) { throw 'Backend npm ci failed.' }
    & npm.cmd --prefix frontend ci
    if ($LASTEXITCODE -ne 0) { throw 'Frontend npm ci failed.' }
    Set-Content -Path $HashFile -Value $currentHash -Encoding UTF8 -NoNewline
    Write-Ok 'Dependencies installed and cached.'
  } finally {
    Pop-Location
  }
}

$backendDist = Join-Path $RootDir 'backend\dist\index.js'
$frontendDist = Join-Path $RootDir 'frontend\dist\index.html'
if ($depsChanged -or -not (Test-Path $backendDist) -or -not (Test-Path $frontendDist)) {
  Write-Info 'Building backend and frontend production bundles...'
  Push-Location $RootDir
  try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Production build failed.' }
    Write-Ok 'Production build complete.'
  } finally {
    Pop-Location
  }
} else {
  Write-Ok 'Production build artifacts ready.'
}

# ---------------------------------------------------------------------------
# [3/5] Configuration (.env)
# ---------------------------------------------------------------------------
Write-Step '3/5' 'Checking configuration (.env)...'

if (Test-Path $EnvFile) {
  Write-Ok 'Existing .env found — keeping your configuration untouched.'
} elseif (Test-Path $EnvExampleFile) {
  Copy-Item -Path $EnvExampleFile -Destination $EnvFile
  Write-Info 'Created .env from .env.example.'
  Write-Host ''
  Write-Host '  Choose how to configure OpenSky Network:' -ForegroundColor White
  Write-Host '    [1] Enter OpenSky client ID & secret now (hidden input, saved only to .env)'
  Write-Host '    [2] Skip — run in anonymous/degraded mode (adsb.lol/adsb.fi + 400 OpenSky credits/day)'
  Write-Host '    [3] Use bring-your-own-key mode in the UI later'
  $choice = (Read-Host '  Select option [1/2/3] (default 2)').Trim()

  if ($choice -eq '1') {
    $clientId = Read-SecretPlainText -Prompt 'Enter OPENSKY_CLIENT_ID (input hidden)'
    $clientSecret = Read-SecretPlainText -Prompt 'Enter OPENSKY_CLIENT_SECRET (input hidden)'
    if (-not [string]::IsNullOrWhiteSpace($clientId) -and -not [string]::IsNullOrWhiteSpace($clientSecret)) {
      Set-EnvKeyValue -FilePath $EnvFile -Key 'OPENSKY_CLIENT_ID' -Value $clientId.Trim()
      Set-EnvKeyValue -FilePath $EnvFile -Key 'OPENSKY_CLIENT_SECRET' -Value $clientSecret.Trim()
      Write-Ok 'Credentials saved securely to .env (never logged or printed).'
    } else {
      Write-Warn 'Empty client ID or secret entered — continuing in anonymous/degraded mode.'
    }
    $clientId = $null
    $clientSecret = $null
  } elseif ($choice -eq '3') {
    Write-Ok 'Bring-your-own-key mode selected — configure credentials via the UI Guide tab.'
  } else {
    Write-Ok 'Anonymous/degraded mode selected — you can add credentials to .env anytime.'
  }
} else {
  Write-Warn '.env.example not found; starting with default environment settings.'
}

# ---------------------------------------------------------------------------
# [4/5] Start backend on a free port with logs/
# ---------------------------------------------------------------------------
Write-Step '4/5' 'Starting SkyGuard server...'

if (-not (Test-Path $LogsDir)) {
  New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
}

# Stop any stale tracked process from a previous unclean exit
Stop-TrackedProcesses

$preferredPort = Get-EnvPort -FilePath $EnvFile -DefaultPort 3001
$selectedPort = Find-FreePort -PreferredPort $preferredPort
if ($selectedPort -ne $preferredPort) {
  Write-Warn "Port $preferredPort is busy; using free port $selectedPort."
}

$backendOutLog = Join-Path $LogsDir 'backend.log'
$backendErrLog = Join-Path $LogsDir 'backend-error.log'
$appUrl = "http://localhost:$selectedPort"
$healthUrl = "$appUrl/api/health"

$prevPort = $env:PORT
$env:PORT = "$selectedPort"
try {
  $backendProc = Start-Process -FilePath $nodeCmd.Source `
    -ArgumentList @('backend/dist/index.js') `
    -WorkingDirectory $RootDir `
    -RedirectStandardOutput $backendOutLog `
    -RedirectStandardError $backendErrLog `
    -NoNewWindow `
    -PassThru
} finally {
  if ($null -eq $prevPort) {
    Remove-Item Env:PORT -ErrorAction SilentlyContinue
  } else {
    $env:PORT = $prevPort
  }
}

$script:ChildProcesses.Add($backendProc)
Save-PidFile
Write-Info "Backend PID $($backendProc.Id) started on port $selectedPort (logs: logs/backend.log)."

# ---------------------------------------------------------------------------
# [5/5] Poll health endpoint & open browser (+ optional Cloudflare tunnel)
# ---------------------------------------------------------------------------
Write-Step '5/5' 'Waiting for SkyGuard health check (up to 60s)...'

$ready = $false
$deadline = (Get-Date).AddSeconds(60)
try {
  while ((Get-Date) -lt $deadline) {
    if ($backendProc.HasExited) {
      Write-Err "Backend exited unexpectedly with code $($backendProc.ExitCode)."
      Write-Err "Check logs at: $backendOutLog and $backendErrLog"
      exit 1
    }
    try {
      $resp = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 2
      if ($resp.StatusCode -eq 200) {
        $ready = $true
        break
      }
    } catch {
      Start-Sleep -Seconds 1
    }
  }

  if (-not $ready) {
    Write-Err "Timed out after 60s waiting for $healthUrl."
    Write-Err "Check logs at: $backendOutLog and $backendErrLog"
    exit 1
  }

  Write-Ok "SkyGuard is healthy at $appUrl"

  if (-not $NoBrowser) {
    Start-Process $appUrl | Out-Null
  }

  $publicUrl = $null
  if ($Share) {
    $cfPath = Find-Cloudflared
    if (-not $cfPath) {
      Write-Warn 'cloudflared was not found on PATH.'
      $wingetCmd = Get-Command 'winget' -ErrorAction SilentlyContinue
      if ($wingetCmd -and (Confirm-YesNo -Prompt 'Install cloudflared via official winget (Cloudflare.cloudflared)?' -DefaultYes $true)) {
        & winget install --id Cloudflare.cloudflared -e --source winget --accept-package-agreements --accept-source-agreements
        Refresh-SessionPath
        $cfPath = Find-Cloudflared
      } else {
        Write-Info 'Skipping Cloudflare Quick Tunnel. Install manually from:'
        Write-Host '  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/' -ForegroundColor Yellow
      }
    }

    if ($cfPath) {
      $cfOutLog = Join-Path $LogsDir 'cloudflared.log'
      $cfErrLog = Join-Path $LogsDir 'cloudflared-error.log'
      $cfProc = Start-Process -FilePath $cfPath `
        -ArgumentList @('tunnel', '--url', $appUrl) `
        -WorkingDirectory $RootDir `
        -RedirectStandardOutput $cfOutLog `
        -RedirectStandardError $cfErrLog `
        -NoNewWindow `
        -PassThru
      $script:ChildProcesses.Add($cfProc)
      Save-PidFile

      Write-Info 'Starting Cloudflare Quick Tunnel...'
      $cfDeadline = (Get-Date).AddSeconds(20)
      while ((Get-Date) -lt $cfDeadline -and -not $cfProc.HasExited) {
        $combined = ''
        if (Test-Path $cfOutLog) { $combined += (Get-Content -Path $cfOutLog -Raw -ErrorAction SilentlyContinue) }
        if (Test-Path $cfErrLog) { $combined += (Get-Content -Path $cfErrLog -Raw -ErrorAction SilentlyContinue) }
        if ($combined -match '(https://[a-z0-9-]+\.trycloudflare\.com)') {
          $publicUrl = $Matches[1]
          break
        }
        Start-Sleep -Milliseconds 500
      }
    }
  }

  Write-Host ''
  Write-Host '============================================================' -ForegroundColor Green
  Write-Host "  SkyGuard Risk Monitor is running!" -ForegroundColor Green
  Write-Host "  Local URL : $appUrl" -ForegroundColor White
  if ($publicUrl) {
    Write-Host "  Public URL: $publicUrl" -ForegroundColor Cyan
    Write-Host '  WARNING   : This public link exposes the app and shares your API credit budget.' -ForegroundColor Yellow
  }
  Write-Host '  Logs      : logs\backend.log' -ForegroundColor Gray
  Write-Host '  Press Ctrl+C to stop all servers cleanly.' -ForegroundColor Gray
  Write-Host '============================================================' -ForegroundColor Green

  while (-not $backendProc.HasExited) {
    Start-Sleep -Seconds 1
  }
} finally {
  Write-Host ''
  Write-Info 'Shutting down SkyGuard child processes...'
  Stop-TrackedProcesses
  Write-Ok 'All child processes stopped.'
}
