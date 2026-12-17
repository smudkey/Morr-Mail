@echo off
cd /d "%~dp0"
if not exist "release\Morr Mail\Morr Mail.exe" (
  echo Please build the local Windows app with npm run windows.
  pause
  exit /b 1
)
start "" "release\Morr Mail\Morr Mail.exe"
