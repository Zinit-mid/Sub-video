@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if exist "server\data\server.pid" (
    set /p PID=<"server\data\server.pid"
    if defined PID (
        taskkill /PID %PID% /F >nul 2>&1
    )
    del /q "server\data\server.pid" >nul 2>&1
    echo Da dung SubVideo Local Server.
) else (
    echo Khong thay SubVideo Local Server dang chay ngam.
)
timeout /t 2 >nul
