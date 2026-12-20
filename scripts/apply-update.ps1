# ULTRON updater: swaps a new version of the app folder in and restarts the core.
# Started (hidden, detached) by the core itself (src/improve.js) right before it shuts down:
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File apply-update.ps1 -Plan <plan.json>
#
# The plan (written by improve.js): id, kind, source, target, backup, node, startArgs, port,
# corePid, version, from, prompt, dataDir, last, log, lock, at, atMs.
#
# Steps: take the lock; wait for the old core to exit (30 s, then stop it) and its port to
# free (15 s); mirror source -> target (node_modules and .git untouched); start the new core
# hidden; poll /api/ping for 60 s expecting the new version. If it does not come up: stop it,
# mirror the backup back, start the old version and wait for it. The outcome always goes to
# last.json { id, kind, status: applied|rolled-back|failed, version, from, at, prompt, reason, seen }
# and every step to the log.
#
# Exit codes: 0 applied, 1 rolled back, 2 failed, 3 another updater holds the lock, 4 unreadable plan.
# Windows PowerShell 5.1, ASCII only.

param(
  [Parameter(Mandatory = $true)][string]$Plan
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$script:LogFile = $null
$script:Utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-Step([string]$Text) {
  $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff'), $PID, $Text
  if ($script:LogFile) {
    try { [IO.File]::AppendAllText($script:LogFile, $line + "`r`n", $script:Utf8) } catch { }
  }
}

# A JSON string literal, ASCII only (everything else as \uXXXX).
function ConvertTo-JsonText($Value) {
  if ($null -eq $Value) { return 'null' }
  if ($Value -is [bool]) { if ($Value) { return 'true' } else { return 'false' } }
  if ($Value -is [int] -or $Value -is [long] -or $Value -is [double]) { return [string]$Value }
  $s = [string]$Value
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($c in $s.ToCharArray()) {
    $n = [int]$c
    if ($c -eq '"') { [void]$sb.Append('\"') }
    elseif ($c -eq '\') { [void]$sb.Append('\\') }
    elseif ($n -eq 10) { [void]$sb.Append('\n') }
    elseif ($n -eq 13) { [void]$sb.Append('\r') }
    elseif ($n -eq 9) { [void]$sb.Append('\t') }
    elseif ($n -lt 32 -or $n -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $n)) }
    else { [void]$sb.Append($c) }
  }
  [void]$sb.Append('"')
  return $sb.ToString()
}

# Writes an ordered set of fields as a JSON object (UTF-8, no byte-order mark), via a temp file.
function Write-JsonFile([string]$Path, $Fields) {
  $parts = @()
  foreach ($k in $Fields.Keys) { $parts += ('  ' + (ConvertTo-JsonText $k) + ': ' + (ConvertTo-JsonText $Fields[$k])) }
  $text = "{`n" + ($parts -join ",`n") + "`n}`n"
  $dir = [IO.Path]::GetDirectoryName($Path)
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Force -Path $dir) }
  $tmp = $Path + '.' + $PID + '.tmp'
  [IO.File]::WriteAllText($tmp, $text, $script:Utf8)
  for ($i = 0; $i -lt 10; $i++) {
    try {
      if (Test-Path -LiteralPath $Path) { [IO.File]::Delete($Path) }
      [IO.File]::Move($tmp, $Path)
      return
    } catch {
      Start-Sleep -Milliseconds 100
    }
  }
  [IO.File]::WriteAllText($Path, $text, $script:Utf8)
  try { [IO.File]::Delete($tmp) } catch { }
}

function Get-Field($Object, [string]$Name, $Default) {
  if ($null -ne $Object -and $Object.PSObject.Properties[$Name] -and $null -ne $Object.$Name) { return $Object.$Name }
  return $Default
}

function Test-PortFree([int]$Port) {
  $listener = $null
  try {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Parse('127.0.0.1'), $Port)
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    if ($listener) { try { $listener.Stop() } catch { } }
  }
}

