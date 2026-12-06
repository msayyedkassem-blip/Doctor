@echo off
rem  Undoes "Run at startup". The app and the records are left alone.

setlocal
cd /d "%~dp0.."

where node >nul 2>&1
if errorlevel 1 goto nonode
node --no-warnings scripts\node-ok.js
if errorlevel 1 goto nonode
goto ready

:nonode
echo.
echo   This computer does not have a Node.js the clinic can use, so there
echo   is nothing running for this to switch off.
echo.
pause
exit /b 1

:ready
node --no-warnings scripts\windows.js autostart off
pause
exit /b 0
