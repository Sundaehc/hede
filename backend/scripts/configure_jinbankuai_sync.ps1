[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$Python = (Join-Path $PSScriptRoot '..\.venv\Scripts\pythonw.exe'),
    [string]$UserId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
)

$ErrorActionPreference = 'Stop'
$name = 'HedeSyncJinbankuaiCode'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$script = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'sync_jinbankuai.py')).ProviderPath
$exe = (Resolve-Path -LiteralPath $Python).ProviderPath
$arguments = '-I -X utf8 "' + $script + '" --apply'
if ($UserId -in @('SYSTEM','LOCAL SERVICE','NETWORK SERVICE','S-1-5-18')) {
    throw 'Use an interactive account with read access to the Gitee repository.'
}
$existing = Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
if ($existing -and ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Arguments -ne $arguments)) {
    throw 'A task with this name already runs another command. Nothing changed.'
}
if ($PSCmdlet.ShouldProcess($name, "Register hourly sync in $root")) {
    $action = New-ScheduledTaskAction -Execute $exe -Argument $arguments -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(1) -RepetitionInterval (New-TimeSpan -Hours 1)
    $principal = New-ScheduledTaskPrincipal -UserId $UserId -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $definition = New-ScheduledTask -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Check Gitee hourly and merge validated Jinbankuai module changes into the Hede workspace. No deployment.'
    Register-ScheduledTask -TaskPath '\' -TaskName $name -InputObject $definition -Force | Out-Null
    $job = Get-ScheduledTask -TaskPath '\' -TaskName $name
    if ($job.Actions[0].Execute -ne $exe -or $job.Actions[0].Arguments -ne $arguments -or
        $job.Actions[0].WorkingDirectory -ne $root -or $job.Triggers[0].Repetition.Interval -notin @('PT1H', 'PT60M') -or
        $job.Principal.LogonType -ne 'Interactive' -or $job.Principal.RunLevel -ne 'Limited') {
        throw 'Task registration read-back did not match the requested hourly schedule.'
    }
    $job | Select-Object TaskName, State, @{Name='Repeat';Expression={$_.Triggers[0].Repetition.Interval}}
}
