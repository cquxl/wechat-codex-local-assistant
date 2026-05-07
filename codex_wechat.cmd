@echo off
setlocal

set "ROOT=%~dp0"
set "CMD=%~1"

if "%CMD%"=="" goto help
if /I "%CMD%"=="status" goto status
if /I "%CMD%"=="start" goto start
if /I "%CMD%"=="stop" goto stop
if /I "%CMD%"=="restart" goto restart
if /I "%CMD%"=="install" goto install
if /I "%CMD%"=="uninstall" goto uninstall
if /I "%CMD%"=="logs" goto logs
if /I "%CMD%"=="health" goto health
goto help

:status
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\status.ps1"
exit /b %ERRORLEVEL%

:start
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\start-background.ps1"
exit /b %ERRORLEVEL%

:stop
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\stop-background.ps1"
exit /b %ERRORLEVEL%

:restart
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\restart-background.ps1"
exit /b %ERRORLEVEL%

:install
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\install-startup-task.ps1"
exit /b %ERRORLEVEL%

:uninstall
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\uninstall-startup-task.ps1"
exit /b %ERRORLEVEL%

:logs
start "" "%ROOT%logs\startup"
exit /b 0

:health
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$root='%ROOT%'; $envPath=Join-Path $root '.env'; $vars=@{}; if(Test-Path $envPath){ Get-Content $envPath -Encoding UTF8 | ForEach-Object { if($_ -match '^\s*([^#][^=]+)=(.*)$'){ $vars[$matches[1].Trim()]=$matches[2].Trim().Trim('\"').Trim(\"'\") } } }; $base=$vars['PUBLIC_BASE_URL']; if(-not $base){ $base='http://localhost:' + ($(if($vars['PORT']){$vars['PORT']}else{'3000'})) }; $url=($base.TrimEnd('/') + '/health'); if($vars['WEB_APP_TOKEN']){ $url += '?key=' + $vars['WEB_APP_TOKEN'] }; Start-Process $url"
exit /b 0

:help
echo WeChat Claude Code Assistant
echo.
echo Usage: codex_wechat ^<command^>
echo.
echo Commands:
echo   status     Show service status
echo   start      Start cloudflared and Node service
echo   stop       Stop cloudflared and Node service
echo   restart    Restart both services
echo   install    Install Windows startup task
echo   uninstall  Remove Windows startup task
echo   logs       Open startup logs folder
echo   health     Open health check page
exit /b 1
