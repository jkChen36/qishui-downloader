@echo off
rem Run the helper server in foreground (used by launcher to open a minimized window)
cd /d "%~dp0..\server"
call "%~dp0find-node.bat"
if not defined NODE_EXE (
  echo Node.js 22+ not found.
  pause
  exit /b 1
)
"%NODE_EXE%" server.js
