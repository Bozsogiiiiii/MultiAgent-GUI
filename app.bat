@echo off
setlocal
set "APP_DIR=%~dp0"

if "%~1"=="--smoke-test" goto run_console
echo %* | findstr /I /C:"--smoke-test" >nul
if not errorlevel 1 goto run_console

where pythonw.exe >nul 2>&1
if not errorlevel 1 (
    start "" pythonw.exe "%APP_DIR%desktop_app.py" %*
    exit /b 0
)

where python.exe >nul 2>&1
if not errorlevel 1 (
    start "" python.exe "%APP_DIR%desktop_app.py" %*
    exit /b 0
)

echo [ERROR] Python not found in PATH. Install Python 3.12+ or use ClaudeMissionControl.exe.
pause
exit /b 1

:run_console
where python.exe >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python not found in PATH.
    exit /b 1
)
python.exe "%APP_DIR%desktop_app.py" %*
exit /b %ERRORLEVEL%
