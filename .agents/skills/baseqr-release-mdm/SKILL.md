---
name: baseqr-release-mdm
description: Runbook repetible para compilar, descargar, ordenar y desplegar nuevas versiones Enterprise del APK Base QR (com.transer.baseqr) desde GitHub Actions (cuenta analistaena / matiENA) hacia BaseQR-APKs y ManageEngine MDM (cuenta teltransercorp1, equipo testigo 6218 / TEST_BASEQR_6218) usando Chrome DevTools MCP.
---

# Release Enterprise Base QR APK (`com.transer.baseqr`) → GitHub Actions → `BaseQR-APKs` → ManageEngine MDM

Skill operativa para repetir de punta a punta el ciclo de release de una nueva versión de **Base QR** (`apps/base-android`, Kotlin + Jetpack Compose) cuando se realizan cambios nativos o de versionado.

## Cuándo usar esta skill

- Cuando se modifica `apps/base-android/**` (ej. `MainActivity.kt`, `BaseQrFirebaseMessagingService.kt`, `AndroidManifest.xml`, `build.gradle.kts`) o se necesita emitir una nueva versión Enterprise `vX.Y.Z-cN`.
- *(Recordatorio: cambios puros de React/CSS en `apps/base-frontend` se actualizan automáticamente en los teléfonos vía Render `https://ingreso-qr.onrender.com/` sin necesidad de compilar APK nuevo).*

---

## Parámetros y Rutas Canónicas

- **Repositorio**: `c:\Users\Matias Rodriguez\Documents\logistica-monorepo` (`origin`: `https://github.com/matiENA/logistica-monorepo.git`, rama `main`).
- **Versionado**: `apps/base-android/gradle.properties` (`BASE_QR_VERSION_CODE` entero estrictamente creciente, `BASE_QR_VERSION_NAME` semántico `X.Y.Z`).
- **Workflow GitHub Actions**: `.github/workflows/build-base-android-apk.yml` → `https://github.com/matiENA/logistica-monorepo/actions/workflows/build-base-android-apk.yml` (cuenta GitHub `matiENA` / `analistaena@gmail.com`).
- **Carpeta local ordenada de APKs**: `C:\Users\Matias Rodriguez\Documents\BaseQR-APKs\v<VERSION_NAME>-c<VERSION_CODE>\`
  - Contiene siempre ambos archivos del artifact:
    - `BaseQR-com.transer.baseqr-v<VERSION_NAME>-c<VERSION_CODE>-release.apk`
    - `BaseQR-com.transer.baseqr-release.apk`
- **ManageEngine MDM**: `https://mdm.manageengine.com/webclient#/uems/mdm/home` (cuenta `teltransercorp1@gmail.com`).
  - **App ID Base QR**: `247678000000164310` (`labelId=247678000000164305`, Bundle `com.transer.baseqr`).
  - **Grupo testigo aislado**: `TEST_BASEQR_6218` (`groupId=247678000000164263`, IMEI `...6218`). **Nunca distribuir a `TELEFONOS` sin validación previa en `6218`.**

---

## Procedimiento Paso a Paso

### 1. Verificar última versión instalada y bumpear `gradle.properties`
1. Listar `C:\Users\Matias Rodriguez\Documents\BaseQR-APKs` para confirmar el último `vX.Y.Z-cN` existente.
2. Editar `apps/base-android/gradle.properties` incrementando `BASE_QR_VERSION_CODE` en `+1` (estrictamente mayor al último `cN` en `BaseQR-APKs` y en MDM para evitar `INSTALL_FAILED_VERSION_DOWNGRADE`) y actualizar `BASE_QR_VERSION_NAME`.

### 2. Validar Web App y Tests antes del push
```powershell
Set-Location "c:\Users\Matias Rodriguez\Documents\logistica-monorepo\apps\base-frontend"; npm run build
Set-Location "c:\Users\Matias Rodriguez\Documents\logistica-monorepo"; node --test services/master-service/node_backend/tests/base_terminados_resolver.test.js services/master-service/node_backend/planeacion/tests/multitask_coencargado_visibility.test.js services/master-service/node_backend/planeacion/tests/box_capacity_and_seguimiento.test.js services/master-service/node_backend/planeacion/tests/push_notifications.test.js
```

### 3. Commit y Push a `origin main` (dispara Actions automáticamente)
- El workflow `.github/workflows/build-base-android-apk.yml` se dispara automáticamente en `push` a `main` cuando cambia `apps/base-android/**`.
- Ejecutar `git add`, `git commit -m "feat(base-qr): ... vX.Y.Z-cN"` y `git push origin main` (únicamente cuando el usuario lo haya pedido expresamente).

### 4. Monitorear y Descargar Artifact vía Chrome DevTools MCP (`matiENA`)
1. Llamar `list_pages` en `chrome-devtools` y ubicar la pestaña de GitHub (`github.com/matiENA/logistica-monorepo`) o abrir una nueva con `new_page`.
2. Navegar a `https://github.com/matiENA/logistica-monorepo/actions/workflows/build-base-android-apk.yml`.
3. Abrir el último run (`In progress` → duración habitual ~`2m 15s`–`2m 30s`). Usar `schedule` (timers de 30–60 s) en vez de polling en bucle.
4. Al pasar a `Success`, recargar la página del run (`navigate_page` `type: "reload"`), ubicar el enlace `Download BaseQR-Android-APK-v<VERSION_NAME>-c<VERSION_CODE>` en la sección `Artifacts` y hacer `click` para descargarlo a `C:\Users\Matias Rodriguez\Downloads\`.

### 5. Descomprimir y Ordenar en `BaseQR-APKs`
```powershell
$ver = "v<VERSION_NAME>-c<VERSION_CODE>"
$zipPath = "C:\Users\Matias Rodriguez\Downloads\BaseQR-Android-APK-$ver.zip"
$destDir = "C:\Users\Matias Rodriguez\Documents\BaseQR-APKs\$ver"
New-Item -ItemType Directory -Path $destDir -Force | Out-Null
Expand-Archive -Path $zipPath -DestinationPath $destDir -Force
Get-ChildItem -Path $destDir | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
```

### 6. Preparar Actualización en ManageEngine MDM vía Chrome DevTools MCP (`teltransercorp1@gmail.com`)
1. Ubicar la pestaña de `mdm.manageengine.com` con `list_pages` (verificar sesión `teltransercorp1@gmail.com`).
2. Navegar por el SPA haciendo clic en:
   - `Device Mgmt` (barra superior) → `App Repository` (menú izquierdo) → **`Base QR`** (`appId=247678000000164310`).
   - En la ficha de **Base QR**, clic en **`Action`** → **`Update`** (abre la vista `upgradeNew=true` con `"Click to upload from Computer"`).
3. **Subida del APK y Distribución**:
   - Si el servidor MCP `chrome-devtools` rechaza `upload_file` por política de workspace root sobre `BaseQR-APKs`, **detenerse limpiamente en esa pantalla** e indicar al usuario la ruta exacta del APK:
     `C:\Users\Matias Rodriguez\Documents\BaseQR-APKs\v<VERSION_NAME>-c<VERSION_CODE>\BaseQR-com.transer.baseqr-v<VERSION_NAME>-c<VERSION_CODE>-release.apk`
   - Tras subir y guardar la nueva versión en MDM, distribuirla **únicamente al grupo `TEST_BASEQR_6218`** (equipo `6218`) y verificar en la solapa `Devices(1)` que el estado cambie a `Installed` con el nuevo `versionCode`.
