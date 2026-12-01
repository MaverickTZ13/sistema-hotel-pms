@echo off
title Hotel PMS - Servidor Local
set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
cd /d "%~dp0"
echo Iniciando Sistema Web de Reserva de Hotel en http://localhost:4000 ...
start "" http://localhost:4000
node backend\src\server.js
pause
