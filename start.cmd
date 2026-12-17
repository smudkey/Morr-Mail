@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" goto install
if not exist "dist\index.html" goto build
goto run
:install
python -m venv .venv
if errorlevel 1 goto failed
.venv\Scripts\python.exe -m pip install -r requirements.txt
if errorlevel 1 goto failed
if exist "dist\index.html" goto run
:build
call npm.cmd ci
if errorlevel 1 goto failed
call npm.cmd run build
if errorlevel 1 goto failed
:run
.venv\Scripts\python.exe launch.py
if not errorlevel 1 exit /b
:failed
echo NAS Mail could not start. See the error above.
pause
