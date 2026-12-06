@echo off
rem  Makes the clinic start by itself every time this computer is switched on.
rem
rem  It puts one small file in the Startup folder, which is the plain Windows
rem  way of doing this: nothing is installed, nothing runs as a service, and
rem  "Stop running at startup" undoes it completely.

setlocal
cd /d "%~dp0.."

where node >nul 2>&1
if errorlevel 1 goto nonode

rem  A Node that is too old, or built without SQLite, says which and stops.
node --no-warnings scripts\node-ok.js
if errorlevel 1 goto nonode
goto ready

:nonode
echo.
echo   This computer does not have a Node.js the clinic can use.
echo.
echo   Double-click "Install on Windows" in the folder above this one and
echo   it will sort this out for you. Or get Node.js yourself from
echo   https://nodejs.org - press the big green button, click through the
echo   installer leaving everything as it is, then try this again.
echo.
pause
exit /b 1

:ready

node --no-warnings scripts\windows.js autostart on
pause
exit /b 0
