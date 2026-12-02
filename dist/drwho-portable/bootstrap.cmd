@echo off
setlocal
set "TARGET=%~1"
if "%TARGET%"=="" set "TARGET=%CD%\DrWHO"
echo [DrWHO] bootstrapping to %TARGET%
node "%~dp0kit\scripts\init-workspace.mjs" --target "%TARGET%" --with-core-tools
if errorlevel 1 exit /b 1
node "%TARGET%\scripts\judge.mjs"
if errorlevel 1 exit /b 1
echo [DrWHO] ready. Open %TARGET% as the DSH workspace.
endlocal
