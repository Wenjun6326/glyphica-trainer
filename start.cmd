@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul

rem Pick a Node.js executable (PATH first, then common install locations).
set "NODE=node"
where node >nul 2>nul
if not errorlevel 1 goto RUN

if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not "%NODE%"=="node" goto RUN
if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE=%ProgramFiles(x86)%\nodejs\node.exe"
if not "%NODE%"=="node" goto RUN
if exist "%LOCALAPPDATA%\Programs\node\node.exe" set "NODE=%LOCALAPPDATA%\Programs\node\node.exe"
if not "%NODE%"=="node" goto RUN
if exist "%APPDATA%\npm\node.exe" set "NODE=%APPDATA%\npm\node.exe"
if not "%NODE%"=="node" goto RUN
goto NONODE

:RUN
"%NODE%" trainer.mjs %*
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo [trainer] exited with code %RC%
pause
exit /b %RC%

:NONODE
echo [error] Node.js not found.
echo Install Node.js 18 or newer, then run this file again:
echo     https://nodejs.org/
pause
exit /b 1
