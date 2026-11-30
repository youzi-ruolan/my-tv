@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "UNIREMOTE_HOST=0.0.0.0"
if not defined UNIREMOTE_PORT set "UNIREMOTE_PORT=5383"
set "UNIREMOTE_DATA=%LOCALAPPDATA%\UniRemote\pairing"
"%~dp0node.exe" "%~dp0gateway.mjs"
if errorlevel 1 pause
