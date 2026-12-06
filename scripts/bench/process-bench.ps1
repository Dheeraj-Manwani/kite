# Kite revamp benchmark: launch an app cold, time its first visible window, then
# sample idle CPU and memory across its whole process tree (children included,
# so WebView2, Electron helpers, Bun and PowerShell sidecars all count).
#
#   powershell -File scripts/bench/process-bench.ps1 -Name electron-kite -Exe out\Kite-win32-x64\Kite.exe -Log $env:APPDATA\Kite\logs\kite.log
#
# With -Log, it also reads the app's painted-UI marker: the first 'ui:first-frame { durationMs: N }' line the launch
# writes, N being ms from process start to the first frame with content (the visible-window time can fire on an
# empty window). Electron Kite writes it; Tauri Kite must write the same line so the two compare.
#
# Each run appends one JSON row to docs/performance/revamp/bench.jsonl.
param(
  [Parameter(Mandatory)] [string]$Name,
  [Parameter(Mandatory)] [string]$Exe,
  [string]$Arguments = '',
  [int]$Runs = 3,          # launches; startup is reported as the median
  [int]$Warm = 25,         # seconds after launch before idle sampling starts
  [int]$Window = 30,       # idle sampling window, seconds
  [string]$Out = '',
  [string]$Log = ''        # the app's log file, for the ui:first-frame marker
)
$ErrorActionPreference = 'Stop'
# $PSScriptRoot is empty inside param defaults on Windows PowerShell 5.1
if (-not $Out) { $Out = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\docs\performance\revamp\bench.jsonl')) }
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class BenchWin {
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  struct RECT { public int L, T, R, B; }
  // true when any visible, uncloaked, non-empty top-level window belongs to one of the pids
  public static bool AnyVisible(HashSet<uint> pids) {
    bool found = false;
    EnumWindows((h, p) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains(pid) || !IsWindowVisible(h)) return true;
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      RECT r; if (!GetWindowRect(h, out r) || r.R - r.L < 8 || r.B - r.T < 8) return true;
      found = true; return false;
    }, IntPtr.Zero);
    return found;
  }
}
'@

function Get-Tree([int]$RootId) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name
  $ids = [System.Collections.Generic.HashSet[uint32]]::new(); [void]$ids.Add([uint32]$RootId)
  do {
    $added = 0
    foreach ($p in $all) { if ($ids.Contains([uint32]$p.ParentProcessId) -and $ids.Add([uint32]$p.ProcessId)) { $added++ } }
  } while ($added)
  , $ids
}
function Stop-Tree([int]$RootId) {
  $tree = Get-Tree $RootId
  foreach ($id in $tree) { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch {} }
}

$exePath = (Resolve-Path $Exe).Path
$startups = @(); $frames = @(); $samples = @()
function Get-LogLength { if ($Log -and (Test-Path $Log)) { (Get-Item $Log).Length } else { 0 } }
function Get-FirstFrame([long]$From) {
  if (-not $Log -or -not (Test-Path $Log)) { return $null }
  $stream = [IO.File]::Open($Log, 'Open', 'Read', 'ReadWrite')
  try { if ($stream.Length -lt $From) { $From = 0 }; [void]$stream.Seek($From, 'Begin'); $text = (New-Object IO.StreamReader($stream)).ReadToEnd() } finally { $stream.Dispose() }
  $m = [regex]::Match($text, 'ui:first-frame \{ durationMs: (\d+) \}')
  if ($m.Success) { [int]$m.Groups[1].Value } else { $null }
}
for ($run = 1; $run -le $Runs; $run++) {
  $logFrom = Get-LogLength
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $proc = if ($Arguments) { Start-Process -FilePath $exePath -ArgumentList $Arguments -PassThru } else { Start-Process -FilePath $exePath -PassThru }
  $firstWin = $null
  while ($sw.Elapsed.TotalSeconds -lt $Warm) {
    if (-not $firstWin) {
      $tree = Get-Tree $proc.Id
      if ([BenchWin]::AnyVisible($tree)) { $firstWin = [math]::Round($sw.Elapsed.TotalMilliseconds) }
      Start-Sleep -Milliseconds 20
    } else { Start-Sleep -Milliseconds 250 }
  }
  $startups += $firstWin
  if ($Log) { $frames += Get-FirstFrame $logFrom }
  if ($run -eq $Runs) {
    # idle sample on the last run only, after the app has settled
    $tree = Get-Tree $proc.Id
    $a = Get-Process -Id ([int[]]$tree) -ErrorAction SilentlyContinue
    $cpuA = @{}; foreach ($x in $a) { $cpuA[$x.Id] = $x.TotalProcessorTime.TotalMilliseconds }
    Start-Sleep -Seconds $Window
    $tree = Get-Tree $proc.Id
    $b = Get-Process -Id ([int[]]$tree) -ErrorAction SilentlyContinue
    $cpuMs = 0
    foreach ($x in $b) { $cpuMs += $x.TotalProcessorTime.TotalMilliseconds - $(if ($cpuA.ContainsKey($x.Id)) { $cpuA[$x.Id] } else { 0 }) }
    $samples = [pscustomobject]@{
      processes = @($b).Count
      threads = ($b | ForEach-Object { $_.Threads.Count } | Measure-Object -Sum).Sum
      working_set_mb = [math]::Round((($b | Measure-Object WorkingSet64 -Sum).Sum) / 1MB)
      private_mb = [math]::Round((($b | Measure-Object PrivateMemorySize64 -Sum).Sum) / 1MB)
      idle_cpu_pct_one_core = [math]::Round($cpuMs / ($Window * 1000) * 100, 2)
      per_process = ($b | Sort-Object WorkingSet64 -Descending | ForEach-Object { '{0}:{1}MB' -f $_.ProcessName, [math]::Round($_.WorkingSet64 / 1MB) }) -join ', '
    }
  }
  Stop-Tree $proc.Id
  Start-Sleep -Seconds 2
}
$valid = @($startups | Where-Object { $null -ne $_ } | Sort-Object)
$row = [ordered]@{
  at = (Get-Date).ToUniversalTime().ToString('s'); name = $Name; exe = $Exe; runs = $Runs
  first_window_ms_median = if ($valid.Count) { $valid[[int][math]::Floor(($valid.Count - 1) / 2)] } else { $null }
  first_window_ms_all = $startups
  idle_window_s = $Window
}
if ($Log) {
  $validFrames = @($frames | Where-Object { $null -ne $_ } | Sort-Object)
  $row.first_frame_ms_median = if ($validFrames.Count) { $validFrames[[int][math]::Floor(($validFrames.Count - 1) / 2)] } else { $null }
  $row.first_frame_ms_all = $frames
}
foreach ($p in $samples.PSObject.Properties) { $row[$p.Name] = $p.Value }
$json = $row | ConvertTo-Json -Compress
New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
Add-Content -Path $Out -Value $json -Encoding utf8
$row | ConvertTo-Json
