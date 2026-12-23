@echo off
setlocal
set "WITNESS_EXE=%LOCALAPPDATA%\Programs\Witness\Witness.exe"
if exist "%WITNESS_EXE%" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%WITNESS_EXE%" "%~dp0witness-remote.cjs" %*
  exit /b %ERRORLEVEL%
)
where node >nul 2>nul
if errorlevel 1 (
  echo Neither Witness.exe nor Node.js was found.
  exit /b 1
)
node "%~dp0witness-remote.cjs" %*
exit /b %ERRORLEVEL%
