param(
    [switch]$ForceBuild
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RootDir "backend-cpp"
$BuildDir = Join-Path $BackendDir "build"
$FrontendDir = Join-Path $RootDir "frontend"
$RuntimeDir = Join-Path $RootDir "runtime"
$ReleaseDir = Join-Path $RootDir "release"
$StageDir = Join-Path $ReleaseDir "_stage"
$ZipName = "Comivara-v1.0.0-Windows-x64.zip"
$ZipPath = Join-Path $ReleaseDir $ZipName
$SumsPath = Join-Path $ReleaseDir "SHA256SUMS.txt"

$RootExePath = Join-Path $RootDir "Comivara.exe"
$BuiltExePath = Join-Path $BuildDir "Release\Comivara.exe"
$WebReaderDir = Join-Path $RuntimeDir "web_reader"
$WebReaderIndex = Join-Path $WebReaderDir "index.html"
$WebReaderLogo = Join-Path $WebReaderDir "logo.svg"
$PdfiumDll = Join-Path $RuntimeDir "pdfium.dll"
$LicensePath = Join-Path $RootDir "LICENSE"
$NoticesPath = Join-Path $RootDir "THIRD_PARTY_NOTICES.md"

Write-Host "[1/6] Stopping any running Comivara process..."
Stop-Process -Name "Comivara" -Force -ErrorAction SilentlyContinue

Write-Host "[2/6] Checking C++ backend and React frontend freshness..."
if ($ForceBuild -or -not (Test-Path $RootExePath)) {
    $CmakeCmd = Get-Command cmake -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
    if (-not $CmakeCmd) {
        $CmakeCandidates = @(
            "C:\Program Files\CMake\bin\cmake.exe",
            "C:\Program Files (x86)\CMake\bin\cmake.exe",
            "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe",
            "C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe",
            "C:\Program Files\Microsoft Visual Studio\2022\Professional\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe",
            "C:\Program Files\Microsoft Visual Studio\2022\Enterprise\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
        )
        $CmakeCmd = $CmakeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    }
    if (-not $CmakeCmd) {
        throw "cmake.exe not found in PATH or standard Visual Studio/CMake locations."
    }

    Write-Host "  Building Comivara.exe (x64 Release)..."
    & $CmakeCmd -S $BackendDir -B $BuildDir -A x64 | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "CMake configure failed with exit code $LASTEXITCODE"
    }
    & $CmakeCmd --build $BuildDir --config Release --target Comivara --parallel | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "CMake build failed with exit code $LASTEXITCODE"
    }
    if (-not (Test-Path $BuiltExePath)) {
        throw "Built executable not found at $BuiltExePath"
    }
    Copy-Item -Path $BuiltExePath -Destination $RootExePath -Force

    # Copy any non-system runtime DLLs produced beside Comivara.exe
    $ReleaseBinDir = Join-Path $BuildDir "Release"
    Get-ChildItem -Path $ReleaseBinDir -Filter "*.dll" -File -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $RuntimeDir $_.Name) -Force
    }
} else {
    Write-Host "  Using existing root Comivara.exe (pass -ForceBuild to recompile)."
}

