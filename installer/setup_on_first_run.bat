@echo off
setlocal
cd /d "%~dp0.."
echo [1/4] Dang chuan bi SubVideo Voice. Vui long giu ket noi Internet.
echo SubVideo Voice setup >setup.log
set "PY=.venv\Scripts\python.exe"
if exist "%PY%" (
    "%PY%" -c "import sys; assert (3,10) <= sys.version_info[:2] <= (3,12)" >>setup.log 2>&1
    if not errorlevel 1 goto packages
)
python -c "import sys; assert (3,10) <= sys.version_info[:2] <= (3,12) and sys.maxsize>2**32" >>setup.log 2>&1
if errorlevel 1 goto launcher
python -m venv .venv >>setup.log 2>&1
if not errorlevel 1 goto packages
:launcher
py -3.12 -m venv .venv >>setup.log 2>&1
if not errorlevel 1 goto packages
powershell.exe -NoProfile -NonInteractive -Command "& { $ErrorActionPreference='Stop'; & '.\installer\get_python.ps1' }" >>setup.log 2>&1
if not errorlevel 1 goto found
winget install --id Python.Python.3.12 --exact --scope user --silent --disable-interactivity --accept-source-agreements --accept-package-agreements >>setup.log 2>&1
if errorlevel 1 goto failed
:found
"%LOCALAPPDATA%\Programs\Python\Python312\python.exe" -m venv .venv >>setup.log 2>&1
if errorlevel 1 goto failed
:packages
echo [2/4] Dang tai goi giong doc va nhan dang. Buoc nay co the mat vai phut.
"%PY%" -m pip install --disable-pip-version-check --retries 3 fastapi uvicorn pydantic numpy vieneu faster-whisper >>setup.log 2>&1
if errorlevel 1 goto failed
echo [3/4] Dang ket noi Chrome va Edge...
"%PY%" -m server.register_native_host >>setup.log 2>&1
if errorlevel 1 goto failed
echo [4/4] Dang khoi dong va kiem tra giong doc...
"%PY%" -m installer.finish_voice >>setup.log 2>&1
if errorlevel 1 goto failed
echo Da san sang.
exit /b 0
:failed
echo Cai dat chua thanh cong. Xem setup.log
exit /b 1
