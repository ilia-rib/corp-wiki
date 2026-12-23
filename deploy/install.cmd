@echo off
chcp 65001 >nul
rem Установка и обновление на Windows: правая кнопка мыши, "Запуск от имени администратора".
net session >nul 2>&1
if errorlevel 1 (
  echo Запустите файл от имени администратора.
  pause
  exit /b 1
)
set "DIR=%ProgramFiles%\CorpWiki"
set "DATA=%ProgramData%\CorpWiki"
if exist "%DIR%\corp-wiki.exe" goto update

mkdir "%DIR%" 2>nul
mkdir "%DATA%" 2>nul
rem Данные доступны только системе и администраторам компьютера.
icacls "%DATA%" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F >nul
copy /y "%~dp0corp-wiki.exe" "%DIR%\corp-wiki.exe" >nul
if errorlevel 1 goto failed
netsh advfirewall firewall add rule name="Corp Wiki" dir=in action=allow protocol=TCP localport=80,443 profile=domain,private >nul
"%DIR%\corp-wiki.exe" install -data "%DATA%" -http :80 -https :443
if errorlevel 1 goto failed
goto done

:update
echo Обновление: делаю резервную копию
"%DIR%\corp-wiki.exe" backup -data "%DATA%"
if errorlevel 1 goto failed
"%DIR%\corp-wiki.exe" stop
copy /y "%~dp0corp-wiki.exe" "%DIR%\corp-wiki.exe" >nul
if errorlevel 1 goto failed
"%DIR%\corp-wiki.exe" start
if errorlevel 1 goto failed
"%DIR%\corp-wiki.exe" wait -data "%DATA%" -http :80 -https :443
if errorlevel 1 goto failed

:done
echo Готово.
pause
exit /b 0

:failed
echo Установка не завершена, причина указана выше.
pause
exit /b 1
