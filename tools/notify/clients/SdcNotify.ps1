<#
  Caller for PowerShell scripts (Windows PowerShell 5.1 and later). Dot-source it:

    . "D:\AI Projects\Centrailized library\tools\notify\clients\SdcNotify.ps1"
    Send-SdcCheckIn -Name 'nightly-backup' -Status ok
    Send-SdcCheckIn -Name 'nightly-backup' -Status fail -Detail '2 item(s) failed: ...'
    Send-SdcAlert   -Source 'backup' -Key 'disk-space' -Title 'D: is nearly full' -Detail '4 GB free'
    Resolve-SdcAlert -Source 'backup' -Key 'disk-space'

  Every function returns $true or $false and never throws: an alert that cannot
  be sent must not fail the job that raised it. The reason is in $SdcNotifyLastError.
#>

$script:SdcNotifyUrl = if ($env:SDC_NOTIFY_URL) { $env:SDC_NOTIFY_URL } else { 'http://127.0.0.1:4016' }
$script:SdcNotifyLastError = $null

function Invoke-SdcNotify([string]$Path, [hashtable]$Body) {
  try {
    $clean = @{}
    foreach ($k in $Body.Keys) { if ($null -ne $Body[$k] -and $Body[$k] -ne '') { $clean[$k] = $Body[$k] } }
    $json = [Text.Encoding]::UTF8.GetBytes(($clean | ConvertTo-Json -Compress))
    Invoke-RestMethod -Uri ($script:SdcNotifyUrl + $Path) -Method Post -ContentType 'application/json' -Body $json -TimeoutSec 5 | Out-Null
    $script:SdcNotifyLastError = $null
    return $true
  } catch {
    $script:SdcNotifyLastError = "could not reach sdc-notify ($Path): $($_.Exception.Message)"
    return $false
  }
}

function Send-SdcAlert {
  param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$Key,
    [Parameter(Mandatory)][string]$Title,
    [string]$Detail,
    [ValidateSet('error', 'warning')][string]$Severity = 'error'
  )
  Invoke-SdcNotify '/alert' @{ source = $Source; key = $Key; title = $Title; detail = $Detail; severity = $Severity }
}

function Resolve-SdcAlert {
  param([Parameter(Mandatory)][string]$Source, [Parameter(Mandatory)][string]$Key, [string]$Detail)
  Invoke-SdcNotify '/resolve' @{ source = $Source; key = $Key; detail = $Detail }
}

function Send-SdcCheckIn {
  param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][ValidateSet('ok', 'fail')][string]$Status,
    [string]$Detail
  )
  Invoke-SdcNotify '/checkin' @{ name = $Name; status = $Status; detail = $Detail }
}
