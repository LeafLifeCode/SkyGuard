@echo off
setlocal

cd /d "%~dp0\.."
set "PATH=C:\Program Files\nodejs;C:\Program Files (x86)\cloudflared;C:\Program Files\cloudflared;%PATH%"

set "CHOICE=%~1"
if not "%CHOICE%"=="" goto dispatch

echo ============================================
echo   SkyGuard Risk Monitor - Local Launcher
echo ============================================
echo   1. Run Development Mode (hot reload)
echo   2. Build ^& Run Production (localhost:3001)
echo   3. Build ^& Share via Cloudflare Tunnel
echo   4. Run Unit Tests ^& Typechecks
echo ============================================
set /p CHOICE="Select an option (1-4): "
set "CHOICE=%CHOICE: =%"

:dispatch
if "%CHOICE%"=="1" goto dev
if "%CHOICE%"=="2" goto prod
if "%CHOICE%"=="3" goto share
if "%CHOICE%"=="4" goto test

echo Invalid choice: %CHOICE%
exit /b 1

:dev
call npm run dev
goto end

:prod
call npm run build
if errorlevel 1 exit /b %errorlevel%
call npm start
goto end

:share
call npm run build
if errorlevel 1 exit /b %errorlevel%
call npm run share
goto end

:test
call npm test
if errorlevel 1 exit /b %errorlevel%
call npm run lint
goto end

:end
endlocal
