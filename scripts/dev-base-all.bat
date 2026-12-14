@echo off
title [LOGISTICA] BASE / PLANEACION Full Stack (:4000 + :5173)
echo ==============================================================
echo INICIANDO BASE / PLANEACION EN CONJUNTO (MONOREPO)
echo    Backend:  http://localhost:4000 (services\master-service\node_backend)
echo    Frontend: http://localhost:5173 (apps\base-frontend)
echo ==============================================================

start "BASE Backend (:4000)" cmd /k "cd /d ""%~dp0\..\services\master-service\node_backend"" && set NODE_ENV=development && set PLANEACION_PORT=4000 && npm run dev:planeacion"
timeout /t 2 /nobreak >nul
start "BASE Frontend (:5173)" cmd /k "cd /d ""%~dp0\..\apps\base-frontend"" && npx vite --port 5173 --strictPort"
