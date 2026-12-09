$script:BuildMessages = [System.Collections.Generic.List[object]]::new()
$script:BuildMessageSequence = 0
$script:BuildMessagesRendered = $false
$script:BuildSections = @()
$script:BuildUi = $null

function Add-BuildMessage {
    param(
        [Parameter(Mandatory)]
        [ValidateSet('note', 'warning', 'success', 'next')]
        [string]$Kind,
        [Parameter(Mandatory)]
        [string]$Message,
        [int]$Priority = 1
    )
    $script:BuildMessages.Add([pscustomobject]@{
        Kind = $Kind
        Message = $Message
        Priority = $Priority
        Sequence = $script:BuildMessageSequence
    })
    $script:BuildMessageSequence++
}

function Add-BuildSection {
    param(
        [Parameter(Mandatory)][string]$Id,
        [Parameter(Mandatory)][string]$Label,
        [Parameter(Mandatory)][string]$ShortLabel,
        [Parameter(Mandatory)][string]$Color
    )
    $script:BuildSections += [pscustomobject]@{
        Id = $Id
        Label = $Label
        ShortLabel = $ShortLabel
        Color = $Color
        State = 'pending'
    }
}

function Get-BuildRgb {
    param(
        [Parameter(Mandatory)][string]$Hex,
        [Parameter(Mandatory)][double]$Blend
    )
    $value = $Hex.TrimStart('#')
    $red = [Convert]::ToInt32($value.Substring(0, 2), 16)
    $green = [Convert]::ToInt32($value.Substring(2, 2), 16)
    $blue = [Convert]::ToInt32($value.Substring(4, 2), 16)
    $baseRed = 38
    $baseGreen = 42
    $baseBlue = 52
    [pscustomobject]@{
        Red = [int][Math]::Round($baseRed + (($red - $baseRed) * $Blend))
        Green = [int][Math]::Round($baseGreen + (($green - $baseGreen) * $Blend))
        Blue = [int][Math]::Round($baseBlue + (($blue - $baseBlue) * $Blend))
    }
}

function Get-BuildTerminalWidth {
    try { return [Math]::Max(30, [Console]::WindowWidth) }
    catch { return 120 }
}

function Get-BuildProgressLine {
    $escape = [char]27
    $width = Get-BuildTerminalWidth
    $sections = @($script:BuildSections)
    if ($sections.Count -eq 0) { return '' }

    $barWidth = [Math]::Min($width - 2, 72)
    if ($barWidth -lt ($sections.Count * 2)) { $barWidth = $sections.Count * 2 }
    $segmentWidth = [Math]::Floor($barWidth / $sections.Count)
    $extraWidth = $barWidth % $sections.Count
    $line = ''
    for ($index = 0; $index -lt $sections.Count; $index++) {
        $section = $sections[$index]
        $blend = switch ($section.State) {
            'active' { 1.0 }
            'complete' { 0.72 }
            default { 0.28 }
        }
        $rgb = Get-BuildRgb -Hex $section.Color -Blend $blend
        $repeat = $segmentWidth
        if ($index -lt $extraWidth) { $repeat++ }
        $line += "${escape}[38;2;$($rgb.Red);$($rgb.Green);$($rgb.Blue)m"
        if ($section.State -eq 'active') { $line += "${escape}[1m" }
        $line += '|' * $repeat
        $line += "${escape}[0m"
    }
    return $line
}

function Test-BuildTerminalUi {
    if ($env:BLOBUI_BUILD_UI -eq 'plain') { return $false }
    try {
        if ([Console]::IsOutputRedirected) { return $false }
        $supportsVirtualTerminal = $Host.UI.PSObject.Properties['SupportsVirtualTerminal']
        if ($null -ne $supportsVirtualTerminal -and -not $Host.UI.SupportsVirtualTerminal) { return $false }
        if ([Console]::WindowHeight -lt 12 -or [Console]::WindowWidth -lt 50) { return $false }
    }
    catch { return $false }
    return $true
}

