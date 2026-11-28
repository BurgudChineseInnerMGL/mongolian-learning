@echo off
rem ---------------------------------------------------------------
rem  Launcher used by the Windows scheduled task "MongolianVocab".
rem  Starts the backend on 0.0.0.0:443 with the cert in .local\tls
rem  (without a cert server.mjs falls back to HTTP on 127.0.0.1:8787).
rem  Output is appended to .local\server.log.
rem  Keep this file pure ASCII + CRLF.
rem ---------------------------------------------------------------
cd /d "%~dp0.."
if not exist ".local" mkdir ".local"
set HOST=0.0.0.0
set PORT=443
cd backend
"C:\Program Files\nodejs\node.exe" src\server.mjs >> "..\.local\server.log" 2>&1
