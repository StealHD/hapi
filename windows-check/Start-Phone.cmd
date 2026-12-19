@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
if errorlevel 1 exit /b 1
"%~dp0Start.exe" --phone
set "result=%errorlevel%"
echo.
if not "%result%"=="0" echo 本次未全部完成，请保留本次 Result 文本。不要重复发送消息。
popd
pause
exit /b %result%
