@echo off
title Hotel PMS - Cloudflare Pages Local (Wrangler + D1)
set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
cd /d "%~dp0"
echo Inicializando base de datos D1 local...
call npx wrangler d1 execute sistema-hotel-pms-db --local --file=./schema.sql
echo Compilando frontend...
call npm run build
echo Iniciando Cloudflare Pages Functions en http://127.0.0.1:8788 ...
start "" http://127.0.0.1:8788
call npx wrangler pages dev frontend/dist
pause
