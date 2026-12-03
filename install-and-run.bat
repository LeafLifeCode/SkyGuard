@echo off
setlocal
REM SkyGuard Risk Monitor - One-Click Installer & Launcher (Windows)
REM Thin wrapper that invokes scripts\launcher.ps1 with ExecutionPolicy Bypass
REM for this process only. Official package managers (winget, npm) are only
REM invoked with explicit user confirmation.

cd /d "%~dp0"

where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Windows PowerShell was not found on PATH.
  pause
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\launcher.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo SkyGuard launcher exited with code %EXIT_CODE%.
  pause
)

exit /b %EXIT_CODE%
