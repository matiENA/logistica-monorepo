@echo off
title [LOGISTICA] BASE / PLANEACION Frontend (:5173)
cd /d "%~dp0\..\apps\base-frontend"

echo ==============================================================
echo INICIANDO BASE / PLANEACION FRONTEND LOCAL (Puerto: 5173)
echo    Proxy /api y /socket.io -^> http://localhost:4000
echo ==============================================================

npx vite --port 5173 --strictPort
