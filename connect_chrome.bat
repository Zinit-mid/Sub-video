@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if exist "..\.venv\Scripts\python.exe" set "PY=..\.venv\Scripts\python.exe"
if exist "..\..\.venv\Scripts\python.exe" set "PY=..\..\.venv\Scripts\python.exe"

echo ============================================================
echo   Lien ket tu dong Chrome/Edge voi SubVideo Voice
echo   (Tu bat may chu an khi xem video, khong can copy Token)
echo ============================================================
echo.
"%PY%" -m server.register_native_host %*
echo.
pause
