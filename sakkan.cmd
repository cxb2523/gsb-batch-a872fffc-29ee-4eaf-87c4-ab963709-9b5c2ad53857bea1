@echo off
setlocal
chcp 65001 >nul 2>&1

set "DOUBLE_CLICK="
if "%~1"=="" (
  if /i "%CMDCMDLINE:"=#%"=="%COMSPEC% /c ##%~f0# #" set "DOUBLE_CLICK=1"
  if /i "%CMDCMDLINE:"=#%"=="#%COMSPEC%# /c ##%~f0# #" set "DOUBLE_CLICK=1"
)

set "NODE_BIN="
if exist "%~dp0runtime\node.exe" set "NODE_BIN=%~dp0runtime\node.exe"
if defined NODE_BIN goto :check_node

where node >nul 2>&1
if errorlevel 1 (
  echo 找不到 Node.js，Sakkan 需要 Node.js 22.13 以上版本。>&2
  goto :fail
)
set "NODE_BIN=node"

:check_node
"%NODE_BIN%" -e "const [maj, min] = process.versions.node.split('.').map(Number); process.exit(maj > 22 || (maj === 22 && min >= 13) ? 0 : 1)" >nul 2>&1
if not errorlevel 1 goto :node_ok
set "NODE_VER="
for /f "usebackq delims=" %%v in (`call "%%NODE_BIN%%" -p process.versions.node 2^>nul`) do set "NODE_VER=%%v"
goto :node_too_old

:node_ok
set "ENTRY=%~dp0app\server\dist\index.js"
if not exist "%ENTRY%" (
  echo 找不到編譯後的伺服器檔案（app\server\dist\index.js）。>&2
  echo 請先在 app/ 目錄執行 pnpm install ^&^& pnpm build>&2
  goto :fail
)

set "OPEN_FLAG="
if defined DOUBLE_CLICK set "OPEN_FLAG=--open"
"%NODE_BIN%" --disable-warning=ExperimentalWarning "%ENTRY%" %OPEN_FLAG% %*
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" goto :fail_code
exit /b 0

:node_too_old
if defined NODE_VER goto :node_too_old_ver
echo 目前的 Node.js 版本過舊，Sakkan 需要 Node.js 22.13 以上版本。>&2
goto :fail
:node_too_old_ver
echo 目前的 Node.js 版本（%NODE_VER%）過舊，Sakkan 需要 Node.js 22.13 以上版本。>&2
:fail
set "EXIT_CODE=1"
:fail_code
if defined DOUBLE_CLICK pause
exit /b %EXIT_CODE%
