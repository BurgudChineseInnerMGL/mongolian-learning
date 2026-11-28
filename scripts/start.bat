@echo off
rem ============================================================
rem  Mongolian Vocabulary App - one-click start (Windows)
rem ------------------------------------------------------------
rem  IMPORTANT: keep this file PURE ASCII with CRLF line endings.
rem  Chinese text (UTF-8) breaks cmd.exe parsing, and a UTF-8 BOM
rem  breaks the first line ("'1' is not recognized..."). English only.
rem ============================================================
setlocal enabledelayedexpansion
rem  This script lives in scripts\ - work from the repo root.
cd /d "%~dp0.."

echo ============================================================
echo   Mongolian Vocabulary App - one-click start
echo ============================================================

where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js not found.
  echo     Please install Node.js 22.5 or newer: https://nodejs.org
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do set "NODEV=%%v"
echo   Node version : %NODEV%

rem ---- build frontend if needed -------------------------------
if not exist "frontend\dist\index.html" (
  echo   Frontend not built yet, building now...
  pushd frontend
  if not exist "node_modules" (
    echo   [X] frontend\node_modules is missing. Run these first:
    echo       cd frontend
    echo       pnpm install
    popd
    pause
    exit /b 1
  )
  where pnpm >nul 2>nul
  if errorlevel 1 (
    call npm run build
  ) else (
    call pnpm build
  )
  if errorlevel 1 (
    echo   [X] Build failed. See the errors above.
    popd
    pause
    exit /b 1
  )
  popd
  echo   Build finished.
) else (
  echo   Frontend already built - skipping build.
  echo   Delete frontend\dist to force a rebuild.
)

rem ---- network -----------------------------------------------
rem  TLS certs live in .local\tls (gitignored) - private keys must
rem  never be committed. Drop a real CA cert there for production,
rem  or point TLS_CERT / TLS_KEY at a path outside the repo.
rem  Port 443 = no port in the URL. Needs an elevated cmd (admin).
rem  Port 80 is only used to redirect http:// -^> https://.
if "%PORT%"=="" set "PORT=443"
if "%HOST%"=="" set "HOST=0.0.0.0"
set "SCHEME=http"
set "CERTDIR=%CD%\.local\tls"

if "%TLS_CERT%"=="" (
  if not exist "%CERTDIR%" mkdir "%CERTDIR%"
  if not exist "%CERTDIR%\cert.pem" (
    where openssl >nul 2>nul
    if not errorlevel 1 (
      echo   Generating self-signed certificate into .local\tls ...
      openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes ^
        -keyout "%CERTDIR%\key.pem" -out "%CERTDIR%\cert.pem" ^
        -subj "/CN=localhost" ^
        -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >nul 2>nul
      if errorlevel 1 (
        echo   [!] openssl failed to generate the certificate. Falling back to HTTP.
      ) else (
        echo   Certificate generated. Browser will warn it is self-signed -
        echo   choose "Advanced - Proceed anyway" on first visit.
      )
    ) else (
      echo   [!] openssl not found in PATH. Falling back to HTTP.
    )
  )
)
if "%TLS_CERT%"=="" set "TLS_CERT=%CERTDIR%\cert.pem"
if "%TLS_KEY%"=="" set "TLS_KEY=%CERTDIR%\key.pem"
if exist "%TLS_CERT%" if exist "%TLS_KEY%" set "SCHEME=https"

rem ---- already running? -------------------------------------
rem  The #1 reason people think "the server won't start": an instance is
rem  ALREADY listening on this port (another window, or a background one),
rem  so node dies with EADDRINUSE and the console shows a raw stack trace.
rem  Check first and say it in plain words instead.
set "BUSY="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:"LISTENING" ^| findstr /c:":%PORT% "') do set "BUSY=%%p"
if defined BUSY (
  rem  NOTE: no "!" in the text below - with enabledelayedexpansion cmd would
  rem  swallow it (and part of the line) while expanding variables.
  echo   [X] Port %PORT% is ALREADY in use by PID !BUSY!
  echo       The server is most likely already running:
  echo           %SCHEME%://localhost:%PORT%
  echo       To restart it, stop that process first, then run this script again:
  echo           taskkill /PID !BUSY! /F
  echo.
  pause
  exit /b 0
)

rem Open the firewall so other machines can reach this port (and 80 for the
rem http -^> https redirect). Needs an elevated cmd; if it fails we just print
rem the command to run.
for %%P in (%PORT% 80) do (
  netsh advfirewall firewall show rule name="MongolianVocab-%%P" >nul 2>nul
  if errorlevel 1 (
    netsh advfirewall firewall add rule name="MongolianVocab-%%P" dir=in action=allow protocol=TCP localport=%%P >nul 2>nul
    if errorlevel 1 (
      echo   [!] Could not add the firewall rule for TCP %%P.
      echo       Run this once in an ADMIN cmd window:
      echo       netsh advfirewall firewall add rule name="MongolianVocab-%%P" dir=in action=allow protocol=TCP localport=%%P
    ) else (
      echo   Firewall rule added for TCP %%P.
    )
  ) else (
    echo   Firewall rule for TCP %%P already exists.
  )
)

echo   ------------------------------------------------------------
echo   Open on THIS machine : %SCHEME%://localhost:%PORT%
echo   Public host          : set PUBLIC_HOST to print it here
echo   Open from other PCs  : %SCHEME%://THIS-MACHINE-IP:%PORT%
echo   This machine IPv4 addresses:
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do (
  set "IP=%%a"
  set "IP=!IP: =!"
  echo       %SCHEME%://!IP!:%PORT%
)
echo   ------------------------------------------------------------
echo   Still not reachable from another PC? Check in this order:
echo     1) Windows firewall rule for TCP %PORT% (see above)
echo     2) Cloud console security group / inbound rule for TCP %PORT%
echo        (Aliyun / Tencent Cloud / AWS ... this is the usual cause)
echo     3) On the server itself: open %SCHEME%://localhost:%PORT%
echo        works there but not outside = it is a firewall / security group issue
echo   Stop : Ctrl+C
echo ============================================================

cd backend
node src\server.mjs
pause
