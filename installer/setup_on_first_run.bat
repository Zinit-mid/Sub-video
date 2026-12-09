@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."

echo ============================================================
echo   SubVideo Voice — Cai dat tu dong 1 lan duy nhat
echo   (Giong doc tieng Viet VieNeu-TTS + Ket noi tu dong Chrome)
echo ============================================================
echo.

if not exist ".venv\Scripts\python.exe" (
    echo [1/4] Dang kiem tra Python...
    where python >nul 2>&1
    if errorlevel 1 (
        echo   Chua co Python. Dang thu cai Python 3.12 tu dong qua winget...
        where winget >nul 2>&1
        if errorlevel 1 (
            echo [LOI] May chua co Python 3.12. Hay cai Python 3.12 tu https://www.python.org/downloads/
            echo       (nho tick "Add python.exe to PATH") roi chay lai tep nay.
            pause
            exit /b 1
        )
        winget install -e --id Python.Python.3.12 --silent --accept-package-agreements --accept-source-agreements
        echo   Hay dong cua so nay va mo lai setup_on_first_run.bat de tiep tuc sau khi cai Python.
        pause
        exit /b 0
    )

    echo [1/4] Dang tao moi truong rieng .venv...
    python -m venv .venv
    if errorlevel 1 (
        echo [LOI] Khong tao duoc moi truong ao .venv.
        pause
        exit /b 1
    )
) else (
    echo [1/4] Da co san moi truong .venv.
)

set "PY=.venv\Scripts\python.exe"
set "PIP=.venv\Scripts\pip.exe"

echo [2/4] Dang cai may chu cuc bo, giong doc VieNeu-TTS va Whisper nghe tieng (ban gon nhe)...
"%PIP%" install --upgrade --quiet fastapi uvicorn pydantic numpy vieneu faster-whisper
if errorlevel 1 (
    echo [LOI] Cai dat goi Python that bai. Hay kiem tra ket noi mang va thu lai.
    pause
    exit /b 1
)

echo [3/4] Dang tu dong lien ket voi Chrome / Edge (khong can copy Token)...
"%PY%" -m server.register_native_host

echo [4/4] Dang khoi dong may chu giong doc an...
start "" wscript.exe "%cd%\run_server_hidden.vbs"

echo.
echo ============================================================
echo   HOAN TAT!
echo   - Ban co the mo YouTube, bam nut [DOC] hoac [Nghe thu]
echo     trong tien ich SubVideo ngay bay gio.
echo   - Khong can mo lai cua so nay trong cac lan sau.
echo ============================================================
timeout /t 5 >nul
