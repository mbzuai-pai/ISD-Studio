<#
Block outbound connections for the given programs, run a command, then report every
connection the Windows Filtering Platform blocked for them while it ran (event 5157).

  windows-firewall.ps1 -Mode expect-none|expect-attempt -Programs a.exe,b.exe -Command cmd,arg...

Windows Firewall does not filter loopback, so the shell still reaches its service.
expect-none fails if anything was blocked: a pass shows that the listed programs made
no connection attempt. Name lookups go through the DNS Client service (svchost), which
is not listed, so they are neither blocked nor recorded. expect-attempt (the negative
control, probe.py denied) fails unless a blocked attempt was recorded, which shows the
audit works. Run as administrator. The firewall profiles, the audit policy and the
block rules are changed only while the command runs: the script saves them first and
restores them on every exit, including an error or Ctrl-C. A forced kill cannot be
handled; its rules are left in a group named "ISD offline <id>".
#>
param(
    [Parameter(Mandatory)][ValidateSet('expect-none', 'expect-attempt')][string]$Mode,
    [Parameter(Mandatory)][string[]]$Programs,
    [Parameter(Mandatory)][string[]]$Command
)
$ErrorActionPreference = 'Stop'

$profiles = @(Get-NetFirewallProfile -All | Select-Object Name, Enabled, DefaultOutboundAction)
$group = "ISD offline $([guid]::NewGuid())"
$auditBackup = Join-Path ([IO.Path]::GetTempPath()) "isd-audit-$([guid]::NewGuid()).csv"
auditpol /backup /file:$auditBackup | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not save the audit policy' }
try {
    Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Allow
    auditpol /set /subcategory:"Filtering Platform Connection" /failure:enable | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not enable the Filtering Platform Connection audit' }
    foreach ($program in $Programs) {
        $resolved = (Resolve-Path -LiteralPath $program).Path
        # Rules the machine already has for the program (an installer's allow rule, for
        # example) are listed; block rules take precedence over them.
        $file = [IO.Path]::GetFileName($resolved)
        $existing = @(Get-NetFirewallApplicationFilter -Program $resolved -ErrorAction SilentlyContinue |
            Get-NetFirewallRule -ErrorAction SilentlyContinue)
        foreach ($rule in $existing) {
            Write-Host "Existing rule for ${file}: $($rule.DisplayName) ($($rule.Direction), $($rule.Action), enabled $($rule.Enabled))"
        }
        New-NetFirewallRule -DisplayName "${group}: $resolved" -Group $group `
            -Direction Outbound -Action Block -Program $resolved -Profile Any | Out-Null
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
    # Name each blocked address from the DNS Client cache where the system resolved it.
    $hostnames = @{}
    Get-DnsClientCache -ErrorAction SilentlyContinue | Where-Object { $_.Data } |
        ForEach-Object { $hostnames[[string]$_.Data] = $_.Entry }
    foreach ($record in @($blocked | Select-Object -First 50)) {
        $address = [string]$record.Properties[5].Value
        $line = "  {0:HH:mm:ss.fff} PID {1} {2} -> {3}:{4} {5}" -f $record.TimeCreated, $record.Properties[0].Value, $record.Properties[1].Value, $address, $record.Properties[6].Value, $hostnames[$address]
        Write-Host $line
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
} finally {
    # Each step is attempted even if an earlier one fails; a failure is reported after.
    $failed = @()
    try { Get-NetFirewallRule -Group $group -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
    catch { $failed += "block rules ($_)" }
    foreach ($saved in $profiles) {
        try {
            Set-NetFirewallProfile -Name $saved.Name -Enabled $saved.Enabled `
                -DefaultOutboundAction $saved.DefaultOutboundAction
        } catch { $failed += "firewall profile $($saved.Name) ($_)" }
    }
    auditpol /restore /file:$auditBackup | Out-Null
    if ($LASTEXITCODE -ne 0) { $failed += 'audit policy' }
    Remove-Item -LiteralPath $auditBackup -ErrorAction SilentlyContinue
    if ($failed) {
        Write-Warning "Could not restore: $($failed -join '; ')"
    } else {
        Write-Host 'Restored the firewall profiles and the audit policy, and removed the block rules.'
    }
}
if ($failed) { throw "Could not restore: $($failed -join '; ')" }
