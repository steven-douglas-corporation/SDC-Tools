<#
  SDC nightly database backup  (SERVER-APP1)
  -------------------------------------------------------------------------
  What it does, in order:
    1. MySQL   : every database except information_schema / performance_schema / sys,
                 one gzip'd .sql file each (D:\Backups\mysql), plus a users-and-grants file.
    2. Postgres: DataWarehouse (pg_dump custom format) and the roles (globals only,
                 no password hashes)  (D:\Backups\postgres).
    3. Verifies each file (size, a clean "dump completed" marker / pg_restore --list).
    4. Deletes files older than $RetentionDays days, but ONLY if everything above succeeded.
    5. Posts to the Teams webhook on failure (and on success if $NotifyOnSuccess = $true).

  Runs as SYSTEM from Windows Task Scheduler. Credentials live in D:\Backups\config
  (admins + SYSTEM only). Nothing secret is written to the log or sent to Teams.
  Exit code 0 = all good, 1 = something failed (Task Scheduler shows it as failed).
#>
param(
  [int]$RetentionDays = 7,
  [bool]$NotifyOnSuccess = $false,
  [string]$Root = 'D:\Backups',
  [switch]$TestTeams   # send one clearly-labelled test post to Teams, then exit (no backup is run)
)

$ErrorActionPreference = 'Stop'
$Stamp      = Get-Date -Format 'yyyyMMdd_HHmm'
$MysqlDir   = Join-Path $Root 'mysql'
$PgDir      = Join-Path $Root 'postgres'
$LogDir     = Join-Path $Root 'logs'
$Cfg        = Join-Path $Root 'config'
$MysqlBin   = 'C:\Program Files\MySQL\MySQL Server 9.7\bin'
$PgBin      = 'D:\DataWarehouse\pgsql\bin'
$MysqlCnf   = Join-Path $Cfg 'mysql-backup.cnf'
$PgPass     = Join-Path $Cfg 'pgpass.conf'
$Webhook    = Join-Path $Root 'teams-webhook.txt'
$Log        = Join-Path $LogDir "backup_$Stamp.log"
$MinFreeGB  = 10
$Failures   = New-Object System.Collections.Generic.List[string]
$Made       = New-Object System.Collections.Generic.List[object]

New-Item -ItemType Directory -Force $LogDir,$MysqlDir,$PgDir | Out-Null

function Write-Log([string]$m) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  Add-Content -Path $Log -Value $line -Encoding UTF8
  Write-Host $line
}