if ($ForceBuild -or -not (Test-Path $WebReaderIndex)) {
    Write-Host "  Building frontend SPA into runtime/web_reader/..."
    Push-Location $FrontendDir
    try {
        npm run build | Out-Host
        if ($LASTEXITCODE -ne 0) {
            throw "Frontend build failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "  Using existing runtime/web_reader/index.html (pass -ForceBuild to rebuild)."
}

# Verify all required release files exist before staging
$RequiredFiles = @(
    $RootExePath,
    $PdfiumDll,
    $WebReaderIndex,
    $WebReaderLogo,
    $LicensePath,
    $NoticesPath
)
foreach ($req in $RequiredFiles) {
    if (-not (Test-Path $req)) {
        throw "ABORT: Required release file missing: $req"
    }
}

Write-Host "[3/6] Staging cleanroom release artifacts into release/_stage..."
if (Test-Path $StageDir) {
    Remove-Item -Path $StageDir -Recurse -Force
}
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
$StageRuntime = Join-Path $StageDir "runtime"
$StageWebReader = Join-Path $StageRuntime "web_reader"
New-Item -ItemType Directory -Path $StageWebReader -Force | Out-Null

Copy-Item -Path $RootExePath -Destination (Join-Path $StageDir "Comivara.exe") -Force
Copy-Item -Path $PdfiumDll -Destination (Join-Path $StageRuntime "pdfium.dll") -Force
Copy-Item -Path (Join-Path $WebReaderDir "*") -Destination $StageWebReader -Recurse -Force -Exclude "*.map"
Get-ChildItem -Path $StageWebReader -Filter "*.map" -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force
Copy-Item -Path $LicensePath -Destination (Join-Path $StageDir "LICENSE") -Force
Copy-Item -Path $NoticesPath -Destination (Join-Path $StageDir "THIRD_PARTY_NOTICES.md") -Force

Write-Host "[4/6] Running Strict Cleanroom Guard..."
$ForbiddenDirs = @("data", "logs")
$ForbiddenPatterns = @(
    "*.db",
    "*.db-wal",
    "*.db-shm",
    "*.pack",
    "*.pdb",
    "*.lib",
    "*.exp",
    "server_settings.json",
    "server_state.json",
    "initial_credentials.txt",
    "comivara_error.log",
    "Start_Dual_Mode.bat"
)

$StagedItems = Get-ChildItem -Path $StageDir -Recurse -Force
foreach ($item in $StagedItems) {
    if ($item.PSIsContainer -and ($ForbiddenDirs -contains $item.Name.ToLowerInvariant())) {
        throw "CLEANROOM GUARD ABORT: Forbidden directory found in stage: $($item.FullName)"
    }
    if (-not $item.PSIsContainer) {
        foreach ($pattern in $ForbiddenPatterns) {
            if ($item.Name -like $pattern) {
                throw "CLEANROOM GUARD ABORT: Forbidden file found in stage: $($item.FullName)"
            }
        }
    }
}

Write-Host "[5/6] Creating $ZipName and SHA256SUMS.txt..."
if (-not (Test-Path $ReleaseDir)) {
    New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null
}
if (Test-Path $ZipPath) { Remove-Item -Path $ZipPath -Force }
if (Test-Path $SumsPath) { Remove-Item -Path $SumsPath -Force }

Compress-Archive -Path (Join-Path $StageDir "*") -DestinationPath $ZipPath -CompressionLevel Optimal -Force

$Hash = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
"$Hash  $ZipName" | Out-File -FilePath $SumsPath -Encoding ascii -NoNewline
"`n" | Out-File -FilePath $SumsPath -Encoding ascii -Append -NoNewline

Remove-Item -Path $StageDir -Recurse -Force

Write-Host "[6/6] Auditing ZIP entries..."
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Archive = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
try {
    $EntryNames = @($Archive.Entries | ForEach-Object { $_.FullName -replace '\\', '/' })
    $ExpectedEntries = @(
        "Comivara.exe",
        "runtime/pdfium.dll",
        "runtime/web_reader/index.html",
        "runtime/web_reader/logo.svg",
        "LICENSE",
        "THIRD_PARTY_NOTICES.md"
    )
    foreach ($exp in $ExpectedEntries) {
        if ($EntryNames -notcontains $exp) {
            throw "ZIP AUDIT ABORT: Missing required entry '$exp' in $ZipName"
        }
    }
    $ForbiddenZipRegex = '(^|/)(data/|.*\.db($|-)|.*\.pack$|server_settings|.*\.pdb$)'
    foreach ($entry in $EntryNames) {
        if ($entry -match $ForbiddenZipRegex) {
            throw "ZIP AUDIT ABORT: Forbidden entry '$entry' found inside $ZipName"
        }
    }
    Write-Host "  ZIP audit passed ($($EntryNames.Count) entries verified, 0 forbidden entries)."
} finally {
    $Archive.Dispose()
}

$ZipSizeMb = [Math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
Write-Host "Release package ready:"
Write-Host "  ZIP:  $ZipPath ($ZipSizeMb MB)"
Write-Host "  SHA256SUMS.txt: $Hash  $ZipName"
