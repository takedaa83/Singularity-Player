@echo off
title Singularity Music Player
color 0A
cls

echo ======================================================================
echo                      SINGULARITY MUSIC PLAYER
echo ======================================================================
echo.
echo   [1] Launch Native Desktop App (Discord RPC, Tray, Media Keys)
echo   [2] Launch Web Player in Browser (http://localhost:8000)
echo   [3] Build Standalone Windows Installer (.exe)
echo.
set /p choice="Select an option [1-3] (Press Enter for 1): "

if "%choice%"=="" set choice=1

cd /d "%~dp0"

set "NEED_BUILD=0"
if not exist "client\dist\index.html" set "NEED_BUILD=1"
if not exist "server\dist\index.js" set "NEED_BUILD=1"

if "%NEED_BUILD%"=="1" (
    echo.
    echo  Building production assets...
    call npm run build
    if errorlevel 1 (
        echo.
        echo  ERROR: Production build failed. Fix the errors above and retry.
        pause
        exit /b 1
    )
    echo.
)

if "%choice%"=="1" (
    echo.
    echo  Starting Singularity Desktop App...
    set "NODE_ENV=production"
    call npm run desktop:start -- --embedded-server
    exit /b %errorlevel%
)

if "%choice%"=="2" (
    echo.
    echo  Starting Singularity Web Player at http://localhost:8000 ...
    echo  ----------------------------------------------------------------------
    echo  Web Server will open in your browser once ready. Press Ctrl+C to stop.
    echo  ----------------------------------------------------------------------
    echo.
    start "" /b powershell -NoProfile -Command "for ($i=0; $i -lt 40; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://localhost:8000/api/health' -TimeoutSec 1; if ($r.StatusCode -eq 200) { Start-Process 'http://localhost:8000'; break } } catch {}; Start-Sleep -Milliseconds 300 }"
    npm start
    exit /b %errorlevel%
)

if "%choice%"=="3" (
    echo.
    echo  Building Standalone Windows Installer (.exe)...
    call npm run dist:win
    if errorlevel 1 (
        echo.
        echo  ERROR: Installer build failed.
        pause
        exit /b 1
    )
    echo.
    echo  Installer created in dist-electron/ folder!
    pause
    exit /b
)

echo.
echo  Invalid choice "%choice%". Please enter 1, 2, or 3.
pause
exit /b 1

