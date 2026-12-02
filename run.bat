@echo off
setlocal
cd /d "%~dp0"

if /i "%~1"=="--offline" goto prepare
if not exist ".git" goto prepare
where git.exe >nul 2>&1
if errorlevel 1 goto prepare

for /f "delims=" %%B in ('git branch --show-current 2^>nul') do if "%%B"=="main" (
    git diff --quiet --
    if errorlevel 1 goto local_changes
    git diff --cached --quiet --
    if errorlevel 1 goto local_changes

    echo Checking GitHub for updates...
    set "GIT_TERMINAL_PROMPT=0"
    git -c credential.interactive=never -c http.lowSpeedTime=8 -c http.lowSpeedLimit=100 pull --ff-only origin main
    if errorlevel 1 echo Update unavailable. Starting the local copy.

    rem Re-enter after pulling in case the update changed this file.
    call "%~f0" --offline
    exit /b
)
goto prepare

:local_changes
echo Local changes detected. Starting the local copy.

:prepare
if exist ".venv\Scripts\python.exe" goto check_deps

echo Creating virtual environment .venv...

call :try_venv py -3.13
if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps

call :try_venv py -3.12
if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps

if exist "%LOCALAPPDATA%\Programs\Python\Launcher\py.exe" (
    call :try_venv "%LOCALAPPDATA%\Programs\Python\Launcher\py.exe" -3.13
    if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps
    call :try_venv "%LOCALAPPDATA%\Programs\Python\Launcher\py.exe" -3.12
    if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps
)

if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" (
    call :try_venv "%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
    if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps
)

if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" (
    call :try_venv "%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
    if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps
)

if exist "%ProgramFiles%\Python313\python.exe" (
    call :try_venv "%ProgramFiles%\Python313\python.exe"
    if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps
)

if exist "%ProgramFiles%\Python312\python.exe" (
    call :try_venv "%ProgramFiles%\Python312\python.exe"
    if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps
)

call :try_venv python
if not errorlevel 1 if exist ".venv\Scripts\python.exe" goto check_deps

echo Failed to create .venv. Make sure Python 3.12 or 3.13 is installed.
pause
exit /b 1

:check_deps
".venv\Scripts\python.exe" -c "from streamlit.components.v2 import component" >nul 2>&1
if errorlevel 1 (
    echo Installing dependencies from requirements.txt...
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 (
        echo Failed to install dependencies.
        pause
        exit /b 1
    )
)

echo Starting Scooter Dispatch...
".venv\Scripts\python.exe" -m streamlit run app.py
if errorlevel 1 pause
exit /b 0

:try_venv
%* -m venv .venv >nul 2>&1
exit /b %errorlevel%
