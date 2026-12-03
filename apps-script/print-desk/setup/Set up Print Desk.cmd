@echo off
rem Print Desk setup: double-click this file. It runs setup-print-desk.mjs (next to it) with Node.
rem Keep all the files together in one folder: this one, setup-print-desk.mjs, Code.gs, appsscript.json, clasp-lock.
setlocal
title Print Desk setup
rem Never run a program that happens to sit in the current folder; work from %TEMP%, not the download folder.
set "NoDefaultCurrentDirectoryInExePath=1"
set "SETUP_JS=%~dp0setup-print-desk.mjs"
cd /d "%TEMP%"
if exist "%SETUP_JS%" goto findnode
echo Can't find setup-print-desk.mjs next to this file.
echo Keep all the Print Desk setup files together in one folder, then double-click this file again.
echo.
pause
exit /b 1

:findnode
set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if exist "%NODE_EXE%" goto run
set "NODE_EXE="
for /f "delims=" %%N in ('where $PATH:node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if defined NODE_EXE goto run
echo Node.js was not found on this computer, so the setup can't run.
echo Install the LTS version from https://nodejs.org, then double-click this file again.
echo.
pause
exit /b 1

:run
"%NODE_EXE%" "%SETUP_JS%" %*
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%
