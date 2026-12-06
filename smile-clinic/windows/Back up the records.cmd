@echo off
rem  Saves a copy of the whole clinic into the backups folder.
rem
rem  Safe to run while the clinic is being used - it never catches the records
rem  half-written. Copy the file it makes onto a USB stick or send it to
rem  yourself; a backup on the same computer does not survive that computer.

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

node --no-warnings scripts\backup.js
echo.
pause
exit /b 0
