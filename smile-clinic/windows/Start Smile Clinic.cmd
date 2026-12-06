@echo off
rem  Opens the clinic. Double-click this.
rem
rem  If it is already running this just opens it in the browser; otherwise it
rem  starts it first and waits until it is really answering.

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

node --no-warnings scripts\windows.js start
if errorlevel 1 pause
exit /b 0
