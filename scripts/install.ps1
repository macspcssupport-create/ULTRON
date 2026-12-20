# ULTRON installer for Windows 10/11.
# Installs what Ultron needs (Node.js, Git, ffmpeg) with winget, then Ultron's
# engine, then makes Desktop and Start menu shortcuts and starts Ultron.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$App = Join-Path $Root 'app'
try { $Host.UI.RawUI.WindowTitle = 'ULTRON installer' } catch { }

function Say([string]$Message, [string]$Color = 'Gray') { Write-Host $Message -ForegroundColor $Color }
function Step([string]$Message) { Write-Host ''; Write-Host ('==> ' + $Message) -ForegroundColor Red }
function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = $machine + ';' + $user
}
function Has([string]$Command) { return [bool](Get-Command $Command -ErrorAction SilentlyContinue) }

$HasWinget = Has 'winget'
function Install-WithWinget([string]$Id, [string]$Name) {
  if (-not $HasWinget) { return $false }
  Say ('Installing ' + $Name + ' (Windows may ask you to allow it)...')
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $code = 1
  try {
    & winget install -e --id $Id --accept-source-agreements --accept-package-agreements --silent | Out-Host
    $code = $LASTEXITCODE
  } catch {
    $code = 1
  } finally {
    $ErrorActionPreference = $prev
  }
  Refresh-Path
  return ($code -eq 0)
}

function Node-Major {
  try {
    $v = (& node -v) -replace '^v', ''
    return [int]($v.Split('.')[0])
  } catch { return 0 }
}

try {
  Say ''
  Say '  U L T R O N   installer' 'Red'
  Say '  Personal AI system, powered by Claude.' 'DarkGray'

  # Files from a downloaded zip carry a "from the internet" mark; clear it so
  # Windows stops asking about each one.
  Get-ChildItem -Path $Root -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue

  Step 'Checking Node.js'
  Refresh-Path
  if ((Has 'node') -and ((Node-Major) -ge 20)) {
    Say ('Node.js ' + (& node -v) + ' found.') 'Green'
  } else {
    $null = Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js LTS'
    if (-not (Has 'node')) {
      $nodeDir = Join-Path $env:ProgramFiles 'nodejs'
      if (Test-Path (Join-Path $nodeDir 'node.exe')) { $env:Path = $nodeDir + ';' + $env:Path }
    }
    if (-not (Has 'node') -or ((Node-Major) -lt 20)) {
      Say 'Node.js could not be installed automatically.' 'Yellow'
      Say 'Opening the Node.js download page: install the LTS version, then run INSTALL ULTRON again.' 'Yellow'
      Start-Process 'https://nodejs.org/en/download'
      throw 'Node.js 20 or newer is required.'
    }
    Say ('Node.js ' + (& node -v) + ' installed.') 'Green'
  }

  Step 'Checking Git (gives Ultron a Bash shell)'
  if ((Has 'git') -or (Test-Path (Join-Path $env:ProgramFiles 'Git\bin\bash.exe'))) {
    Say 'Git found.' 'Green'
  } else {
    if (-not (Install-WithWinget 'Git.Git' 'Git for Windows')) {
      if ($HasWinget) { Say 'Skipped: Git could not be installed automatically. Ultron will use PowerShell only.' 'Yellow' }
      else { Say 'Skipped: winget is missing. Ultron will use PowerShell only.' 'Yellow' }
    }
  }

  Step 'Checking ffmpeg (for video editing)'
  if (Has 'ffmpeg') {
    Say 'ffmpeg found.' 'Green'
  } else {
    if (-not (Install-WithWinget 'Gyan.FFmpeg' 'ffmpeg')) {
      if ($HasWinget) { Say 'Skipped: ffmpeg could not be installed automatically. Ultron can install ffmpeg later when you ask for a video edit.' 'Yellow' }
      else { Say 'Skipped: winget is missing. Ultron can install ffmpeg later when you ask for a video edit.' 'Yellow' }
    }
  }

  Step "Checking Windows Sandbox (Ultron's throwaway mini-Windows)"
  $sandboxExe = Join-Path $env:SystemRoot 'System32\WindowsSandbox.exe'
  if (Test-Path $sandboxExe) {
    Say 'Windows Sandbox is on.' 'Green'
  } else {
    $edition = ''
    try { $edition = (Get-CimInstance Win32_OperatingSystem).Caption } catch { }
    if ($edition -match 'Home') {
      Say ('Skipped: ' + $edition + ' does not include Windows Sandbox (it needs Pro, Enterprise or Education). Everything else works.') 'Yellow'
    } else {
      $answer = Read-Host 'Turn on Windows Sandbox for Ultron? Needs admin rights, then a restart. (y/N)'
      if ($answer -match '^[yY]') {
        try {
          Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -ArgumentList '-NoProfile -Command "Enable-WindowsOptionalFeature -Online -FeatureName Containers-DisposableClientVM -All -NoRestart"'
          Say 'Done. Windows Sandbox will be ready after you restart the PC.' 'Green'
        } catch {
          Say 'Not turned on (permission was declined or the feature is unavailable). You can do it later in "Turn Windows features on or off".' 'Yellow'
        }
      } else {
        Say 'Skipped. You can turn it on later in "Turn Windows features on or off" > Windows Sandbox.' 'Yellow'
      }
    }
  }

  Step "Installing Ultron's engine (about 300 MB, a few minutes)"
  Push-Location $App
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & npm install --omit=dev --no-audit --no-fund --loglevel=error | Out-Host
    $npmCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prev
    Pop-Location
  }
  if ($npmCode -ne 0) { throw ('npm install failed with code ' + $npmCode + '. Check your internet connection and run INSTALL ULTRON again.') }
  $engine = Join-Path $App 'node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe'
  if (-not (Test-Path $engine)) {
    $engine = Join-Path $App 'node_modules\@anthropic-ai\claude-agent-sdk-win32-arm64\claude.exe'
  }
  if (Test-Path $engine) { Say 'Engine ready.' 'Green' } else { Say 'The engine file was not found after install. Try running INSTALL ULTRON again.' 'Yellow' }

  Step 'Creating shortcuts'
  $shell = New-Object -ComObject WScript.Shell
  $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $startScript = Join-Path $Root 'scripts\start.ps1'
  $places = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))
  foreach ($dir in $places) {
    if (-not $dir) { continue }
    $lnk = $shell.CreateShortcut((Join-Path $dir 'ULTRON.lnk'))
    $lnk.TargetPath = $psExe
    $lnk.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $startScript + '"'
    $lnk.WorkingDirectory = $App
    $lnk.IconLocation = (Join-Path $App 'public\ultron.ico') + ',0'
    $lnk.Description = 'ULTRON - personal AI system'
    $lnk.WindowStyle = 7
    $lnk.Save()
  }
  Say 'Added ULTRON to your Desktop and Start menu.' 'Green'

  Step 'Starting ULTRON'
  & $startScript
  Say ''
  Say 'ULTRON is installed. From now on, open it with the ULTRON icon on your Desktop.' 'Green'
  Say 'First time: click Sign in, then "Sign in with Anthropic Console".' 'Green'
} catch {
  Say ''
  Say ('Install stopped: ' + $_.Exception.Message) 'Red'
  Say 'Fix the problem above, then double-click INSTALL ULTRON again. Nothing is lost by running it twice.' 'Yellow'
  exit 1
}
