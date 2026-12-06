@echo off
rem  Puts a backup back, or takes a phone's backup as the clinic's records.
rem
rem  DRAG THE BACKUP FILE ONTO THIS FILE and let go. Dropping a file on a .cmd
rem  hands it the path, which saves a person typing one.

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

if "%~1"=="" (
  echo.
  echo   Drag the backup file onto this one and let go.
  echo.
  echo   It is the file the phone saved - clinic-backup-....db - or one from
  echo   the backups folder on this computer.
  echo.
  pause
  exit /b 1
)

echo.
echo   Stopping the clinic, if it is running...
node --no-warnings scripts\running.js stop

node --no-warnings scripts\restore.js "%~1"
if errorlevel 1 (
  echo.
  echo   Nothing was changed.
  echo.
  pause
  exit /b 1
)

echo.
echo   Now double-click "Start Smile Clinic".
echo.
pause
exit /b 0
