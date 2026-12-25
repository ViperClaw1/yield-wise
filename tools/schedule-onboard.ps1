#Requires -Version 7.4
[CmdletBinding()]
param(
    [ValidateSet('Plan', 'Register', 'Dispatch')]
    [string]$Mode = 'Plan',
    [Parameter(Mandatory)]
    [string]$BatchPath,
    [Parameter(Mandatory)]
    [ValidatePattern('^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$')]
    [string]$AtUtc,
    [string]$BatchSha256
)

$ErrorActionPreference = 'Stop'
$repo = 'ViperClaw1/yield-wise'
$branch = 'pilot-50/onboard-diagnostics'
$workflow = 'ingest-onboard.yml'
$scheduled = [DateTimeOffset]::ParseExact(
    $AtUtc, "yyyy-MM-dd'T'HH:mm:ss'Z'",
    [Globalization.CultureInfo]::InvariantCulture,
    [Globalization.DateTimeStyles]::AssumeUniversal
)
$batchFile = (Resolve-Path -LiteralPath $BatchPath).Path
$batchBytes = [IO.File]::ReadAllBytes($batchFile)
$actualSha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($batchBytes))
if ($Mode -eq 'Dispatch' -and $actualSha256 -ne $BatchSha256) {
    throw 'The batch does not match the version registered in Task Scheduler.'
}
$banks = @([Text.Encoding]::UTF8.GetString($batchBytes).TrimStart([char]0xFEFF) | ConvertFrom-Csv)
if ($banks.Count -lt 1 -or @($banks.institution | Sort-Object -Unique).Count -ne $banks.Count) {
    throw 'Batch must contain at least one bank with no duplicate institution IDs.'
}

function Assert-BankWindow([DateTimeOffset]$Start, [TimeZoneInfo]$Zone) {
    $end = $Start.AddMinutes(15)
    if ($Start.UtcDateTime.Date -ne $scheduled.UtcDateTime.Date -or
        $Start.UtcDateTime.Hour -lt 3 -or $end.UtcDateTime.TimeOfDay -ge [TimeSpan]::FromHours(11)) {
        throw "Outside the dispatch window for $AtUtc (03:00–11:00 UTC, including a 15-minute margin)."
    }
    foreach ($instant in @($Start, $end)) {
        $hour = [TimeZoneInfo]::ConvertTime($instant, $Zone).Hour
        if ($hour -ge 6 -and $hour -lt 22) {
            throw "Outside the 22:00–06:00 bank-local window in $($Zone.Id)."
        }
    }
}

foreach ($bank in $banks) {
    if ($bank.institution -cnotmatch '^fdic:\d+$') {
        throw "Invalid FDIC ID: $($bank.institution)"
    }
    $address = $null
    if (-not [Uri]::TryCreate($bank.url, [UriKind]::Absolute, [ref]$address) -or
        $address.Scheme -ne 'https' -or -not $address.Host -or $address.UserInfo) {
        throw "An HTTPS rates URL is required for $($bank.institution)."
    }
    Assert-BankWindow $scheduled ([TimeZoneInfo]::FindSystemTimeZoneById($bank.time_zone))
}

if ($Mode -eq 'Plan') {
    $banks | Select-Object institution, url, time_zone, @{Name = 'dispatch_utc'; Expression = { $AtUtc }}
    return
}

$gh = (Get-Command gh -CommandType Application).Source
$stamp = $scheduled.ToString('yyyyMMdd-HHmmss')
$taskName = "Yield Wise onboard $stamp UTC"
$logDirectory = Join-Path (Split-Path -Parent $PSScriptRoot) 'test-results'
$logPath = Join-Path $logDirectory "onboard-$stamp.jsonl"

if ($Mode -eq 'Register') {
    if ($scheduled -le [DateTimeOffset]::UtcNow) { throw 'The start time must be in the future.' }
    $permission = & $gh repo view $repo --json viewerPermission --jq .viewerPermission
    if ($LASTEXITCODE -ne 0 -or $permission -notin @('WRITE', 'MAINTAIN', 'ADMIN')) {
        throw "The signed-in GitHub account needs write access to $repo."
    }
    $remoteBranch = & $gh api "repos/$repo/git/ref/heads/$branch" --jq .ref
    if ($LASTEXITCODE -ne 0 -or $remoteBranch -cne "refs/heads/$branch") {
        throw "Publish $branch to $repo before registering the task."
    }

    $shell = (Get-Process -Id $PID).Path
    $arguments = '-NoProfile -NonInteractive -File "{0}" -Mode Dispatch -BatchPath "{1}" -AtUtc {2} -BatchSha256 {3}' -f
        $PSCommandPath, $batchFile, $AtUtc, $actualSha256
    $action = New-ScheduledTaskAction -Execute $shell -Argument $arguments
    $trigger = New-ScheduledTaskTrigger -Once -At $scheduled.LocalDateTime
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal
    return
}

if ([DateTimeOffset]::UtcNow -lt $scheduled) { throw 'The scheduled start time has not arrived.' }
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
# CreateNew atomically claims this slot. A partial dispatch must be reconciled from the log.
$claim = [IO.File]::Open($logPath, [IO.FileMode]::CreateNew)
$claim.Dispose()
$endpoint = "repos/$repo/actions/workflows/$workflow/dispatches"

foreach ($bank in $banks) {
    $now = [DateTimeOffset]::UtcNow
    $record = [ordered]@{ time = $now.ToString('o'); institution = $bank.institution }
    try {
        Assert-BankWindow $now ([TimeZoneInfo]::FindSystemTimeZoneById($bank.time_zone))
        $body = @{ ref = $branch; inputs = @{ institution = $bank.institution; url = $bank.url } }
        $response = $body | ConvertTo-Json -Depth 3 -Compress |
            & $gh api --method POST -H 'X-GitHub-Api-Version: 2026-03-10' $endpoint --input -
        if ($LASTEXITCODE -ne 0) { throw 'GitHub dispatch failed. Check Actions before retrying.' }
        $run = $response | ConvertFrom-Json
        if (-not $run.html_url) { throw 'GitHub did not return a run URL. Check Actions before retrying.' }
        $record.run_url = $run.html_url
    } catch {
        $record.error = $_.Exception.Message
        Add-Content -LiteralPath $logPath -Value ($record | ConvertTo-Json -Compress)
        throw
    }
    Add-Content -LiteralPath $logPath -Value ($record | ConvertTo-Json -Compress)
}