# The core's /api/ping answer as an object, or $null.
function Get-Ping([int]$Port) {
  try {
    $req = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:' + $Port + '/api/ping')
    $req.Proxy = $null
    $req.Timeout = 2000
    $req.ReadWriteTimeout = 2000
    $res = $req.GetResponse()
    try {
      $reader = New-Object System.IO.StreamReader($res.GetResponseStream())
      $body = $reader.ReadToEnd()
    } finally {
      $res.Close()
    }
    return ($body | ConvertFrom-Json)
  } catch {
    return $null
  }
}

# Mirrors one app folder onto another, leaving node_modules and .git alone. $null or an error text.
function Invoke-Mirror([string]$From, [string]$To) {
  if (-not (Test-Path -LiteralPath (Join-Path $From 'server.js'))) { return ('nothing to copy at ' + $From) }
  Write-Step ('robocopy ' + $From + ' -> ' + $To)
  $out = & robocopy.exe $From $To /MIR /XD node_modules .git /R:3 /W:1 /NP /NFL /NDL /NJH /NJS 2>&1
  $code = $LASTEXITCODE
  $text = (($out | ForEach-Object { [string]$_ }) -join ' ').Trim()
  if ($text) { Write-Step ('robocopy says: ' + $text) }
  Write-Step ('robocopy exit code ' + $code)
  if ($code -ge 8) { return ('copying the files failed (robocopy exit code ' + $code + ')') }
  return $null
}

# Starts the core hidden in the target folder; returns the process (or $null).
function Start-Core {
  $argList = @('server.js', '--no-open') + @($script:StartArgs | Where-Object { $_ })
  Write-Step ('starting ' + $script:NodePath + ' ' + ($argList -join ' ') + ' in ' + $script:Target + ' on port ' + $script:Port)
  try {
    $p = Start-Process -FilePath $script:NodePath -ArgumentList $argList -WorkingDirectory $script:Target -WindowStyle Hidden -PassThru
    Write-Step ('started pid ' + $p.Id)
    return $p
  } catch {
    Write-Step ('could not start node: ' + $_.Exception.Message)
    return $null
  }
}

# Polls /api/ping until it reports the expected version. $null when it did, else the reason.
function Wait-Version($Proc, [string]$Expected, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  $seen = $null
  while ((Get-Date) -lt $deadline) {
    $info = Get-Ping $script:Port
    if ($info -and (Get-Field $info 'app' '') -eq 'ultron') {
      $seen = [string](Get-Field $info 'version' '')
      if ($seen -eq $Expected) {
        Write-Step ('v' + $Expected + ' answers on port ' + $script:Port)
        return $null
      }
    }
    if ($Proc) {
      $Proc.Refresh()
      if ($Proc.HasExited) {
        $code = $null
        try { $code = $Proc.ExitCode } catch { }
        return ('v' + $Expected + ' stopped right after it started (exit code ' + $code + ')')
      }
    }
    Start-Sleep -Milliseconds 500
  }
  if ($seen) { return ('port ' + $script:Port + ' answered as v' + $seen + ', not v' + $Expected) }
  return ('v' + $Expected + ' did not answer within ' + $Seconds + ' s')
}

function Stop-Core($Proc) {
  if (-not $Proc) { return }
  try {
    $Proc.Refresh()
    if ($Proc.HasExited) { return }
  } catch { return }
  Write-Step ('stopping pid ' + $Proc.Id)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    try { & taskkill.exe /PID $Proc.Id /T /F 2>&1 | Out-Null } catch { Write-Step ('taskkill failed: ' + $_.Exception.Message) }
    try { Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue } catch { }
  } finally {
    $ErrorActionPreference = $prev
  }
  try { [void]$Proc.WaitForExit(10000) } catch { }
}

# Waits for the port to be free; $true when it is.
function Wait-PortFree([int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-PortFree $script:Port) { return $true }
    Start-Sleep -Milliseconds 250
  }
  return (Test-PortFree $script:Port)
}

function Write-Last([string]$Status, $Reason) {
  $fields = [ordered]@{
    id      = $script:Id
    kind    = $script:Kind
    status  = $Status
    version = $script:Version
    from    = $script:From
    at      = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    prompt  = $script:Prompt
    reason  = $Reason
    seen    = $false
  }
  try {
    Write-JsonFile $script:LastFile $fields
    Write-Step ('last.json: ' + $Status + $(if ($Reason) { ' (' + $Reason + ')' } else { '' }))
  } catch {
    Write-Step ('could not write last.json: ' + $_.Exception.Message)
  }
}

