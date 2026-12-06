@echo off
rem  Installs Smile Clinic on this computer. Double-click this file.
rem
rem  Everything that makes a decision lives in scripts\install-windows.js,
rem  which can be tested. This file has one job: find the app and a Node.js
rem  that works, or offer to install one, and then hand over. Batch is a bad
rem  language to be subtle in and none of it can be tested, so there is as
rem  little of it here as the job allows.

setlocal
title Smile Clinic - install

rem  In the zip the app sits in app\, so the folder a clinic opens has three
rem  things in it instead of eighteen. In a checkout it is right here.
set "APP=%~dp0app"
if exist "%APP%\server\index.js" goto gotapp
set "APP=%~dp0."
if exist "%APP%\server\index.js" goto gotapp
goto notheapp

:gotapp
cd /d "%APP%"

set "NODE="
where node >nul 2>&1
if not errorlevel 1 set "NODE=node"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE goto needsnode

rem  A Node that is too old, or built without SQLite, says which and stops.
"%NODE%" --no-warnings scripts\node-ok.js
if errorlevel 1 goto needsnode
goto install

:needsnode
echo.
echo   Smile Clinic needs Node.js, which this computer does not have yet.
echo   It is free, and it is the only thing the clinic needs installed.
echo.
where winget >nul 2>&1
if errorlevel 1 goto getitbyhand
echo   Press any key and this will install it for you - about a minute.
echo   Or close this window to do it yourself from https://nodejs.org
echo.
pause >nul
echo   Installing Node.js, please wait...
winget install --id OpenJS.NodeJS.LTS --source winget --silent --accept-package-agreements --accept-source-agreements
echo.

rem  winget has just changed the PATH, but not this window's copy of it, so
rem  the freshly installed Node is looked for where it actually lands.
set "NODE="
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if defined NODE goto haveit
where node >nul 2>&1
if not errorlevel 1 set "NODE=node"
:haveit
if not defined NODE goto getitbyhand
"%NODE%" --no-warnings scripts\node-ok.js
if errorlevel 1 goto getitbyhand
goto install

:getitbyhand
echo.
echo   Install it by hand instead - it is three clicks:
echo.
echo     1. Go to https://nodejs.org
echo     2. Press the big green button and open the file it downloads
echo     3. Click Next until it finishes, leaving every setting alone
echo.
echo   Then double-click this file again. Opening that page now...
echo.
start "" https://nodejs.org
pause
exit /b 1

:install
"%NODE%" --no-warnings scripts\install-windows.js %*
if errorlevel 1 pause
exit /b 0

:notheapp
echo.
echo   The app is not next to this file, so there is nothing to install.
echo.
echo   If you got here by double-clicking the zip, Windows only showed you
echo   what is inside it. Go back, right-click the zip, choose
echo   "Extract All...", and run this again from the folder it makes.
echo.
pause
exit /b 1
