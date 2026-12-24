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
sc query corp-wiki >nul 2>&1
if not errorlevel 1 if exist "%DIR%\corp-wiki.exe" goto update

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
rem Windows и антивирус отпускают файл не сразу после остановки службы.
set TRY=0
:replace
copy /y "%~dp0corp-wiki.exe" "%DIR%\corp-wiki.exe" >nul 2>&1
if not errorlevel 1 goto replaced
set /a TRY+=1
if %TRY% lss 20 (
  ping -n 2 127.0.0.1 >nul
  goto replace
)
echo Не удалось заменить "%DIR%\corp-wiki.exe": файл занят. Закройте окна, где он запущен, и повторите.
echo Прежняя версия снова запускается, данные на месте.
"%DIR%\corp-wiki.exe" start
goto failed

:replaced
"%DIR%\corp-wiki.exe" start
if errorlevel 1 goto failed
"%DIR%\corp-wiki.exe" wait -data "%DATA%" -http :80 -https :443
if errorlevel 1 goto failed
"%DIR%\corp-wiki.exe" info -data "%DATA%" -http :80 -https :443

:done
echo Готово.
pause
exit /b 0

:failed
echo Установка не завершена, причина указана выше.
pause
exit /b 1