# ---------------------------------------------------------------------------

$planDir = Split-Path -Parent $Plan
$script:LogFile = Join-Path $planDir 'update.log'
$script:LastFile = Join-Path $planDir 'last.json'

try {
  $p = [IO.File]::ReadAllText($Plan) | ConvertFrom-Json
} catch {
  Write-Step ('cannot read the plan ' + $Plan + ': ' + $_.Exception.Message)
  exit 4
}

$script:LogFile = [string](Get-Field $p 'log' $script:LogFile)
$script:LastFile = [string](Get-Field $p 'last' $script:LastFile)
$lockFile = [string](Get-Field $p 'lock' (Join-Path $planDir 'update.lock'))
$script:Id = [string](Get-Field $p 'id' '')
$script:Kind = [string](Get-Field $p 'kind' 'upgrade')
$script:Version = [string](Get-Field $p 'version' '')
$script:From = [string](Get-Field $p 'from' '')
$script:Prompt = [string](Get-Field $p 'prompt' '')
$script:Target = [string](Get-Field $p 'target' '')
$script:Port = [int](Get-Field $p 'port' 7777)
$script:NodePath = [string](Get-Field $p 'node' 'node')
$script:StartArgs = @(@(Get-Field $p 'startArgs' @()) | ForEach-Object { [string]$_ } | Where-Object { $_ })
$source = [string](Get-Field $p 'source' '')
$backup = [string](Get-Field $p 'backup' '')
$corePid = [int](Get-Field $p 'corePid' 0)
$planAtMs = [double](Get-Field $p 'atMs' 0)
$dataDir = [string](Get-Field $p 'dataDir' '')
# Timeouts (seconds); a plan may shorten them (tests do).
$exitWait = [int](Get-Field $p 'exitWaitSec' 30)
$portWait = [int](Get-Field $p 'portWaitSec' 15)
$pingWait = [int](Get-Field $p 'pingWaitSec' 60)

# The lock: held open (and deleted when closed, even if this script dies) while the swap runs.
$lock = $null
try {
  $lockDir = [IO.Path]::GetDirectoryName($lockFile)
  if ($lockDir -and -not (Test-Path -LiteralPath $lockDir)) { [void](New-Item -ItemType Directory -Force -Path $lockDir) }
  $lock = New-Object System.IO.FileStream($lockFile, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read, 4096, [IO.FileOptions]::DeleteOnClose)
  $bytes = [Text.Encoding]::ASCII.GetBytes('{"pid":' + $PID + ',"id":' + (ConvertTo-JsonText $script:Id) + '}')
  $lock.SetLength(0)
  $lock.Write($bytes, 0, $bytes.Length)
  $lock.Flush()
} catch {
  Write-Step ('another updater holds ' + $lockFile + '; leaving this plan to it (' + $_.Exception.Message + ')')
  exit 3
}

