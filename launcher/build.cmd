@echo off
setlocal
cd /d "%~dp0"
dotnet build QishuiLauncher.csproj -c Release
if errorlevel 1 exit /b 1
copy /Y "bin\Release\net472\*.exe" "..\" >nul
echo Copied launcher exe to repo root.
