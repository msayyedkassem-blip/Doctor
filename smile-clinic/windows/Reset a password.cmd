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
if errorlevel 1 (
  echo.
  echo   Node.js is not installed on this computer.
  echo.
  echo   Get it from https://nodejs.org - press the big green LTS button,
  echo   click through the installer leaving everything as it is, then
  echo   double-click this file again.
  echo.
  pause
  exit /b 1
)

node --no-warnings scripts\reset-password.js %*
echo.
pause
exit /b 0
