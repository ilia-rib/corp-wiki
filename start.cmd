@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Не найден Node.js. Установите Node.js 24 LTS или новее: https://nodejs.org/
  pause
  exit /b 1
)
node server\index.mjs
endlocal
