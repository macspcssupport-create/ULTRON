# ULTRON sandbox bridge. Runs INSIDE Windows Sandbox (started by the sandbox's
# logon command). It runs each job Ultron drops in .\inbox and writes the result
# to .\outbox. Everything in the sandbox is thrown away when it closes.
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$inbox = Join-Path $root 'inbox'
$outbox = Join-Path $root 'outbox'
New-Item -ItemType Directory -Force -Path $inbox, $outbox, (Join-Path $root 'files') | Out-Null
$ps = (Get-Process -Id $PID).Path

function Write-Beat { Set-Content -Path (Join-Path $root 'heartbeat.txt') -Value ([DateTime]::UtcNow.ToString('o')) -Encoding ASCII }
Write-Beat
Set-Content -Path (Join-Path $root 'ready.txt') -Value ([DateTime]::UtcNow.ToString('o')) -Encoding ASCII
$lastBeat = Get-Date

while ($true) {
  $jobs = @(Get-ChildItem -Path $inbox -Filter '*.ps1' -File | Sort-Object LastWriteTime)
  foreach ($job in $jobs) {
    $id = $job.BaseName
    $started = Get-Date
    if ($id -eq 'shutdown') {
      Remove-Item -Force $job.FullName
      Stop-Computer -Force
      exit 0
    }
    $output = ''
    $code = 0
    try {
      $output = & $ps -NoProfile -ExecutionPolicy Bypass -File $job.FullName 2>&1 | Out-String
      $code = $LASTEXITCODE
      if ($null -eq $code) { $code = 0 }
    } catch {
      $output = $_.Exception.Message
      $code = 1
    }
    Remove-Item -Force $job.FullName -ErrorAction SilentlyContinue
    $result = @{ id = $id; exitCode = $code; output = $output; seconds = [math]::Round(((Get-Date) - $started).TotalSeconds, 2) }
    $tmp = Join-Path $outbox ($id + '.json.tmp')
    $result | ConvertTo-Json -Compress | Set-Content -Path $tmp -Encoding UTF8
    Move-Item -Force -Path $tmp -Destination (Join-Path $outbox ($id + '.json'))
  }
  if (((Get-Date) - $lastBeat).TotalSeconds -ge 3) { Write-Beat; $lastBeat = Get-Date }
  Start-Sleep -Milliseconds 300
}
