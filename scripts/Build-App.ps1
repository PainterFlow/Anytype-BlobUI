param(
    [switch]$s,
    [Alias('c', 'close')]
    [switch]$CloseExisting,
    [Alias('n')]
    [switch]$Onboarding,
    [switch]$b,
    [switch]$anyblob,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$RemainingArguments
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Restore-ProcessEnvironment.ps1')
. (Join-Path $PSScriptRoot 'Build-ConsoleUi.ps1')
if ($null -ne $RemainingArguments) {
    foreach ($argument in $RemainingArguments) {
        if ($argument -ceq '--silent') {
            $b = $true
            continue
        }
        if ($argument -ceq '--anyblob') {
            $anyblob = $true
            continue
        }
        throw "Unknown Build-App argument: $argument"
    }
}

$workspaceRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$projectDirectory = Join-Path $workspaceRoot 'settings-app'
$manifestPath = Join-Path $projectDirectory 'Cargo.toml'
$releaseExecutable = Join-Path $projectDirectory 'target\release\blobui-settings.exe'
$frontendOutputDirectory = Join-Path $projectDirectory 'frontend-dist'
$distributionDirectory = Join-Path $projectDirectory 'dist'
$distributionExecutable = Join-Path $distributionDirectory 'blobui-settings.exe'
$markdownDirectory = Join-Path $projectDirectory 'markdowns'
$buildCommit = & git -C $workspaceRoot rev-parse --short HEAD
if ($LASTEXITCODE -ne 0) { throw 'Could not read the local Git commit.' }
if ($CloseExisting) { Add-BuildSection -Id 'close' -Label 'Close app' -ShortLabel 'Close' -Color '#f38ba8' }
Add-BuildSection -Id 'dependencies' -Label 'Dependencies' -ShortLabel 'Deps' -Color '#f9e2af'
Add-BuildSection -Id 'frontend' -Label 'Frontend' -ShortLabel 'UI' -Color '#cba6f7'
Add-BuildSection -Id 'rust' -Label 'Rust build' -ShortLabel 'Rust' -Color '#fab387'
Add-BuildSection -Id 'package' -Label 'Package' -ShortLabel 'App' -Color '#a6e3a1'
Add-BuildSection -Id 'pages' -Label 'Blob-Pages' -ShortLabel 'Pages' -Color '#94e2d5'
Add-BuildSection -Id 'launcher' -Label 'Launcher' -ShortLabel 'MCP' -Color '#89dceb'
if ($anyblob) { Add-BuildSection -Id 'anyblob' -Label 'Anyblob' -ShortLabel 'Anyblob' -Color '#89b4fa' }
$queueLaunchRequests = (($b -or $Onboarding) -and -not $s)
$startAfterBuild = ($s -and $env:BLOBUI_BUILD_ONLY -ne '1')
if ($queueLaunchRequests) { Add-BuildSection -Id 'queue' -Label 'Launch requests' -ShortLabel 'Queue' -Color '#f5c2e7' }
if ($startAfterBuild) { Add-BuildSection -Id 'start' -Label 'Start app' -ShortLabel 'Start' -Color '#b4befe' }
Add-BuildSection -Id 'finalize' -Label 'Finalize' -ShortLabel 'Done' -Color '#a6adc8'
try { Initialize-BuildUi -Title "Building blobui-app Dev+$buildCommit" }
catch {
    try { Write-Host "Building blobui-app Dev+$buildCommit" -ForegroundColor White }
    catch { }
}

try {
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "The BlobUI Settings Rust project was not found: $manifestPath"
    }

    if ($CloseExisting) {
        Start-BuildSection 'close'
        if ($env:BLOBUI_BUILD_ONLY -eq '1') {
            Add-BuildMessage -Kind note -Message 'Skipped closing Settings because BLOBUI_BUILD_ONLY=1.'
        }
        else {
            $oldInstances = @(Get-Process -Name 'blobui-settings', 'settings-app' -ErrorAction SilentlyContinue)
            $closedInstances = 0
            foreach ($instance in $oldInstances) {
                $instancePath = $null
                try { $instancePath = $instance.Path } catch { }
                if ([string]::IsNullOrWhiteSpace($instancePath)) {
                    Add-BuildMessage -Kind warning -Message "Skipped Settings process $($instance.Id) because its executable path could not be verified."
                    continue
                }
                $resolvedInstancePath = [System.IO.Path]::GetFullPath($instancePath)
                $workspacePrefix = $workspaceRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
                if (-not $resolvedInstancePath.StartsWith($workspacePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                    Add-BuildMessage -Kind warning -Message "Skipped Settings process $($instance.Id) outside this workspace."
                    continue
                }
                Stop-Process -Id $instance.Id -Force -ErrorAction Stop
                $instance.WaitForExit()
                $closedInstances++
            }
            if ($closedInstances -gt 0) {
                Add-BuildMessage -Kind note -Priority 0 -Message "Closed $closedInstances existing workspace BlobUI Settings instance(s)."
            }
            else {
                Add-BuildMessage -Kind note -Message 'No running workspace BlobUI Settings instance was closed.'
            }
        }
        Complete-BuildSection 'close'
    }

    $nodeExecutable = Get-Command node -ErrorAction SilentlyContinue
    $npmExecutable = Get-Command npm -ErrorAction SilentlyContinue
    if ($null -eq $nodeExecutable -or $null -eq $npmExecutable) {
        throw 'Node.js and npm are required to build the Settings frontend.'
    }
    Push-Location $projectDirectory
    try {
        $workspaceNpmCache = Join-Path $workspaceRoot '.test-run\npm-cache'
        Start-BuildSection 'dependencies'
        & npm ci --prefer-offline --no-audit --no-fund --cache $workspaceNpmCache
        if ($LASTEXITCODE -ne 0) {
            throw "The Settings frontend dependency install failed with exit code $LASTEXITCODE."
        }
        Complete-BuildSection 'dependencies'
        Start-BuildSection 'frontend'
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "The Settings frontend build failed with exit code $LASTEXITCODE."
        }
        Complete-BuildSection 'frontend'
    }
    finally {
        Pop-Location
    }
    $buildEnvironment = @{}
    foreach ($name in @('PATH', 'CARGO_HOME', 'RUSTUP_HOME', 'TEMP', 'TMP', 'LIB', 'INCLUDE', 'CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER', 'CARGO_TARGET_DIR')) {
        $buildEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    }
    Push-Location $workspaceRoot
    try {
        . (Join-Path $PSScriptRoot 'Rust-Toolchain.ps1')
        $env:CARGO_TARGET_DIR = Join-Path $projectDirectory 'target'
        Start-BuildSection 'rust'
        & cargo build --locked --release --quiet --manifest-path $manifestPath
        if ($LASTEXITCODE -ne 0) {
            throw "The BlobUI Settings build failed with exit code $LASTEXITCODE."
        }
        Complete-BuildSection 'rust'
    }
    finally {
        Pop-Location
        Restore-ProcessEnvironment -SavedEnvironment $buildEnvironment
    }

    Start-BuildSection 'package'
    if (-not (Test-Path -LiteralPath $releaseExecutable -PathType Leaf)) {
        throw "Cargo reported success but the settings executable was not created: $releaseExecutable"
    }
    $distributionItem = Get-Item -LiteralPath $distributionDirectory -Force -ErrorAction SilentlyContinue
    if ($null -ne $distributionItem -and
        (($distributionItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "The settings app distribution folder is a reparse point: $distributionDirectory"
    }
    [System.IO.Directory]::CreateDirectory($distributionDirectory) | Out-Null

    $sourceDeveloperGuide = Join-Path $markdownDirectory 'dev-guide.md'
    $bundledDeveloperGuide = Join-Path $frontendOutputDirectory 'dev-guide.md'
    if (-not (Test-Path -LiteralPath $sourceDeveloperGuide -PathType Leaf) -or
        -not (Test-Path -LiteralPath $bundledDeveloperGuide -PathType Leaf)) {
        throw 'The Settings frontend did not bundle dev-guide.md.'
    }
    $distributionDocumentationDirectory = Join-Path $distributionDirectory 'docs'
    $existingDocumentation = Get-Item -LiteralPath $distributionDocumentationDirectory -Force -ErrorAction SilentlyContinue
    if ($null -ne $existingDocumentation) {
        $resolvedDistribution = [System.IO.Path]::GetFullPath($distributionDirectory).TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
        $resolvedDocumentation = [System.IO.Path]::GetFullPath($distributionDocumentationDirectory)
        if (-not $resolvedDocumentation.StartsWith($resolvedDistribution, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "Refusing to remove a documentation folder outside the app distribution: $resolvedDocumentation"
        }
        if (($existingDocumentation.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "The obsolete Settings documentation folder is a reparse point: $distributionDocumentationDirectory"
        }
        $nestedReparsePoints = @(Get-ChildItem -LiteralPath $distributionDocumentationDirectory -Force -Recurse | Where-Object {
            ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
        })
        if ($nestedReparsePoints.Count -gt 0) {
            throw "The obsolete Settings documentation folder contains a reparse point: $($nestedReparsePoints[0].FullName)"
        }
        Remove-Item -LiteralPath $distributionDocumentationDirectory -Recurse -Force
    }
    $distributionDeveloperGuide = Join-Path $distributionDirectory 'dev-guide.md'
    $existingDeveloperGuide = Get-Item -LiteralPath $distributionDeveloperGuide -Force -ErrorAction SilentlyContinue
    if ($null -ne $existingDeveloperGuide -and
        (($existingDeveloperGuide.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "The Settings app Dev Guide path is a reparse point: $distributionDeveloperGuide"
    }
    Copy-Item -LiteralPath $bundledDeveloperGuide -Destination $distributionDeveloperGuide -Force

    $headlessGuide = Join-Path $markdownDirectory 'anyblob-guide.md'
    $bundledHeadlessGuide = Join-Path $frontendOutputDirectory 'anyblob-guide.md'
    if (-not (Test-Path -LiteralPath $headlessGuide -PathType Leaf) -or
        -not (Test-Path -LiteralPath $bundledHeadlessGuide -PathType Leaf)) {
        throw 'The Settings frontend did not bundle settings-app/markdowns/anyblob-guide.md.'
    }
    $distributionHeadlessGuide = Join-Path $distributionDirectory 'anyblob-guide.md'
    $existingHeadlessGuide = Get-Item -LiteralPath $distributionHeadlessGuide -Force -ErrorAction SilentlyContinue
    if ($null -ne $existingHeadlessGuide -and
        (($existingHeadlessGuide.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "The Settings app Anyblob guide path is a reparse point: $distributionHeadlessGuide"
    }
    Copy-Item -LiteralPath $bundledHeadlessGuide -Destination $distributionHeadlessGuide -Force

    $blobPagesGuide = Join-Path $markdownDirectory 'blob-pages-guide.md'
    $bundledBlobPagesGuide = Join-Path $frontendOutputDirectory 'blob-pages-guide.md'
    if (-not (Test-Path -LiteralPath $blobPagesGuide -PathType Leaf) -or
        -not (Test-Path -LiteralPath $bundledBlobPagesGuide -PathType Leaf)) {
        throw 'The Settings frontend did not bundle settings-app/markdowns/blob-pages-guide.md.'
    }
    $distributionBlobPagesGuide = Join-Path $distributionDirectory 'blob-pages-guide.md'
    $existingBlobPagesGuide = Get-Item -LiteralPath $distributionBlobPagesGuide -Force -ErrorAction SilentlyContinue
    if ($null -ne $existingBlobPagesGuide -and
        (($existingBlobPagesGuide.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "The Settings app Blob-Pages guide path is a reparse point: $distributionBlobPagesGuide"
    }
    Copy-Item -LiteralPath $bundledBlobPagesGuide -Destination $distributionBlobPagesGuide -Force

    $kanbanGuide = Join-Path $markdownDirectory 'kanban-calc-guide.md'
    $bundledKanbanGuide = Join-Path $frontendOutputDirectory 'kanban-calc-guide.md'
    if (-not (Test-Path -LiteralPath $kanbanGuide -PathType Leaf) -or
        -not (Test-Path -LiteralPath $bundledKanbanGuide -PathType Leaf)) {
        throw 'The Settings frontend did not bundle settings-app/markdowns/kanban-calc-guide.md.'
    }
    $distributionKanbanGuide = Join-Path $distributionDirectory 'kanban-calc-guide.md'
    $existingKanbanGuide = Get-Item -LiteralPath $distributionKanbanGuide -Force -ErrorAction SilentlyContinue
    if ($null -ne $existingKanbanGuide -and
        (($existingKanbanGuide.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "The Settings app Kanban calculation guide path is a reparse point: $distributionKanbanGuide"
    }
    Copy-Item -LiteralPath $bundledKanbanGuide -Destination $distributionKanbanGuide -Force

    $customThemesGuide = Join-Path $markdownDirectory 'custom-themes-guide.md'
    $bundledCustomThemesGuide = Join-Path $frontendOutputDirectory 'custom-themes-guide.md'
    if (-not (Test-Path -LiteralPath $customThemesGuide -PathType Leaf) -or
        -not (Test-Path -LiteralPath $bundledCustomThemesGuide -PathType Leaf)) {
        throw 'The Settings frontend did not bundle settings-app/markdowns/custom-themes-guide.md.'
    }
    $distributionCustomThemesGuide = Join-Path $distributionDirectory 'custom-themes-guide.md'
    $existingCustomThemesGuide = Get-Item -LiteralPath $distributionCustomThemesGuide -Force -ErrorAction SilentlyContinue
    if ($null -ne $existingCustomThemesGuide -and
        (($existingCustomThemesGuide.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "The Settings app custom themes guide path is a reparse point: $distributionCustomThemesGuide"
    }
    Copy-Item -LiteralPath $bundledCustomThemesGuide -Destination $distributionCustomThemesGuide -Force

    foreach ($releaseNotesFile in @('changelogs.md', 'md-images.yaml')) {
        $sourceReleaseNotes = Join-Path $markdownDirectory $releaseNotesFile
        if (-not (Test-Path -LiteralPath $sourceReleaseNotes -PathType Leaf)) {
            throw "The Settings app build is missing its release notes file: $sourceReleaseNotes"
        }
        $frontendReleaseNotes = Join-Path $frontendOutputDirectory $releaseNotesFile
        Copy-Item -LiteralPath $sourceReleaseNotes -Destination $frontendReleaseNotes -Force
        $distributionReleaseNotes = Join-Path $distributionDirectory $releaseNotesFile
        $existingReleaseNotes = Get-Item -LiteralPath $distributionReleaseNotes -Force -ErrorAction SilentlyContinue
        if ($null -ne $existingReleaseNotes -and
            (($existingReleaseNotes.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
            throw "The Settings app release notes path is a reparse point: $distributionReleaseNotes"
        }
        Copy-Item -LiteralPath $sourceReleaseNotes -Destination $distributionReleaseNotes -Force
    }

    foreach ($directory in @($frontendOutputDirectory, $distributionDirectory)) {
        $legacyImageManifest = Join-Path $directory 'Changelogs.yaml'
        $legacyImageManifestItem = Get-Item -LiteralPath $legacyImageManifest -Force -ErrorAction SilentlyContinue
        if ($null -eq $legacyImageManifestItem) { continue }
        if (($legacyImageManifestItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "The obsolete Settings image manifest is a reparse point: $legacyImageManifest"
        }
        if ($legacyImageManifestItem.PSIsContainer) {
            throw "The obsolete Settings image manifest path is a directory: $legacyImageManifest"
        }
        Remove-Item -LiteralPath $legacyImageManifest -Force
    }

    try {
        Copy-Item -LiteralPath $releaseExecutable -Destination $distributionExecutable -Force
    }
    catch [System.IO.IOException] {
        throw "The app compiled, but its distribution executable could not be replaced. Fully quit BlobUI Settings with Ctrl+Q and rerun this script. Built executable: $releaseExecutable. $($_.Exception.Message)"
    }
    Complete-BuildSection 'package'
    Add-BuildMessage -Kind success -Message "BlobUI Settings was built at $distributionExecutable"

    Start-BuildSection 'pages'
    & (Join-Path $PSScriptRoot 'Build-BlobPages.ps1')
    if ($LASTEXITCODE -ne 0) { throw "The Blob-Pages extension build failed with exit code $LASTEXITCODE." }
    $blobPagesBuild = Join-Path $workspaceRoot 'dist\blob-pages'
    $blobPagesPayload = Join-Path $distributionDirectory 'blob-pages'
    if (Test-Path -LiteralPath $blobPagesPayload) { Remove-Item -LiteralPath $blobPagesPayload -Recurse -Force }
    Copy-Item -LiteralPath $blobPagesBuild -Destination $blobPagesPayload -Recurse
    Complete-BuildSection 'pages'

    Start-BuildSection 'launcher'
    $launcherDirectory = Join-Path $distributionDirectory 'bin'
    $launcherExecutable = Join-Path $launcherDirectory 'blob-ui.exe'
    $developerMarker = Join-Path $distributionDirectory '.blobui-dev-build'
    foreach ($path in @($launcherDirectory, $launcherExecutable, $developerMarker)) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        if ($null -ne $item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "The Settings MCP launcher path is a reparse point: $path"
        }
    }
    [IO.Directory]::CreateDirectory($launcherDirectory) | Out-Null
    Copy-Item -LiteralPath $distributionExecutable -Destination (Join-Path $launcherDirectory 'blob-pages-host.exe') -Force
    $launcherCopyError = $null
    try {
        [IO.File]::Copy($distributionExecutable, $launcherExecutable, $true)
    }
    catch [System.IO.IOException] {
        $failure = $_.Exception.GetBaseException()
        if (($failure.HResult -band 0xffff) -notin @(32, 1224)) { throw }
        $launcherCopyError = $_
    }
    if ($null -ne $launcherCopyError) {
        if ($anyblob) {
            throw "The Anyblob development package requires a fresh MCP launcher, but the existing launcher could not be replaced at $launcherExecutable. The newly built executable is available at $distributionExecutable. After the process using the launcher exits, rerun this script with -anyblob. $($launcherCopyError.Exception.Message)"
        }
        Add-BuildMessage -Kind warning -Message "Could not replace the existing MCP launcher at $launcherExecutable. Close the Codex sessions using it and rebuild to update it. $($launcherCopyError.Exception.Message)"
    }
    [IO.File]::WriteAllText($developerMarker, '')
    Complete-BuildSection 'launcher'

    if ($anyblob) {
        Start-BuildSection 'anyblob'
        $distributionHash = (Get-FileHash -LiteralPath $distributionExecutable).Hash
        $launcherHash = (Get-FileHash -LiteralPath $launcherExecutable).Hash
        if ($distributionHash -ne $launcherHash) {
            throw "The Anyblob development package requires a fresh MCP launcher, but $launcherExecutable does not match the newly built executable."
        }
        & (Join-Path $PSScriptRoot 'Build-Codex.ps1')
        if ($LASTEXITCODE -ne 0) { throw "The Anyblob package build failed with exit code $LASTEXITCODE." }
        Complete-BuildSection 'anyblob'
        Add-BuildMessage -Kind success -Message 'Anyblob development package is ready at codex-plugin/dist/anyblob.zip. The flag did not install Anyblob, register a marketplace, or write Codex cache or settings.'
    }

    Add-BuildMessage -Kind next -Message 'Run settings-app/dist/blobui-settings.exe, or package it with scripts/Build-Installer.ps1 -PackageRelease.'

    if ($queueLaunchRequests) { Start-BuildSection 'queue' }
    if ($b -and -not $s) {
        $backgroundRequestPath = Join-Path $distributionDirectory '.blobui-background-next'
        $backgroundRequest = Get-Item -LiteralPath $backgroundRequestPath -Force -ErrorAction SilentlyContinue
        if ($null -ne $backgroundRequest -and
            (($backgroundRequest.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
            throw "The pending background request is a reparse point: $backgroundRequestPath"
        }
        if ($null -ne $backgroundRequest -and $backgroundRequest.PSIsContainer) {
            throw "The pending background request is not a file: $backgroundRequestPath"
        }
        if ($null -eq $backgroundRequest) {
            [System.IO.File]::WriteAllText($backgroundRequestPath, '')
        }
        Add-BuildMessage -Kind next -Message 'The next BlobUI Settings launch will start in the background.'
    }

    if ($Onboarding -and -not $s) {
        $onboardingRequestPath = Join-Path $distributionDirectory '.blobui-onboarding-next'
        $onboardingRequest = Get-Item -LiteralPath $onboardingRequestPath -Force -ErrorAction SilentlyContinue
        if ($null -ne $onboardingRequest -and
            (($onboardingRequest.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
            throw "The pending onboarding request is a reparse point: $onboardingRequestPath"
        }
        if ($null -ne $onboardingRequest -and $onboardingRequest.PSIsContainer) {
            throw "The pending onboarding request is not a file: $onboardingRequestPath"
        }
        if ($null -eq $onboardingRequest) {
            [System.IO.File]::WriteAllText($onboardingRequestPath, '')
        }
        Add-BuildMessage -Kind next -Message 'The next BlobUI Settings launch will open onboarding.'
    }
    if ($queueLaunchRequests) { Complete-BuildSection 'queue' }

    if ($startAfterBuild) { Start-BuildSection 'start' }
    if ($s -and $env:BLOBUI_BUILD_ONLY -ne '1') {
        $launchArguments = @{
            FilePath = $distributionExecutable
            WindowStyle = 'Normal'
        }
        if ($b) { $launchArguments.WindowStyle = 'Hidden' }
        $applicationArguments = @()
        if ($Onboarding) { $applicationArguments += '--onboarding' }
        if ($b) { $applicationArguments += '--background' }
        if ($applicationArguments.Count -gt 0) {
            $launchArguments.ArgumentList = $applicationArguments
        }
        Start-Process @launchArguments | Out-Null
    }
    if ($startAfterBuild) { Complete-BuildSection 'start' }
    Start-BuildSection 'finalize'
    Complete-BuildSection 'finalize'
}
finally {
    try { Write-BuildMessages }
    catch { }
    Complete-BuildUi
}