function Send-Teams([string]$title, [string]$body, [string]$color) {
  try {
    if (-not (Test-Path $Webhook)) { Write-Log 'Teams: webhook file missing, not notifying'; return }
    $url = (Get-Content $Webhook -Raw).Trim()
    $card = @{
      type = 'message'
      attachments = @(@{
        contentType = 'application/vnd.microsoft.card.adaptive'
        content = @{
          '$schema' = 'http://adaptivecards.io/schemas/adaptive-card.json'
          type = 'AdaptiveCard'; version = '1.4'
          body = @(
            @{ type='TextBlock'; size='Medium'; weight='Bolder'; text=$title; color=$color; wrap=$true },
            @{ type='TextBlock'; text=$body; wrap=$true }
          )
        }
      })
    } | ConvertTo-Json -Depth 10
    Invoke-RestMethod -Uri $url -Method Post -ContentType 'application/json; charset=utf-8' `
      -Body ([System.Text.Encoding]::UTF8.GetBytes($card)) -TimeoutSec 30 | Out-Null
    Write-Log "Teams: posted '$title'"
  } catch {
    Write-Log "Teams: could not post ($($_.Exception.Message))"
  }
}

# Runs an exe, returns exit code. stdout/stderr go to files so nothing is printed with secrets.
function Invoke-Native([string]$Exe, [string]$ArgLine, [string]$OutFile, [string]$ErrFile) {
  $p = Start-Process -FilePath $Exe -ArgumentList $ArgLine -NoNewWindow -Wait -PassThru `
         -RedirectStandardOutput $OutFile -RedirectStandardError $ErrFile
  return $p.ExitCode
}

function Compress-Gzip([string]$src, [string]$dst) {
  $in  = [System.IO.File]::OpenRead($src)
  try {
    $out = [System.IO.File]::Create($dst)
    try {
      $gz = New-Object System.IO.Compression.GZipStream($out, [System.IO.Compression.CompressionLevel]::Optimal)
      try { $in.CopyTo($gz, 1MB) } finally { $gz.Dispose() }
    } finally { $out.Dispose() }
  } finally { $in.Dispose() }
}

function Test-Tail([string]$file, [string]$needle) {
  $fs = [System.IO.File]::OpenRead($file)
  try {
    $n = [Math]::Min(2048, $fs.Length); [void]$fs.Seek(-$n, 'End')
    $buf = New-Object byte[] $n; [void]$fs.Read($buf, 0, $n)
    return ([System.Text.Encoding]::UTF8.GetString($buf) -like "*$needle*")
  } finally { $fs.Dispose() }
}

if ($TestTeams) {
  Send-Teams "TEST: backup alerts on $env:COMPUTERNAME" 'This is a test of the nightly-backup alert channel. No action needed.' 'Accent'
  exit 0
}

# ---- single-instance lock ------------------------------------------------------------
$lockPath = Join-Path $Root 'backup.lock'
try { $lock = [System.IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
catch { Write-Log 'Another backup run is in progress. Exiting.'; exit 1 }

try {
  Write-Log "=== Backup start (host $env:COMPUTERNAME, retention $RetentionDays days) ==="

  # ---- preflight -----------------------------------------------------------------------
  foreach ($f in @($MysqlCnf,$PgPass,"$MysqlBin\mysql.exe","$MysqlBin\mysqldump.exe","$PgBin\pg_dump.exe","$PgBin\pg_dumpall.exe","$PgBin\pg_restore.exe")) {
    if (-not (Test-Path $f)) { throw "Required file missing: $f" }
  }
  $freeGB = [math]::Round((Get-PSDrive D).Free / 1GB, 1)
  Write-Log "Free space on D: $freeGB GB"
  if ($freeGB -lt $MinFreeGB) { throw "Only $freeGB GB free on D: (need $MinFreeGB GB). Backup not started." }

  $tmpOut = Join-Path $LogDir 'tmp.out'; $tmpErr = Join-Path $LogDir 'tmp.err'

  # ---- MySQL ---------------------------------------------------------------------------
  Write-Log 'MySQL: listing databases'
  $rc = Invoke-Native "$MysqlBin\mysql.exe" "--defaults-extra-file=`"$MysqlCnf`" -N -B -e `"SHOW DATABASES`"" $tmpOut $tmpErr
  if ($rc -ne 0) { throw "MySQL: cannot list databases (exit $rc): $((Get-Content $tmpErr -Raw).Trim())" }
  $skip = 'information_schema','performance_schema','sys'
  $dbs = @(Get-Content $tmpOut | ForEach-Object { $_.Trim() } | Where-Object { $_ -and ($skip -notcontains $_) })
  if ($dbs.Count -lt 1) { throw 'MySQL: no databases found' }
  Write-Log "MySQL: $($dbs.Count) databases: $($dbs -join ', ')"

  foreach ($db in $dbs) {
    $raw = Join-Path $MysqlDir "${db}_$Stamp.sql"
    $gz  = "$raw.gz"
    $err = Join-Path $LogDir "mysqldump_$db.err"
    try {
      $extra = if ($db -eq 'mysql') { '' } else { '--events ' }
      $dumpArgs = "--defaults-extra-file=`"$MysqlCnf`" --single-transaction --routines --triggers $extra--set-gtid-purged=OFF --no-tablespaces --default-character-set=utf8mb4 --result-file=`"$raw`" --databases `"$db`""
      $rc = Invoke-Native "$MysqlBin\mysqldump.exe" $dumpArgs $tmpOut $err
      if ($rc -ne 0) { throw "mysqldump exit $rc : $((Get-Content $err -Raw).Trim())" }
      if (-not (Test-Path $raw) -or (Get-Item $raw).Length -lt 500) { throw 'dump file missing or empty' }
      if (-not (Test-Tail $raw 'Dump completed')) { throw "dump has no 'Dump completed' marker (truncated?)" }
      Compress-Gzip $raw $gz
      Remove-Item $raw -Force
      $sz = (Get-Item $gz).Length
      $Made.Add([pscustomobject]@{ Name = "mysql:$db"; Bytes = $sz })
      Write-Log ("MySQL: {0} OK ({1:N1} MB gz)" -f $db, ($sz/1MB))
    } catch {
      if (Test-Path $raw) { Remove-Item $raw -Force -ErrorAction SilentlyContinue }
      $Failures.Add("MySQL $db")
      Write-Log "MySQL: $db FAILED - $($_.Exception.Message)"
    } finally { Remove-Item $err -Force -ErrorAction SilentlyContinue }
  }

  # users + grants (so logins/permissions can be rebuilt)
  try {
    $grants = Join-Path $MysqlDir "_users_and_grants_$Stamp.sql"
    $rc = Invoke-Native "$MysqlBin\mysql.exe" "--defaults-extra-file=`"$MysqlCnf`" -N -B -e `"SELECT CONCAT(QUOTE(user),'@',QUOTE(host)) FROM mysql.user WHERE user NOT LIKE 'mysql.%'`"" $tmpOut $tmpErr
    if ($rc -ne 0) { throw "list users exit $rc" }
    $accts = @(Get-Content $tmpOut | Where-Object { $_.Trim() })
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("-- MySQL users and grants, $Stamp")
    foreach ($a in $accts) {
      foreach ($stmt in "SHOW CREATE USER $a", "SHOW GRANTS FOR $a") {
        $rc = Invoke-Native "$MysqlBin\mysql.exe" "--defaults-extra-file=`"$MysqlCnf`" -N -B -r -e `"$stmt`"" $tmpOut $tmpErr
        if ($rc -ne 0) { throw "$stmt exit $rc" }
        foreach ($l in (Get-Content $tmpOut)) { if ($l.Trim()) { $lines.Add($l.TrimEnd(';') + ';') } }
      }
    }
    [System.IO.File]::WriteAllLines($grants, $lines, (New-Object System.Text.UTF8Encoding($false)))
    Compress-Gzip $grants "$grants.gz"; Remove-Item $grants -Force
    $Made.Add([pscustomobject]@{ Name = 'mysql:users+grants'; Bytes = (Get-Item "$grants.gz").Length })
    Write-Log "MySQL: users and grants OK ($($accts.Count) accounts)"
  } catch {
    $Failures.Add('MySQL users+grants')
    Write-Log "MySQL: users+grants FAILED - $($_.Exception.Message)"
  }

  # ---- Postgres ------------------------------------------------------------------------
  $env:PGPASSFILE = $PgPass
  $pgCommon = '-h 127.0.0.1 -p 5432 -U sdc_backup -w'
  $dump = Join-Path $PgDir "DataWarehouse_$Stamp.dump"
  try {
    $err = Join-Path $LogDir 'pg_dump.err'
    $rc = Invoke-Native "$PgBin\pg_dump.exe" "$pgCommon -d DataWarehouse -Fc -f `"$dump`"" $tmpOut $err
    if ($rc -ne 0) { throw "pg_dump exit $rc : $((Get-Content $err -Raw).Trim())" }
    if ((Get-Item $dump).Length -lt 100KB) { throw 'dump suspiciously small' }
    $rc = Invoke-Native "$PgBin\pg_restore.exe" "--list `"$dump`"" $tmpOut $err
    if ($rc -ne 0) { throw "pg_restore --list failed (exit $rc): archive unreadable" }
    $Made.Add([pscustomobject]@{ Name = 'postgres:DataWarehouse'; Bytes = (Get-Item $dump).Length })
    Write-Log ("Postgres: DataWarehouse OK ({0:N1} MB)" -f ((Get-Item $dump).Length/1MB))
  } catch {
    if (Test-Path $dump) { Remove-Item $dump -Force -ErrorAction SilentlyContinue }
    $Failures.Add('Postgres DataWarehouse')
    Write-Log "Postgres: DataWarehouse FAILED - $($_.Exception.Message)"
  } finally { Remove-Item (Join-Path $LogDir 'pg_dump.err') -Force -ErrorAction SilentlyContinue }

  $glob = Join-Path $PgDir "globals_$Stamp.sql"
  try {
    $err = Join-Path $LogDir 'pg_dumpall.err'
    $rc = Invoke-Native "$PgBin\pg_dumpall.exe" "$pgCommon --globals-only --no-role-passwords -f `"$glob`"" $tmpOut $err
    if ($rc -ne 0) { throw "pg_dumpall exit $rc : $((Get-Content $err -Raw).Trim())" }
    if ((Get-Item $glob).Length -lt 200) { throw 'globals file suspiciously small' }
    $Made.Add([pscustomobject]@{ Name = 'postgres:globals'; Bytes = (Get-Item $glob).Length })
    Write-Log 'Postgres: roles/globals OK (no password hashes)'
  } catch {
    if (Test-Path $glob) { Remove-Item $glob -Force -ErrorAction SilentlyContinue }
    $Failures.Add('Postgres globals')
    Write-Log "Postgres: globals FAILED - $($_.Exception.Message)"
  } finally { Remove-Item (Join-Path $LogDir 'pg_dumpall.err') -Force -ErrorAction SilentlyContinue }

  # ---- retention (only after a fully clean run) ----------------------------------------
  if ($Failures.Count -eq 0) {
    $cut = (Get-Date).AddDays(-$RetentionDays)
    $old  = @(Get-ChildItem $MysqlDir -File | Where-Object { $_.Name -match '\.sql\.gz$' -and $_.LastWriteTime -lt $cut })
    $old += @(Get-ChildItem $PgDir -File | Where-Object { $_.Name -match '\.(dump|sql)$' -and $_.LastWriteTime -lt $cut })
    foreach ($f in $old) { Remove-Item $f.FullName -Force; Write-Log "Retention: removed $($f.Name)" }
    Get-ChildItem $LogDir -File -Filter 'backup_*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | Remove-Item -Force
  } else {
    Write-Log 'Retention: skipped because this run had failures (old backups kept)'
  }
}
catch {
  $Failures.Add("Run aborted: $($_.Exception.Message)")
  Write-Log "FATAL: $($_.Exception.Message)"
}
finally {
  Remove-Item (Join-Path $LogDir 'tmp.out'),(Join-Path $LogDir 'tmp.err') -Force -ErrorAction SilentlyContinue
  if ($lock) { $lock.Dispose(); Remove-Item $lockPath -Force -ErrorAction SilentlyContinue }
}

# ---- result ------------------------------------------------------------------------------
$totalMB = [math]::Round((($Made | Measure-Object Bytes -Sum).Sum) / 1MB, 1)
if ($Failures.Count -gt 0) {
  Write-Log "=== Backup FAILED: $($Failures -join '; ') ==="
  Send-Teams "Backup FAILED on $env:COMPUTERNAME" ("{0} item(s) failed: {1}. Older backups were kept. Log: {2}" -f $Failures.Count, ($Failures -join '; '), $Log) 'Attention'
  exit 1
}
Write-Log "=== Backup OK: $($Made.Count) files, $totalMB MB ==="
if ($NotifyOnSuccess) {
  Send-Teams "Backup OK on $env:COMPUTERNAME" ("{0} files, {1} MB. MySQL and DataWarehouse." -f $Made.Count, $totalMB) 'Good'
}
exit 0
