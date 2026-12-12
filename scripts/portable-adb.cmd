@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
echo This mode shares TV buttons and six read-only diagnostics with enrolled clients on your LAN.
choice /C YN /N /M "Use only on your own trusted network. Enable ADB for this session? [Y/N] "
if not "%errorlevel%"=="1" exit /b
set "UNIREMOTE_ADB=1"
call "%~dp0启动手机遥控.cmd"
