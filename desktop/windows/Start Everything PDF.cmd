@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_COMPILE_CACHE="
set "NODE_REPL_EXTERNAL_MODULE="
set "EPDF_ARCH=%PROCESSOR_ARCHITEW6432%"
if not defined EPDF_ARCH set "EPDF_ARCH=%PROCESSOR_ARCHITECTURE%"
if /I "%EPDF_ARCH%"=="AMD64" goto use_x64
if /I "%EPDF_ARCH%"=="ARM64" goto use_arm64
>&2 echo Everything PDF requires 64-bit Windows: x64 or ARM64.
pause
exit /b 1
:use_x64
set "EPDF_NODE=%~dp0runtime\win-x64\node.exe"
goto run
:use_arm64
set "EPDF_NODE=%~dp0runtime\win-arm64\node.exe"
:run
if not exist "%EPDF_NODE%" (
 >&2 echo The bundled runtime is missing. Extract the entire Everything PDF ZIP first.
 pause
 exit /b 1
)
"%EPDF_NODE%" "%~dp0launch.mjs"
set "EPDF_RESULT=%ERRORLEVEL%"
if not "%EPDF_RESULT%"=="0" pause
exit /b %EPDF_RESULT%
