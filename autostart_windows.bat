@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LNK=%STARTUP%\SubVideoServer.lnk"
set "TARGET=%~dp0run_server_hidden.vbs"

if exist "%LNK%" (
    del /q "%LNK%" >nul 2>&1
    echo [DA TAT] SubVideo Local Server se KHONG tu chay khi mo Windows nua.
    echo (Muon bat lai, chi can nhap dup file nay them 1 lan.)
    timeout /t 3 >nul
    exit /b 0
)

powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $sc = $ws.CreateShortcut('%LNK%'); $sc.TargetPath = '%TARGET%'; $sc.WorkingDirectory = '%~dp0'; $sc.Save()"
if exist "%LNK%" (
    echo [DA BAT] SubVideo Local Server se TU DONG chay ngam (an cua so) moi khi mo Windows.
    echo          Khi khong dung 10 phut, may chu se tu xa VRAM ve 0 MB.
    echo.
    echo Dang khoi dong ngam ngay bay gio...
    wscript.exe "%TARGET%"
) else (
    echo [LOI] Khong tao duoc shortcut trong Startup.
)
timeout /t 4 >nul
