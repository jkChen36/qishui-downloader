@echo off
chcp 65001 >nul
cd /d "%~dp0server"

call "%~dp0scripts\find-node.bat"
if not defined NODE_EXE (
  echo [ERROR] Node.js 22+ not found and auto download failed.
  echo Please install Node.js 22 LTS: https://nodejs.org/zh-cn/download
  pause
  exit /b 1
)

echo Starting helper service in foreground (keep this window open; close to stop)...
echo Web UI: http://127.0.0.1:18900/
echo.
"%NODE_EXE%" server.js
echo.
echo Service exited.
pause
