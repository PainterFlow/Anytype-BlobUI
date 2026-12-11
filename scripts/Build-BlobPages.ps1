param(
    [ValidateSet('all', 'chromium', 'firefox')]
    [string]$Target = 'all'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Restore-ProcessEnvironment.ps1')
$workspaceRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$outputRoot = Join-Path $workspaceRoot 'dist\blob-pages'
$nodeExecutable = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $nodeExecutable) { throw 'Node.js is required to build Blob-Pages.' }

function Assert-WorkspacePath {
    param([Parameter(Mandatory)][string]$Path)
    $fullPath = [System.IO.Path]::GetFullPath($Path)
    $prefix = $workspaceRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    if (-not $fullPath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Refusing to write outside the workspace: $fullPath" }
    return $fullPath
}

$null = Assert-WorkspacePath $outputRoot
$outputItem = Get-Item -LiteralPath $outputRoot -Force -ErrorAction SilentlyContinue
if ($null -ne $outputItem -and (($outputItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
    throw "The Blob-Pages output folder is a reparse point: $outputRoot"
}
if (Test-Path -LiteralPath $outputRoot) { Remove-Item -LiteralPath $outputRoot -Recurse -Force }
& node (Join-Path $workspaceRoot 'browser-extension\build.mjs') $outputRoot
if ($LASTEXITCODE -ne 0) { throw "The Blob-Pages extension build failed with exit code $LASTEXITCODE." }

foreach ($packageTarget in @('chromium', 'firefox')) {
    $staleArchivePath = Join-Path $workspaceRoot "dist\blob-pages-$packageTarget.zip"
    $null = Assert-WorkspacePath $staleArchivePath
    if (Test-Path -LiteralPath $staleArchivePath) { Remove-Item -LiteralPath $staleArchivePath -Force }
}

$targets = if ($Target -eq 'all') { @('chromium', 'firefox') } else { @($Target) }
foreach ($target in $targets) {
    $targetDirectory = Join-Path $outputRoot "extension\$target"
    $manifestPath = Join-Path $targetDirectory 'manifest.json'
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    $manifestIcons = @($manifest.icons.PSObject.Properties | ForEach-Object { [string]$_.Value })
    if ($manifestIcons.Count -eq 0) { throw "The $target Blob-Pages manifest does not declare any icons." }
    $requiredFiles = @('manifest.json', 'background.js', 'content.js', 'content.css') + $manifestIcons
    $requiredFiles = @($requiredFiles | Select-Object -Unique)
    foreach ($required in $requiredFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path $targetDirectory $required) -PathType Leaf)) {
            throw "The $target Blob-Pages build is missing $required."
        }
    }
    $archivePath = Join-Path $workspaceRoot "dist\blob-pages-$target.zip"
    $null = Assert-WorkspacePath $archivePath
    if (Test-Path -LiteralPath $archivePath) { Remove-Item -LiteralPath $archivePath -Force }
    Compress-Archive -Path (Join-Path $targetDirectory '*') -DestinationPath $archivePath -CompressionLevel Optimal
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        foreach ($required in $requiredFiles) {
            $entryName = $required.Replace('\', '/')
            if (@($archive.Entries | Where-Object { $_.FullName -ceq $entryName }).Count -ne 1) {
                throw "The $target Blob-Pages ZIP is missing $entryName."
            }
        }
    }
    finally { $archive.Dispose() }
    Write-Host "Blob-Pages $target package created: $archivePath"
}
