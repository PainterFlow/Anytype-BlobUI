$ErrorActionPreference = 'Stop'
$workspaceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $workspaceRoot 'scripts/Build-ConsoleUi.ps1')

function Assert([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

Add-BuildSection -Id 'close' -Label 'Close app' -ShortLabel 'Close' -Color '#f38ba8'
Add-BuildSection -Id 'dependencies' -Label 'Dependencies' -ShortLabel 'Deps' -Color '#f9e2af'
Add-BuildSection -Id 'anyblob' -Label 'Anyblob' -ShortLabel 'Anyblob' -Color '#89b4fa'

$escape = [char]27
$initialLine = Get-BuildProgressLine
$pipeCount = $initialLine.Split('|').Count - 1
Assert (-not $initialLine.Contains('Close app')) 'The progress bar must not label sections.'
Assert (-not $initialLine.Contains('Dependencies')) 'The progress bar must remain text-free.'
Assert (-not $initialLine.Contains('Anyblob')) 'The progress bar must not label optional sections.'
Assert ($pipeCount -ge 6) 'The progress bar must use repeated pipe segments.'
Assert ($initialLine.Contains(($escape + '[38;2;'))) 'The progress bar must color its pipe segments.'

Start-BuildSection 'dependencies'
$activeLine = Get-BuildProgressLine
Assert ($activeLine.Contains(($escape + '[1m'))) 'The active progress section must be emphasized.'
Complete-BuildSection 'dependencies'
Assert ((Get-BuildProgressLine).Length -gt 0) 'Completed sections must keep the progress bar renderable.'

$global:BuildConsoleUiTestOutput = @()
function Write-Host {
    param([object]$Object, [object]$ForegroundColor)
    $global:BuildConsoleUiTestOutput += ,([pscustomobject]@{
        Text = [string]$Object
        ForegroundColor = [string]$ForegroundColor
    })
}

Add-BuildMessage -Kind warning -Message 'Launcher warning'
Add-BuildMessage -Kind note -Priority 0 -Message 'Closed 1 existing workspace BlobUI Settings instance(s).'
Add-BuildMessage -Kind success -Message 'Build artifact ready'
Write-BuildMessages

$lines = @($global:BuildConsoleUiTestOutput | ForEach-Object { $_.Text })
$summaryIndex = [Array]::IndexOf($lines, 'Build summary')
$warningsIndex = [Array]::IndexOf($lines, 'Warnings and notes')
$closedIndex = -1
$warningIndex = -1
for ($index = 0; $index -lt $lines.Count; $index++) {
    if ($lines[$index].Contains('Closed 1 existing')) { $closedIndex = $index }
    if ($lines[$index].Contains('Launcher warning')) { $warningIndex = $index }
}
Assert ($summaryIndex -ge 0) 'The build summary must be rendered.'
Assert ($warningsIndex -gt $summaryIndex) 'Warnings and notes must render below the build summary.'
Assert ($closedIndex -gt $warningsIndex -and $closedIndex -lt $warningIndex) 'The closed-instance message must be first in the warnings and notes list.'

[Console]::WriteLine('Build console UI checks passed.')
