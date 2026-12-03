<#
  SDC nightly database backup  (SERVER-APP1)
  -------------------------------------------------------------------------
  What it does, in order:
    0. Housekeeping: removes leftovers of an earlier killed run (*.partial), then deletes
                 backups older than $RetentionDays days (at the start, and again after the dumps).
                 The newest file of each kind is ALWAYS
                 kept, so a database that keeps failing can never leave you with nothing, and a
                 failing database cannot stop the cleanup (which would eventually fill the disk).
    1. MySQL   : every database except information_schema / performance_schema / sys,
                 one gzip'd .sql file each (D:\Backups\mysql), plus a users-and-grants file.
                 The users-and-grants file and the `mysql` dump contain MySQL password hashes.
    2. Postgres: DataWarehouse (pg_dump custom format) and the roles (globals only,
                 no Postgres password hashes)  (D:\Backups\postgres).
    3. Verifies each file (size, a clean "dump completed" marker / pg_restore --list).
       Files are written as *.partial and only renamed to their final name once they pass,
       so a half-written file can never look like a backup.
    4. Posts to the Teams webhook on failure (and on success if $NotifyOnSuccess = $true).

  Runs as SYSTEM from Windows Task Scheduler. Credentials live in D:\Backups\config
  (admins + SYSTEM only). Nothing secret is written to the log or sent to Teams.
  Exit code 0 = all good, 1 = something failed (Task Scheduler shows it as failed).
  -TestTeams sends one test post and exits 0 only if Teams accepted it (1 otherwise).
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

# Returns $true only if Teams accepted the post.
function Send-Teams([string]$title, [string]$body, [string]$color) {
  try {
    if (-not (Test-Path $Webhook)) { Write-Log 'Teams: webhook file missing, not notifying'; return $false }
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
    return $true
  } catch {
    Write-Log "Teams: could not post ($($_.Exception.Message))"
    return $false
  }
}

