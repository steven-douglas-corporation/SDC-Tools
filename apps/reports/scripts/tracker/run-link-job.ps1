# The scheduled run of the job that keeps pull requests and tracker cards together
# (link-pull-requests.ts). Windows Task Scheduler starts this; it is not run through pm2,
# because it needs the GitHub sign-in of the person whose task it is, which pm2 (SYSTEM) lacks.
#
# Set it up once, from the production folder, as the person whose GitHub sign-in it should use:
#
#   schtasks /Create /TN "SDC Tracker - link pull requests" /SC MINUTE /MO 30 /F /TR "powershell -NoProfile -ExecutionPolicy Bypass -File \"D:\AI Projects\Centrailized library\apps\reports\scripts\tracker\run-link-job.ps1\""
#
# That runs only while that person is signed in to the server. To have it run whether or not
# they are, add  /RU <their login> /RP *  and type the password when asked.
#
# What it reads from apps\reports\.env:
#   TRACKER_LINK_AS      the email of the tracker person the changes are made as. Required.
#   TRACKER_LINK_CLOSE   "on" to let it move cards (close what is done, start what is partly
#                        done). Anything else, or missing: it links and comments only.
#   TRACKER_DATABASE_URL, TRACKER_AI_API_KEY   as the app uses them.
#
# What it wrote is in apps\reports\logs\tracker-link.log (kept under about 5 MB).

param(
    # How many of the latest pull requests each run looks at.
    [int]$Recent = 20
)

$ErrorActionPreference = 'Continue'

$app = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$logDir = Join-Path $app 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force $logDir | Out-Null }
$log = Join-Path $logDir 'tracker-link.log'
if ((Test-Path $log) -and ((Get-Item $log).Length -gt 5MB)) {
    Move-Item -Force $log "$log.old"
}

Set-Location $app
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Add-Content -Path $log -Encoding utf8 -Value "`n===== $stamp ====="

# cmd /c so that everything the job prints, on either stream, lands in the log as plain text.
$command = "npx tsx -r ./scripts/shim-server-only.cjs scripts/tracker/link-pull-requests.ts --recent $Recent --write --checkin 2>&1"
cmd /c $command | ForEach-Object { Add-Content -Path $log -Encoding utf8 -Value "$_" }
$code = $LASTEXITCODE
Add-Content -Path $log -Encoding utf8 -Value "exit code $code"
exit $code
