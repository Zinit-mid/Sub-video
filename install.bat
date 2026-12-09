@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================================
echo   Cai dat moi truong cho SubVideo Local Server (Windows)
echo   (Chi can chay 1 lan duy nhat neu dung Long tieng / Whisper)
echo ============================================================
echo.

if not exist ".venv\Scripts\python.exe" (
    echo [1/3] Dang tao moi truong ao .venv...
    python -m venv .venv
    if errorlevel 1 (
        echo [LOI] Khong tim thay Python. Hay cai Python 3.10 - 3.12 truoc.
        pause
        exit /b 1
    )
)

set "PIP=.venv\Scripts\pip.exe"

echo [2/3] Dang kiem tra GPU NVIDIA...
nvidia-smi >nul 2>&1
if %errorlevel%==0 (
    echo   -> Phat hien GPU NVIDIA! Dang cai PyTorch CUDA + VieNeu-TTS...
    "%PIP%" install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cu128
    "%PIP%" install "transformers==4.57.6" vieneu
) else (
    echo   -> Khong co GPU NVIDIA. Dang cai VieNeu-TTS ban CPU ONNX gon nhe...
    "%PIP%" install vieneu
)

echo.
set /p INST_W="Ban co muon cai them faster-whisper cho video KHONG co phu de? (Y/N): "
if /I "%INST_W%"=="Y" (
    echo [3/3] Dang cai faster-whisper (MIT)...
    "%PIP%" install faster-whisper
) else (
    echo [3/3] Bo qua faster-whisper (co the cai sau bang: .venv\Scripts\pip install faster-whisper).
)

echo.
echo [4/4] Dang tu dong lien ket voi Chrome/Edge (khong can copy Token)...
".venv\Scripts\python.exe" -m server.register_native_host

echo.
echo Hoan tat!
echo - Tu gio tien ich Chrome co the TU DONG bat may chu long tieng an.
echo - Hoac ban co the nhap dup run_server_hidden.vbs (khong hien cua so).
pause
