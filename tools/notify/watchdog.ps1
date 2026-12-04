<#
  Watches sdc-notify from outside pm2. Run it as a scheduled task every 10 minutes.

  If the service does not answer /health, this posts straight to the Teams
  webhook in tools\notify\.env: once when it goes down, and once when it is back.
  It is the only alert that does not go through the service, because it is the
  one that reports the service itself.

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File watchdog.ps1
#>
param(
  [string]$Url = 'http://127.0.0.1:4016/health',
  [string]$EnvFile = (Join-Path $PSScriptRoot '.env'),
  [string]$StateFile = (Join-Path $PSScriptRoot 'data\watchdog-down.txt')
)

$up = $false
foreach ($try in 1..3) {
  try {
    if ((Invoke-RestMethod -Uri $Url -TimeoutSec 5).ok) { $up = $true; break }
  } catch { Start-Sleep -Seconds 5 }
}

$wasDown = Test-Path $StateFile
if ($up -and -not $wasDown) { exit 0 }      # normal
if (-not $up -and $wasDown) { exit 1 }      # already reported

$webhook = $null
if (Test-Path $EnvFile) {
  $line = Get-Content $EnvFile | Where-Object { $_ -match '^\s*NOTIFY_TEAMS_WEBHOOK_URL\s*=' } | Select-Object -First 1
  if ($line) { $webhook = ($line -split '=', 2)[1].Trim().Trim('"') }
}

if ($up) {
  $title = "Alerting is back on $env:COMPUTERNAME"
  $text = 'The sdc-notify service is answering again.'
  $color = 'Good'
} else {
  $title = "Alerting is DOWN on $env:COMPUTERNAME"
  $text = 'The sdc-notify service is not answering. Until it is back, backup, data load and app alerts will not be sent. Check: pm2 status sdc-notify'
  $color = 'Attention'
}

$card = @{
  type        = 'message'
  attachments = @(@{
      contentType = 'application/vnd.microsoft.card.adaptive'
      content     = @{
        '$schema' = 'http://adaptivecards.io/schemas/adaptive-card.json'
        type      = 'AdaptiveCard'
        version   = '1.4'
        body      = @(
          @{ type = 'TextBlock'; text = $title; weight = 'Bolder'; size = 'Medium'; color = $color; wrap = $true },
          @{ type = 'TextBlock'; text = $text; wrap = $true }
        )
      }
    })
}

try {
  if (-not $webhook) { throw 'NOTIFY_TEAMS_WEBHOOK_URL is not set' }
  $body = [Text.Encoding]::UTF8.GetBytes(($card | ConvertTo-Json -Depth 10 -Compress))
  Invoke-RestMethod -Uri $webhook -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 15 | Out-Null
  # Remember the state only once Teams has it, so a failed post is tried again next run.
  if ($up) { Remove-Item $StateFile -ErrorAction SilentlyContinue }
  else {
    New-Item -ItemType Directory -Force (Split-Path $StateFile) | Out-Null
    Set-Content $StateFile (Get-Date -Format o)
  }
} catch {
  Write-Error "watchdog: could not post to Teams: $($_.Exception.Message)"
}
if ($up) { exit 0 } else { exit 1 }
