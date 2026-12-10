@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul

rem ---------------------------------------------------------------------------
rem Glyphica Trainer launcher.
rem Keep this file ASCII-only with CRLF: cmd.exe mis-parses non-ASCII text
rem combined with bare LF and an in-file "chcp", and would close the window.
rem ---------------------------------------------------------------------------

rem 1) Node.js already on PATH?
set "NODE=node"
where node >nul 2>nul
if not errorlevel 1 goto RUN

rem 2) Common install locations.
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not "%NODE%"=="node" goto RUN
if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE=%ProgramFiles(x86)%\nodejs\node.exe"
if not "%NODE%"=="node" goto RUN
if exist "%LOCALAPPDATA%\Programs\node\node.exe" set "NODE=%LOCALAPPDATA%\Programs\node\node.exe"
if not "%NODE%"=="node" goto RUN
if exist "%APPDATA%\npm\node.exe" set "NODE=%APPDATA%\npm\node.exe"
if not "%NODE%"=="node" goto RUN

rem 3) Portable runtime downloaded by a previous run (must actually run).
if not exist "%~dp0runtime\node\node.exe" goto BOOTSTRAP
"%~dp0runtime\node\node.exe" -v >nul 2>nul
if errorlevel 1 goto BOOTSTRAP
set "NODE=%~dp0runtime\node\node.exe"
goto RUN

rem 4) Nothing usable: download a portable Node.js automatically.
:BOOTSTRAP
echo.
echo [setup] Node.js was not found (or is broken) on this computer.
echo [setup] Downloading a portable Node.js runtime (~30 MB, one time only).
echo [setup] Target: "%~dp0runtime\node"
echo.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\bootstrap-node.ps1"
if errorlevel 1 goto NONODE
if not exist "%~dp0runtime\node\node.exe" goto NONODE
set "NODE=%~dp0runtime\node\node.exe"

:RUN
"%NODE%" trainer.mjs %*
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo [trainer] exited with code %RC%
pause
exit /b %RC%

:NONODE
echo.
echo [error] Node.js is required but the automatic download failed.
echo.
echo   Option 1: install Node.js 18+ from https://nodejs.org/ then run this file again.
echo   Option 2: download the Node.js Windows zip yourself and extract it to:
echo             "%~dp0runtime\node"
echo             (so that "%~dp0runtime\node\node.exe" exists)
echo.
pause
exit /b 1
