@echo off
chcp 65001 >nul
cd /d "%~dp0"

call "%~dp0scripts\find-node.bat"
if not defined NODE_EXE (
  echo [ERROR] Node.js 22+ not found and auto download failed.
  echo Please install Node.js 22 LTS: https://nodejs.org/zh-cn/download
  pause
  exit /b 1
)

"%NODE_EXE%" "%~dp0scripts\launcher.js" extension
if errorlevel 1 pause