$exitCode = 2
try {
  Write-Step ('=== ' + $script:Kind + ' ' + $script:Id + ': v' + $script:From + ' -> v' + $script:Version + ' (plan ' + $Plan + ')')
  if (-not $script:Target -or -not (Test-Path -LiteralPath $script:Target)) { throw ('the app folder ' + $script:Target + ' is missing') }
  if (-not $source -or -not (Test-Path -LiteralPath (Join-Path $source 'server.js'))) { throw ('the new version at ' + $source + ' is missing') }
  if (-not $backup -or -not (Test-Path -LiteralPath (Join-Path $backup 'server.js'))) { throw ('the backup at ' + $backup + ' is missing') }

  # 1. The old core goes away (it shuts itself down right after starting this script).
  if ($corePid -gt 0) {
    $core = Get-Process -Id $corePid -ErrorAction SilentlyContinue
    if ($core) {
      Write-Step ('waiting for the old core (pid ' + $corePid + ') to exit')
      $sw = [Diagnostics.Stopwatch]::StartNew()
      try { [void]$core.WaitForExit($exitWait * 1000) } catch { }
      $core = Get-Process -Id $corePid -ErrorAction SilentlyContinue
      if ($core) {
        # Only a node process that was already running when the plan was written is the core
        # (a pid can be reused by an unrelated program after the core exits).
        $isCore = $true
        $nodeName = [IO.Path]::GetFileNameWithoutExtension($script:NodePath)
        if ($nodeName -and $core.ProcessName -ne $nodeName) { $isCore = $false }
        try {
          if ($planAtMs -gt 0) {
            $startedMs = ($core.StartTime.ToUniversalTime() - (New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc))).TotalMilliseconds
            if ($startedMs -gt $planAtMs + 1000) { $isCore = $false }
          }
        } catch { }
        if ($isCore) {
          Write-Step ('the old core did not exit within ' + $exitWait + ' s; stopping it')
          try { Stop-Process -Id $corePid -Force -ErrorAction Stop } catch { Write-Step ('stop failed: ' + $_.Exception.Message) }
          try { [void]$core.WaitForExit(10000) } catch { }
        } else {
          Write-Step ('pid ' + $corePid + ' is now ' + $core.ProcessName + ', not the old core; leaving it alone')
        }
      } else {
        Write-Step ('the old core exited after ' + [int]$sw.ElapsedMilliseconds + ' ms')
      }
    } else {
      Write-Step ('the old core (pid ' + $corePid + ') is already gone')
    }
  }
  if (Wait-PortFree $portWait) { Write-Step ('port ' + $script:Port + ' is free') }
  else { Write-Step ('port ' + $script:Port + ' is still in use after ' + $portWait + ' s; going on') }

  # 2. The new files. Any hard error here must still go to the rollback below.
  $reason = $null
  $proc = $null
  try {
    $reason = Invoke-Mirror $source $script:Target
    if (-not $reason) {
      # 3. The new core.
      $env:ULTRON_PORT = [string]$script:Port
      if ($dataDir) { $env:ULTRON_DATA_DIR = $dataDir }
      $proc = Start-Core
      if ($proc) { $reason = Wait-Version $proc $script:Version $pingWait }
      else { $reason = 'node did not start' }
    }
  } catch {
    $reason = 'updater error: ' + $_.Exception.Message
  }

  if (-not $reason) {
    Write-Last 'applied' $null
    $exitCode = 0
  } else {
    # 4. Back to the old version.
    Write-Step ('the new version failed: ' + $reason + '; rolling back to v' + $script:From)
    try { Stop-Core $proc } catch { Write-Step ('stop failed: ' + $_.Exception.Message) }
    try { [void](Wait-PortFree $portWait) } catch { }
    $back = $null
    try { $back = Invoke-Mirror $backup $script:Target } catch { $back = 'updater error: ' + $_.Exception.Message }
    if ($back) {
      Write-Last 'failed' ($reason + '; then putting v' + $script:From + ' back failed too: ' + $back)
      $exitCode = 2
    } else {
      $env:ULTRON_PORT = [string]$script:Port
      if ($dataDir) { $env:ULTRON_DATA_DIR = $dataDir }
      $old = $null
      try { $old = Start-Core } catch { $old = $null }
      $again = 'node did not start'
      if ($old) {
        try { $again = Wait-Version $old $script:From $pingWait } catch { $again = 'updater error: ' + $_.Exception.Message }
      }
      if (-not $again) {
        Write-Last 'rolled-back' $reason
        $exitCode = 1
      } else {
        try { Stop-Core $old } catch { }
        Write-Last 'failed' ($reason + '; then v' + $script:From + ' did not come back either: ' + $again)
        $exitCode = 2
      }
    }
  }
} catch {
  Write-Step ('updater error: ' + $_.Exception.Message)
  Write-Last 'failed' ('The updater stopped: ' + $_.Exception.Message)
  $exitCode = 2
} finally {
  Write-Step ('=== done (exit code ' + $exitCode + ')')
  if ($lock) { try { $lock.Dispose() } catch { } }
}
exit $exitCode
