@echo off
rem  Sets a new password for a member of staff.
rem
rem  For when somebody is locked out: there is no "forgot your password" email
rem  in this app, because there is no email. Anyone who can run this already
rem  has the records on this computer, so it guards nothing to refuse them.
rem
rem  It changes one password. It does not touch any record.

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

node --no-warnings scripts\reset-password.js %*
echo.
pause
exit /b 0
