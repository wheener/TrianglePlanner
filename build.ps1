# Builds the standalone TrianglePlanner.exe from clean temp build directories
# (keeps node_modules, venv and PyInstaller work files off cloud-synced drives).
# Usage (from the project root):  powershell -ExecutionPolicy Bypass -File .\build.ps1
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

function Invoke-Checked {
    param([scriptblock]$Cmd, [string]$Step)
    & $Cmd
    if ($LASTEXITCODE -ne 0) {
        throw "$Step failed with exit code $LASTEXITCODE"
    }
}

Write-Host "== 1/4 Frontend build (in TEMP) =="
$feBuild = "$env:TEMP\TrianglePlanner-frontend-build"
if (-not (Test-Path $feBuild)) { New-Item -ItemType Directory -Path $feBuild | Out-Null }
# Sync frontend sources into TEMP, preserving node_modules across builds for speed
$robocopyArgs = @(
    "$root\frontend", $feBuild,
    "/MIR",
    "/XD", "node_modules", "dist", "test-results",
    "/NFL", "/NDL", "/NJH", "/NJS", "/NP"
)
& robocopy @robocopyArgs | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }

Push-Location $feBuild
if (-not (Test-Path "$feBuild\node_modules")) {
    Invoke-Checked { npm ci } "npm ci"
}
Invoke-Checked { npm run build } "npm run build"
Pop-Location

Write-Host "== 2/4 Copy frontend to backend/static =="
$static = "$root\backend\static"
if (Test-Path $static) { Remove-Item -Recurse -Force $static }
New-Item -ItemType Directory -Path $static | Out-Null
Copy-Item -Recurse -Force "$feBuild\dist\*" $static

Write-Host "== 3/4 Python environment =="
Push-Location "$root\backend"
$work = "$env:TEMP\TrianglePlanner-pyinstaller-work"
$pyExe = "python"

# Prefer already-installed Python deps if present (avoids fresh venv downloads & Application Control blocks on new .pyd files)
& python -c "import fastapi, uvicorn, sqlalchemy, requests, PyInstaller" 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "System Python missing build deps, creating clean venv in TEMP..."
    $venv = "$env:TEMP\TrianglePlanner-venv-build"
    if (Test-Path $venv) { Remove-Item -Recurse -Force $venv }
    Invoke-Checked { python -m venv $venv } "python -m venv"
    Invoke-Checked { & "$venv\Scripts\python.exe" -m pip install --upgrade pip } "pip upgrade"
    Invoke-Checked { & "$venv\Scripts\python.exe" -m pip install -r requirements.txt pyinstaller } "pip install"
    $pyExe = "$venv\Scripts\python.exe"
}

Write-Host "== 4/4 PyInstaller =="
Invoke-Checked { & $pyExe -m PyInstaller --clean --noconfirm --workpath $work --distpath "$root\backend\dist" launcher.spec } "PyInstaller"
Pop-Location

Write-Host "Done: $root\backend\dist\TrianglePlanner.exe"
