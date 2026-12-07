@echo off
setlocal
rem Install a Trae Use Token VSIX into TRAE CN.
rem Usage: install-vsix.bat [path\to\trae-use-token-*.vsix]
rem Optional env: TRAE_CN_CLI = full path to trae-cn.cmd

set "VSIX=%~1"

if not defined VSIX (
  for %%F in ("%CD%\trae-use-token-*.vsix") do set "VSIX=%%~fF"
)
if not defined VSIX (
  for %%F in ("%~dp0..\..\trae-use-token-*.vsix") do set "VSIX=%%~fF"
)
if not defined VSIX (
  for %%F in ("%USERPROFILE%\Downloads\trae-use-token-*.vsix") do set "VSIX=%%~fF"
)

if not defined VSIX (
  echo [ERROR] No trae-use-token VSIX found.
  echo         Pass the path explicitly: install-vsix.bat path\to\file.vsix
  exit /b 1
)
if not exist "%VSIX%" (
  echo [ERROR] VSIX not found: %VSIX%
  exit /b 1
)

set "TRAE_CLI=%TRAE_CN_CLI%"
if not defined TRAE_CLI (
  for /f "delims=" %%I in ('where trae-cn.cmd 2^>nul') do if not defined TRAE_CLI set "TRAE_CLI=%%I"
)
if not defined TRAE_CLI if exist "%LOCALAPPDATA%\Programs\Trae CN\bin\trae-cn.cmd" set "TRAE_CLI=%LOCALAPPDATA%\Programs\Trae CN\bin\trae-cn.cmd"
if not defined TRAE_CLI if exist "%ProgramFiles%\Trae CN\bin\trae-cn.cmd" set "TRAE_CLI=%ProgramFiles%\Trae CN\bin\trae-cn.cmd"
if not defined TRAE_CLI if exist "%ProgramFiles(x86)%\Trae CN\bin\trae-cn.cmd" set "TRAE_CLI=%ProgramFiles(x86)%\Trae CN\bin\trae-cn.cmd"

if not defined TRAE_CLI (
  echo [ERROR] trae-cn.cmd not found.
  echo         Add the TRAE bin directory to PATH or set TRAE_CN_CLI.
  exit /b 1
)

echo [INFO] TRAE CLI: %TRAE_CLI%
echo [INFO] VSIX:     %VSIX%
call "%TRAE_CLI%" --install-extension "%VSIX%" --force
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" (
  echo [ERROR] Install failed with exit code %CODE%.
  exit /b %CODE%
)
echo [OK] Installed. Open the Trae Use Token dashboard in TRAE.
endlocal
