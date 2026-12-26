@echo off
setlocal
set "APP_DIR=%~dp0"

if "%~1"=="--smoke-test" goto run_console
echo %* | findstr /I /C:"--smoke-test" >nul
if not errorlevel 1 goto run_console

where python.exe >nul 2>&1
if errorlevel 1 goto no_python
python.exe -c "" >nul 2>&1
if errorlevel 1 goto no_python
python.exe -c "import webview" >nul 2>&1
if errorlevel 1 (
    echo [ERROR] The pywebview package is missing.
    echo Install it with:  python -m pip install pywebview
    echo Or start the browser version with start.bat
    pause
    exit /b 1
)

set "PYW="
for /f "delims=" %%P in ('python.exe -c "import os,sys;print(os.path.join(os.path.dirname(sys.executable),'pythonw.exe'))"') do set "PYW=%%P"
if exist "%PYW%" (
    start "" "%PYW%" "%APP_DIR%desktop_app.py" %*
) else (
    start "" python.exe "%APP_DIR%desktop_app.py" %*
)
exit /b 0

:no_python
echo [ERROR] Python not found. Install it with:  winget install -e --id Python.Python.3.12
echo Or download it from https://www.python.org/downloads/ or use Agentorium.exe.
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
