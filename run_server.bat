@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "PY="
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if not defined PY if exist "..\.venv\Scripts\python.exe" set "PY=..\.venv\Scripts\python.exe"
if not defined PY if exist "..\..\.venv\Scripts\python.exe" set "PY=..\..\.venv\Scripts\python.exe"
if not defined PY set "PY=python"

echo Dang khoi dong SubVideo Local Server bang: %PY%
"%PY%" -m server.main
if errorlevel 1 (
    echo.
    echo [LOI] Khong chay duoc may chu. Hay kiem tra da cai moi truong Python (.venv) chua.
)
echo.
pause
