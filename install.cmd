@echo off
setlocal enabledelayedexpansion
rem StreamCatch interactive local installer for Windows (cmd.exe).
rem Detects installed browsers, lets you choose which to wire, builds the extension,
rem registers Native Messaging autostart hosts, and starts the companion.

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "PORT=8770"
if not "%STREAMCATCH_PORT%"=="" set "PORT=%STREAMCATCH_PORT%"

echo === StreamCatch Local Setup (Windows) ===

where python >nul 2>&1
if errorlevel 1 (
  echo [!] Python 3.9+ is required. Install with: winget install -e --id Python.Python.3.12
  exit /b 1
)
for /f "delims=" %%V in ('python --version 2^>^&1') do echo [OK] %%V

where ffmpeg >nul 2>&1
if errorlevel 1 (
  echo [!] FFmpeg not found on PATH (required for MKV/MP4/AVI muxing ^& thumbnails).
  echo     Install: winget install -e --id Gyan.FFmpeg
) else (
  echo [OK] FFmpeg detected on PATH
)

where yt-dlp >nul 2>&1
if errorlevel 1 (
  echo [i] yt-dlp not found (optional - enables YouTube ^& adaptive site extractors).
  echo     Install: winget install -e --id yt-dlp.yt-dlp
) else (
  echo [OK] yt-dlp detected on PATH
)

where node >nul 2>&1
if not errorlevel 1 (
  echo [*] Building extension bundles (dist\chromium ^& dist\firefox)...
  pushd "%ROOT%"
  node tools\build.mjs
  popd
) else (
  echo [i] Node.js not found - skipping build (install Node 22+ or download a release ZIP/XPI).
)

echo.
echo Detecting installed browsers...
python -c "import json,subprocess,sys; items=json.loads(subprocess.check_output([sys.executable,sys.argv[1],'detect-browsers'],text=True)); print('\n'.join(f'  [{i}] {b[\"name\"]:<16} ({b[\"family\"]})' + ('  [detected]' if b['detected'] else '') for i,b in enumerate(items,1)))" "%ROOT%\companion\streamcatch.py"

for /f "delims=" %%D in ('python -c "import json,subprocess,sys; items=json.loads(subprocess.check_output([sys.executable,sys.argv[1],'detect-browsers'],text=True)); det=[b['id'] for b in items if b['detected']]; print(','.join(det) if det else 'vivaldi,chrome,edge,firefox')" "%ROOT%\companion\streamcatch.py"') do set "DEFAULT_CSV=%%D"

echo.
set "CHOICE="
set /p "CHOICE=Which browsers to support? [Enter = detected (%DEFAULT_CSV%), all, or numbers e.g. 1,6]: "
if "%CHOICE%"=="" (
  set "SELECTED=%DEFAULT_CSV%"
) else (
  for /f "delims=" %%S in ('python -c "import json,subprocess,sys; items=json.loads(subprocess.check_output([sys.executable,sys.argv[1],'detect-browsers'],text=True)); raw=sys.argv[2].strip().lower(); out=[b['id'] for b in items] if raw=='all' else [items[int(p)-1]['id'] if p.isdigit() and 1<=int(p)<=len(items) else p for p in [x.strip() for x in raw.split(',') if x.strip()]]; print(','.join(dict.fromkeys(out)))" "%ROOT%\companion\streamcatch.py" "%CHOICE%"') do set "SELECTED=%%S"
)

if "%SELECTED%"=="" (
  echo [!] No browsers selected. Aborting.
  exit /b 1
)

echo.
echo [*] Registering Native Messaging autostart host for: %SELECTED%
python "%ROOT%\companion\streamcatch.py" install-host --browsers "%SELECTED%"

echo [*] Starting/restarting StreamCatch companion on 127.0.0.1:%PORT%...
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*streamcatch.py*serve*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
start "" /b python "%ROOT%\companion\streamcatch.py" serve --port %PORT%
timeout /t 1 /nobreak >nul
python "%ROOT%\companion\streamcatch.py" status --port %PORT%

echo.
echo === Next step: Load the extension in your browser(s) ===
echo   Chromium / Vivaldi / Edge / Brave:
echo     1. Open chrome://extensions (or vivaldi://extensions)
echo     2. Enable Developer mode -^> click 'Load unpacked'
echo     3. Select: %ROOT%\dist\chromium
echo   Firefox:
echo     1. Open about:debugging#/runtime/this-firefox
echo     2. Click 'Load Temporary Add-on...' -^> select: %ROOT%\dist\firefox\manifest.json
echo.
endlocal
