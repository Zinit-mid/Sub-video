@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "STOPPED=0"
for %%F in ("server\data\server.pid" "%LOCALAPPDATA%\SubVideo\server.pid") do (
    if exist %%F (
        set /p PID=<%%F
        if defined PID taskkill /PID !PID! /F >nul 2>&1
        del /q %%F >nul 2>&1
        set "STOPPED=1"
    )
)

if "%STOPPED%"=="1" (
    echo Da dung SubVideo Local Server.
) else (
    echo Khong thay SubVideo Local Server dang chay ngam.
)
timeout /t 2 >nul
