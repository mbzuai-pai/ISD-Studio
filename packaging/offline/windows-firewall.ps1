<#
Block outbound connections for the given programs, run a command, then report every
connection the Windows Filtering Platform blocked for them while it ran (event 5157).

  windows-firewall.ps1 -Mode expect-none|expect-attempt -Programs a.exe,b.exe -Command cmd,arg...

Windows Firewall does not filter loopback, so the shell still reaches its service.
expect-none fails if anything was blocked: a pass shows that the listed programs made
no connection attempt. Name lookups go through the DNS Client service (svchost), which
is not listed, so they are neither blocked nor recorded. expect-attempt (the negative
control, probe.py denied) fails unless a blocked attempt was recorded, which shows the
audit works. Run as administrator on a disposable machine: the firewall profile and
its audit policy are switched on.
#>
param(
    [Parameter(Mandatory)][ValidateSet('expect-none', 'expect-attempt')][string]$Mode,
    [Parameter(Mandatory)][string[]]$Programs,
    [Parameter(Mandatory)][string[]]$Command
)
$ErrorActionPreference = 'Stop'

Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Allow
auditpol /set /subcategory:"Filtering Platform Connection" /failure:enable | Out-Null
foreach ($program in $Programs) {
    $resolved = (Resolve-Path -LiteralPath $program).Path
    if (-not (Get-NetFirewallApplicationFilter -Program $resolved -ErrorAction SilentlyContinue)) {
        New-NetFirewallRule -DisplayName "ISD offline: $resolved" -Group 'ISD offline' `
            -Direction Outbound -Action Block -Program $resolved -Profile Any | Out-Null
    }
}

# Audit events reach the Security log a few seconds after the attempt. Let events of
# an earlier run (such as the negative control) arrive before the window opens.
Start-Sleep -Seconds 10
$start = Get-Date
& $Command[0] @($Command | Select-Object -Skip 1)
$status = $LASTEXITCODE
Start-Sleep -Seconds 10

$names = $Programs | ForEach-Object { [IO.Path]::GetFileName($_).ToLowerInvariant() }
$blocked = @(Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = 5157; StartTime = $start } -ErrorAction SilentlyContinue |
    Where-Object { $names -contains [IO.Path]::GetFileName($_.Properties[1].Value).ToLowerInvariant() })
Write-Host ("Firewall ({0}): {1} blocked connection attempts from {2:HH:mm:ss.fff} to {3:HH:mm:ss.fff}" -f $Mode, $blocked.Count, $start, (Get-Date))
$blocked | Select-Object -First 50 | ForEach-Object {
    Write-Host ("  {0:HH:mm:ss.fff} PID {1} {2} -> {3}:{4}" -f $_.TimeCreated, $_.Properties[0].Value, $_.Properties[1].Value, $_.Properties[5].Value, $_.Properties[6].Value)
}

if ($Mode -eq 'expect-none' -and $blocked.Count -ne 0) { throw 'Network attempts while offline' }
if ($Mode -eq 'expect-attempt' -and $blocked.Count -eq 0) { throw 'The audit recorded no attempt for the negative control' }
if ($status -ne 0) { throw "The command exited with $status" }
if ($Mode -eq 'expect-attempt') {
    Write-Host 'RESULT (negative control): the firewall refused the connection and the audit recorded it.'
} else {
    Write-Host ('RESULT: works with the network blocked, and the audit recorded no connection attempt by the listed programs. ' +
        'Name lookups are made by the DNS Client service, not by these programs, so they are not covered.')
}
