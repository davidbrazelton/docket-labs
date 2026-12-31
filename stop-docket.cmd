@echo off
rem Quits this folder's Docket, whatever state it is in (stop-docket.mjs says how): double-click it, or run it from a
rem terminal. stop-docket --restart starts Docket again afterwards, with the environment as it is now, so programs
rem installed while Docket ran are found.
setlocal
cd /d "%~dp0"
set "NODE=node"
where node >nul 2>nul || (
  if exist "%~dp0..\runtime\node\node.exe" (set "NODE=%~dp0..\runtime\node\node.exe") else if exist "%ProgramFiles%\nodejs\node.exe" (set "NODE=%ProgramFiles%\nodejs\node.exe") else (echo Node.js was not found, so Docket could not be stopped from here. & goto end)
)
"%NODE%" "%~dp0stop-docket.mjs" %*
:end
rem Double-clicked: keep the window open to read what it did.
echo %cmdcmdline% | find /i "%~nx0" >nul && pause
