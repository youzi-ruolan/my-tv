@echo off
setlocal
cd /d "%~dp0"
if not exist "dist\build\h5\index.html" (
  echo Run pnpm install and pnpm build:h5 first.
  pause
  exit /b 1
)
set "uniremoteNode=%LOCALAPPDATA%\Author Software\nvm\installs\v24.21.0"
if exist "%uniremoteNode%\node.exe" set "PATH=%uniremoteNode%;%PATH%"
set "UNIREMOTE_HOST=127.0.0.1"
node --import tsx gateway/server.ts --open
if errorlevel 1 pause