function Initialize-BuildUi {
    param([Parameter(Mandatory)][string]$Title)
    if (-not (Test-BuildTerminalUi)) {
        Write-Host $Title -ForegroundColor White
        return
    }

    $height = [Console]::WindowHeight
    $contentRows = [Math]::Min(10, [int][Math]::Floor($height / 3))
    if ($contentRows -lt 4) {
        Write-Host $Title -ForegroundColor White
        return
    }
    $totalLines = 3 + $contentRows

    Write-Host $Title -ForegroundColor White
    [Console]::WriteLine((Get-BuildProgressLine))
    [Console]::WriteLine('')
    for ($index = 0; $index -lt $contentRows; $index++) { [Console]::WriteLine('') }

    $cursorTop = [Console]::CursorTop
    $headerRow = $cursorTop - $totalLines
    if ($headerRow -lt 0) { return }
    $contentRow = $headerRow + 3
    $script:BuildUi = [pscustomobject]@{
        ProgressRow = $headerRow + 1
        Enabled = $true
    }
    $escape = [char]27
    $sequence = $escape + '[' + ($contentRow + 1) + ';' + $height + 'r' + $escape + '[' + ($contentRow + 1) + ';1H'
    [Console]::Write($sequence)
}

function Update-BuildProgress {
    if ($null -eq $script:BuildUi -or -not $script:BuildUi.Enabled) { return }
    try {
        $escape = [char]27
        $sequence = $escape + '7' + $escape + '[' + ($script:BuildUi.ProgressRow + 1) + ';1H' + $escape + '[2K' + (Get-BuildProgressLine) + $escape + '8'
        [Console]::Write($sequence)
    }
    catch { }
}

function Set-BuildSectionState {
    param(
        [Parameter(Mandatory)][string]$Id,
        [Parameter(Mandatory)]
        [ValidateSet('pending', 'active', 'complete')]
        [string]$State
    )
    foreach ($section in $script:BuildSections) {
        if ($section.Id -eq $Id) {
            $section.State = $State
            Update-BuildProgress
            return
        }
    }
    throw "Unknown build progress section: $Id"
}

function Start-BuildSection {
    param([Parameter(Mandatory)][string]$Id)
    Set-BuildSectionState -Id $Id -State 'active'
}

function Complete-BuildSection {
    param([Parameter(Mandatory)][string]$Id)
    Set-BuildSectionState -Id $Id -State 'complete'
}

function Write-BuildMessageLine {
    param([Parameter(Mandatory)]$Message)
    $label = switch ($Message.Kind) {
        'success' { 'ok' }
        'warning' { 'warn' }
        'next' { 'next' }
        default { 'note' }
    }
    $color = switch ($Message.Kind) {
        'success' { 'Green' }
        'warning' { 'Yellow' }
        'next' { 'Cyan' }
        default { 'Gray' }
    }
    Write-Host ("  [{0,-4}] {1}" -f $label, $Message.Message) -ForegroundColor $color
}

function Write-BuildMessages {
    if ($script:BuildMessagesRendered) { return }
    $script:BuildMessagesRendered = $true
    if ($script:BuildMessages.Count -eq 0) { return }

    $summaryMessages = @($script:BuildMessages | Where-Object { $_.Kind -in @('success', 'next') } | Sort-Object Sequence)
    if ($summaryMessages.Count -gt 0) {
        Write-Host ''
        Write-Host 'Build summary' -ForegroundColor White
        foreach ($message in $summaryMessages) { Write-BuildMessageLine $message }
    }

    $attentionMessages = @($script:BuildMessages | Where-Object { $_.Kind -in @('note', 'warning') } | Sort-Object Priority, Sequence)
    if ($attentionMessages.Count -gt 0) {
        Write-Host ''
        Write-Host 'Warnings and notes' -ForegroundColor White
        foreach ($message in $attentionMessages) { Write-BuildMessageLine $message }
    }
}

function Complete-BuildUi {
    if ($null -eq $script:BuildUi -or -not $script:BuildUi.Enabled) { return }
    try {
        $escape = [char]27
        $height = [Console]::WindowHeight
        [Console]::Write($escape + '[r' + $escape + '[' + $height + ';1H')
    }
    catch { }
    $script:BuildUi.Enabled = $false
}
