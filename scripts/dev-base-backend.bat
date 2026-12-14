@echo off
title [LOGISTICA] BASE / PLANEACION Backend (:4000)
cd /d "%~dp0\..\services\master-service\node_backend"

echo ==============================================================
echo INICIANDO BASE / PLANEACION BACKEND LOCAL (Puerto: 4000)
echo    Ruta: services\master-service\node_backend\planeacion\server.js
echo    Frontend compatible: apps\base-frontend (:5173)
echo ==============================================================

set NODE_ENV=development
set PLANEACION_PORT=4000
npm run dev:planeacion
