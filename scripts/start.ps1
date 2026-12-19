# Starts ULTRON's core in the background (or reuses the one already running)
# and opens the Ultron window. -Demo starts the scripted demo engine instead.
# -Background starts only the core, with no window (used at Windows sign-in).
param([switch]$Demo, [switch]$Background)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$App = Join-Path $Root 'app'

$machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
$user = [Environment]::GetEnvironmentVariable('Path', 'User')
$env:Path = $machine + ';' + $user

function Show-Message([string]$Text) {
  Add-Type -AssemblyName PresentationFramework
  [void][System.Windows.MessageBox]::Show($Text, 'ULTRON')
}

$node = $null
$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) { $node = $cmd.Source }
if (-not $node) {
  $candidate = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path $candidate) { $node = $candidate }
}

$sdk = Join-Path $App 'node_modules\@anthropic-ai\claude-agent-sdk'
if ((-not $node) -or (-not (Test-Path $sdk))) {
  Show-Message "ULTRON is not installed yet.`n`nOpen the ULTRON folder and double-click INSTALL ULTRON first."
  exit 1
}

$arguments = @('server.js')
if ($Demo) { $arguments += '--demo' }
if ($Background) { $arguments += '--no-open' }
Start-Process -FilePath $node -ArgumentList $arguments -WorkingDirectory $App -WindowStyle Hidden
