@echo off
setlocal
pushd "%~dp0" || exit /b 1
if /i "%~1"=="--prepare" set "PAPERAGENT_PREPARE=1"

if not exist "%~dp0runtime\python.exe" (
    echo Extract the entire Paperpilot ZIP before running start.cmd.
    goto failed
)

set "PAPERAGENT_PYTHON=%~dp0.venv\Scripts\python.exe"
set "PAPERAGENT_READY=%~dp0.venv\paperagent-1.1.0.ready"
set "PYTHONHOME="
set "PYTHONPATH="
set "PYTHONUTF8=1"

if exist "%~dp0runtime\bundled-dependencies.ready" (
    set "PAPERAGENT_PYTHON=%~dp0runtime\python.exe"
    goto launch
)

if defined PAPERAGENT_PREPARE if exist "%~dp0installer.version" (
    if not exist "%~dp0.venv\" mkdir "%~dp0.venv"
    > "%~dp0.venv\paperagent-installer-env" echo PaperAgent
    if errorlevel 1 goto failed
)

if not exist "%PAPERAGENT_PYTHON%" (
    "%~dp0runtime\python.exe" -I -X utf8 -m venv "%~dp0.venv"
    if errorlevel 1 goto failed
)
if not exist "%PAPERAGENT_READY%" (
    echo Paperpilot is installing its translation dependencies. Keep this window open.
    call :install https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple
    if errorlevel 1 (
        echo Retrying dependency installation using PyPI.
        call :install https://pypi.org/simple
        if errorlevel 1 goto failed
    )
    call :verify
    if errorlevel 1 goto failed
    > "%PAPERAGENT_READY%" echo Ready
) else if defined PAPERAGENT_PREPARE (
    call :verify
    if errorlevel 1 goto failed
)

:launch
if not defined PAPERAGENT_PREPARE (
    "%PAPERAGENT_PYTHON%" -B "%~dp0agent.py"
    if errorlevel 1 goto failed
)
popd
exit /b 0

:install
"%PAPERAGENT_PYTHON%" -I -X utf8 -m pip --isolated install --disable-pip-version-check --no-compile --only-binary=:all: --no-binary=proxy-tools --require-hashes --index-url "%~1" --retries 1 --timeout 15 -r "%~dp0requirements.txt"
if errorlevel 1 exit /b 1
"%PAPERAGENT_PYTHON%" -I -X utf8 -m pip --isolated check
exit /b %errorlevel%

:verify
"%PAPERAGENT_PYTHON%" -I -X utf8 -c "import webview, pymupdf, onnxruntime; from pdf2zh_next.config.model import SettingsModel"
exit /b %errorlevel%

:failed
echo Paperpilot could not start. Check the message above and your internet connection, then retry.
if not defined PAPERAGENT_PREPARE pause
popd
exit /b 1
