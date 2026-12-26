@echo off
rem Resolve Node.js 22+ into NODE_EXE for caller scripts (no setlocal here).
set "NODE_EXE="
if exist "%LOCALAPPDATA%\qishui-downloader\node\node.exe" set "NODE_EXE=%LOCALAPPDATA%\qishui-downloader\node\node.exe"
if defined NODE_EXE exit /b 0
for /f "usebackq delims=" %%i in (`powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ensure-node.ps1" 2^>nul`) do if not defined NODE_EXE set "NODE_EXE=%%i"
exit /b 0
