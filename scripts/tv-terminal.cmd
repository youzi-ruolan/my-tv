@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
"%~dp0node.exe" "%~dp0tv-terminal.mjs"
if errorlevel 1 pause