# Runs an exe, returns exit code. stdout/stderr go to files so nothing is printed with secrets.
function Invoke-Native([string]$Exe, [string]$ArgLine, [string]$OutFile, [string]$ErrFile) {
  $p = Start-Process -FilePath $Exe -ArgumentList $ArgLine -NoNewWindow -Wait -PassThru `
         -RedirectStandardOutput $OutFile -RedirectStandardError $ErrFile
  return $p.ExitCode
}

# Writes "$dst.partial" then renames it, so a failed compression never leaves a file that looks like a backup.
function Compress-Gzip([string]$src, [string]$dst) {
  $tmp = "$dst.partial"
  if (Test-Path $tmp) { Remove-Item $tmp -Force }
  $in  = [System.IO.File]::OpenRead($src)
  try {
    $out = [System.IO.File]::Create($tmp)
    try {
      $gz = New-Object System.IO.Compression.GZipStream($out, [System.IO.Compression.CompressionLevel]::Optimal)
      try { $in.CopyTo($gz, 1MB) } finally { $gz.Dispose() }
    } finally { $out.Dispose() }
  } catch {
    $in.Dispose()
    if (Test-Path $tmp) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
    throw
  }
  $in.Dispose()
  Move-Item -Path $tmp -Destination $dst -Force
}

function Test-Tail([string]$file, [string]$needle) {
  $fs = [System.IO.File]::OpenRead($file)
  try {
    $n = [Math]::Min(2048, $fs.Length); [void]$fs.Seek(-$n, 'End')
    $buf = New-Object byte[] $n; [void]$fs.Read($buf, 0, $n)
    return ([System.Text.Encoding]::UTF8.GetString($buf) -like "*$needle*")
  } finally { $fs.Dispose() }
}

# Deletes one file for housekeeping. A file that cannot be deleted (held open by antivirus, a copy job,
# someone restoring from it) is logged and reported as a failure, but never stops the run or the dumps.
function Remove-Safe([string]$path, [string]$what) {
  try { Remove-Item -LiteralPath $path -Force -ErrorAction Stop; Write-Log "${what}: removed $(Split-Path $path -Leaf)" }
  catch { Write-Log "${what}: could not remove $(Split-Path $path -Leaf): $($_.Exception.Message)"; $msg = "Cleanup could not delete $(Split-Path $path -Leaf)"; if (-not $script:Failures.Contains($msg)) { $script:Failures.Add($msg) } }
}

# Files from a killed run. Only ever called while holding the single-instance lock.
function Remove-Leftovers {
  foreach ($dir in $MysqlDir, $PgDir) {
    Get-ChildItem $dir -File -Filter '*.partial' -ErrorAction SilentlyContinue | ForEach-Object {
      Remove-Safe $_.FullName 'Cleanup (leftover)'
    }
  }
}

# Deletes final backup files older than the cutoff, but never the newest file of each kind
# (kind = the name before the _yyyyMMdd_HHmm stamp), so nothing is ever left with zero copies.
function Invoke-Retention([int]$days) {
  $cut = (Get-Date).AddDays(-$days)
  foreach ($set in @(@{ Dir = $MysqlDir; Ext = 'sql\.gz' }, @{ Dir = $PgDir; Ext = 'dump|sql' })) {
    $rx = '^(?<kind>.+)_(?<stamp>\d{8}_\d{4})\.(' + $set.Ext + ')$'
    $files = @(Get-ChildItem $set.Dir -File | ForEach-Object {
                 if ($_.Name -match $rx) { [pscustomobject]@{ File = $_; Kind = $Matches['kind']; Stamp = $Matches['stamp'] } }
               })
    foreach ($grp in ($files | Group-Object Kind)) {
      $newest = ($grp.Group | Sort-Object Stamp -Descending | Select-Object -First 1).File.FullName
      foreach ($x in $grp.Group) {
        if ($x.File.FullName -ne $newest -and $x.File.LastWriteTime -lt $cut) {
          Remove-Safe $x.File.FullName 'Retention'
        }
      }
    }
  }
  Get-ChildItem $LogDir -File -Filter 'backup_*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | ForEach-Object { Remove-Safe $_.FullName 'Log cleanup' }
}

if ($TestTeams) {
  $ok = Send-Teams "TEST: backup alerts on $env:COMPUTERNAME" 'This is a test of the nightly-backup alert channel. No action needed.' 'Accent'
  if ($ok) { exit 0 } else { exit 1 }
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

  # ---- housekeeping: runs first and whatever happens later, so it can never be blocked ----
  Remove-Leftovers
  Invoke-Retention $RetentionDays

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
    $raw = Join-Path $MysqlDir "${db}_$Stamp.sql.partial"
    $gz  = Join-Path $MysqlDir "${db}_$Stamp.sql.gz"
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

  # users + grants (so logins/permissions can be rebuilt). The password hashes are written as
  # hex (print_identified_with_as_hex) so they survive being saved and loaded back as text.
  $grants   = Join-Path $MysqlDir "_users_and_grants_$Stamp.sql.partial"
  $grantsGz = Join-Path $MysqlDir "_users_and_grants_$Stamp.sql.gz"
  try {
    $rc = Invoke-Native "$MysqlBin\mysql.exe" "--defaults-extra-file=`"$MysqlCnf`" -N -B -e `"SELECT CONCAT(QUOTE(user),'@',QUOTE(host)) FROM mysql.user WHERE user NOT LIKE 'mysql.%'`"" $tmpOut $tmpErr
    if ($rc -ne 0) { throw "list users exit $rc" }
    $accts = @(Get-Content $tmpOut | Where-Object { $_.Trim() })
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("-- MySQL users and grants, $Stamp")
    foreach ($a in $accts) {
      foreach ($stmt in "SET SESSION print_identified_with_as_hex=ON; SHOW CREATE USER $a", "SHOW GRANTS FOR $a") {
        $rc = Invoke-Native "$MysqlBin\mysql.exe" "--defaults-extra-file=`"$MysqlCnf`" -N -B -r -e `"$stmt`"" $tmpOut $tmpErr
        if ($rc -ne 0) { throw "$stmt exit $rc" }
        foreach ($l in (Get-Content $tmpOut)) { if ($l.Trim()) { $lines.Add($l.TrimEnd(';') + ';') } }
      }
    }
    [System.IO.File]::WriteAllLines($grants, $lines, (New-Object System.Text.UTF8Encoding($false)))
    Compress-Gzip $grants $grantsGz; Remove-Item $grants -Force
    $Made.Add([pscustomobject]@{ Name = 'mysql:users+grants'; Bytes = (Get-Item $grantsGz).Length })
    Write-Log "MySQL: users and grants OK ($($accts.Count) accounts)"
  } catch {
    if (Test-Path $grants) { Remove-Item $grants -Force -ErrorAction SilentlyContinue }
    $Failures.Add('MySQL users+grants')
    Write-Log "MySQL: users+grants FAILED - $($_.Exception.Message)"
  }

  # ---- Postgres ------------------------------------------------------------------------
  $env:PGPASSFILE = $PgPass
  $pgCommon = '-h 127.0.0.1 -p 5432 -U sdc_backup -w'
  $dumpFinal = Join-Path $PgDir "DataWarehouse_$Stamp.dump"
  $dump      = "$dumpFinal.partial"
  try {
    $err = Join-Path $LogDir 'pg_dump.err'
    $rc = Invoke-Native "$PgBin\pg_dump.exe" "$pgCommon -d DataWarehouse -Fc -f `"$dump`"" $tmpOut $err
    if ($rc -ne 0) { throw "pg_dump exit $rc : $((Get-Content $err -Raw).Trim())" }
    if ((Get-Item $dump).Length -lt 100KB) { throw 'dump suspiciously small' }
    $rc = Invoke-Native "$PgBin\pg_restore.exe" "--list `"$dump`"" $tmpOut $err
    if ($rc -ne 0) { throw "pg_restore --list failed (exit $rc): archive unreadable" }
    Move-Item -Path $dump -Destination $dumpFinal -Force
    $Made.Add([pscustomobject]@{ Name = 'postgres:DataWarehouse'; Bytes = (Get-Item $dumpFinal).Length })
    Write-Log ("Postgres: DataWarehouse OK ({0:N1} MB)" -f ((Get-Item $dumpFinal).Length/1MB))
  } catch {
    if (Test-Path $dump) { Remove-Item $dump -Force -ErrorAction SilentlyContinue }
    $Failures.Add('Postgres DataWarehouse')
    Write-Log "Postgres: DataWarehouse FAILED - $($_.Exception.Message)"
  } finally { Remove-Item (Join-Path $LogDir 'pg_dump.err') -Force -ErrorAction SilentlyContinue }

  $globFinal = Join-Path $PgDir "globals_$Stamp.sql"
  $glob      = "$globFinal.partial"
  try {
    $err = Join-Path $LogDir 'pg_dumpall.err'
    $rc = Invoke-Native "$PgBin\pg_dumpall.exe" "$pgCommon --globals-only --no-role-passwords -f `"$glob`"" $tmpOut $err
    if ($rc -ne 0) { throw "pg_dumpall exit $rc : $((Get-Content $err -Raw).Trim())" }
    if ((Get-Item $glob).Length -lt 200) { throw 'globals file suspiciously small' }
    Move-Item -Path $glob -Destination $globFinal -Force
    $Made.Add([pscustomobject]@{ Name = 'postgres:globals'; Bytes = (Get-Item $globFinal).Length })
    Write-Log 'Postgres: roles/globals OK (no Postgres password hashes; logins need new passwords after a restore)'
  } catch {
    if (Test-Path $glob) { Remove-Item $glob -Force -ErrorAction SilentlyContinue }
    $Failures.Add('Postgres globals')
    Write-Log "Postgres: globals FAILED - $($_.Exception.Message)"
  } finally { Remove-Item (Join-Path $LogDir 'pg_dumpall.err') -Force -ErrorAction SilentlyContinue }

  # Again now that this run's files exist, so the older copies they replace can go. Safe even
  # when some dumps failed: the newest file of each kind is never removed.
  Invoke-Retention $RetentionDays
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
  [void](Send-Teams "Backup FAILED on $env:COMPUTERNAME" ("{0} item(s) failed: {1}. The newest earlier backup of each is kept. Log: {2}" -f $Failures.Count, ($Failures -join '; '), $Log) 'Attention')
  exit 1
}
Write-Log "=== Backup OK: $($Made.Count) files, $totalMB MB ==="
if ($NotifyOnSuccess) {
  [void](Send-Teams "Backup OK on $env:COMPUTERNAME" ("{0} files, {1} MB. MySQL and DataWarehouse." -f $Made.Count, $totalMB) 'Good')
}
exit 0
