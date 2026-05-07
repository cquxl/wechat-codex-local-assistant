@echo off
setlocal

set "ROOT=%~dp0"
call "%ROOT%codex_wechat.cmd" restart
exit /b %ERRORLEVEL%
