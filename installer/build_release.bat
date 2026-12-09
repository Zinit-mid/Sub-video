@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."

echo ============================================================
echo   Dong goi phat hanh SubVideo (Chrome Web Store + Windows)
echo ============================================================
echo.

echo [1/2] Dang tao tep .zip cho Chrome Web Store...
python scripts\package_extension.py
if errorlevel 1 (
    echo [LOI] Khong dong goi duoc extension.
    pause
    exit /b 1
)

echo.
echo [2/2] Dang kiem tra Inno Setup 6 de tao SubVideo-Voice-Setup.exe...
set "ISCC="
if exist "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
if exist "%ProgramFiles%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles%\Inno Setup 6\ISCC.exe"
if exist "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" set "ISCC=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe"

if defined ISCC (
    "%ISCC%" "installer\SubVideoVoice.iss"
    echo [OK] Da tao bo cai dat Windows trong thu muc dist\
) else (
    echo [Luu y] Chua cai Inno Setup 6 -> bo qua tao .exe.
    echo         Ban co the tai mien phi tai https://jrsoftware.org/isinfo.php
    echo         roi chay lai build_release.bat de xuat SubVideo-Voice-Setup.exe.
)

echo.
echo Hoan tat! Kiem tra thu muc dist\
pause
