@echo off
setlocal EnableExtensions EnableDelayedExpansion

pushd "%~dp0" >nul 2>&1
if errorlevel 1 (
    echo [ERR] Failed to switch to script directory: "%~dp0"
    pause
    exit /b 1
)

set "PS_SCRIPT=%~dp0scripts\start-relay-server.ps1"
if not exist "%PS_SCRIPT%" (
    echo [ERR] Missing companion script: "%PS_SCRIPT%"
    echo [ERR] Make sure apps\relay-server\scripts\start-relay-server.ps1 exists.
    popd >nul 2>&1
    pause
    exit /b 1
)

set "PS_EXE="
where pwsh.exe >nul 2>&1
if not errorlevel 1 (
    set "PS_EXE=pwsh.exe"
) else (
    where powershell.exe >nul 2>&1
    if not errorlevel 1 (
        set "PS_EXE=powershell.exe"
    )
)

if not defined PS_EXE (
    echo [ERR] Neither PowerShell 7 ^(pwsh.exe^) nor Windows PowerShell ^(powershell.exe^) was found.
    popd >nul 2>&1
    pause
    exit /b 1
)

"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%" %*
set "EXIT_CODE=%ERRORLEVEL%"

popd >nul 2>&1

set "SHOULD_PAUSE=1"
echo %* | findstr /I /C:"--no-pause" /C:"-NoPause" /C:"--help" /C:"-h" >nul 2>&1
if not errorlevel 1 (
    set "SHOULD_PAUSE=0"
)

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERR] Relay Server launcher exited with error code %EXIT_CODE%.
    if "%SHOULD_PAUSE%"=="1" pause
    exit /b %EXIT_CODE%
)

if "%SHOULD_PAUSE%"=="1" (
    echo.
    echo Press any key to close this window...
    pause >nul
)

exit /b 0
