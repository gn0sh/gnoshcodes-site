@echo off
rem Print Desk setup: double-click this file. It runs setup-print-desk.mjs (next to it) with Node.
rem Keep all four files (this one, setup-print-desk.mjs, Code.gs, appsscript.json) in one folder.
setlocal
title Print Desk setup
set "NODE_EXE=node"
where node >nul 2>nul
if not errorlevel 1 goto run
set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if exist "%NODE_EXE%" goto run
echo Node.js was not found on this computer, so the setup can't run.
echo Install the LTS version from https://nodejs.org, then double-click this file again.
echo.
pause
exit /b 1

:run
"%NODE_EXE%" "%~dp0setup-print-desk.mjs" %*
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%
