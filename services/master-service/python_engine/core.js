/**
 * ============================================================================
 * PINTAR DISPONIBILIDAD — MOTOR CENTRAL (core.js)
 * ============================================================================
 *
 * Este módulo contiene la lógica completa del pintado de disponibilidad
 * en Google Sheets. Puede ser ejecutado por línea de comandos o importado
 * por la interfaz web local (server.js).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * 📖 GUÍA PARA MODIFICACIONES Y CAMBIOS MAYORES EN LA PLANILLA
 * ────────────────────────────────────────────────────────────────────────────
 *
 * 1. SI CAMBIAN LAS COLUMNAS "Dispo.":
 *    - Modificar la propiedad `colsDispo` en `config.json` o desde la Interfaz Web.
 *    - Cada número corresponde a la posición exacta de la columna (1-based: A=1, B=2, etc.).
 *
 * 2. SI CAMBIA LA POSICIÓN DE TRACTOR O SEMI EN "Mov.Unidades":
 *    - Ir a la función `leerUnidades()` (aprox. línea 230).
 *    - Actualmente lee `row[4]` (Col E = Tractor) y `row[5]` (Col F = Semi).
 *    - Si se mueven, cambiar los índices `row[index]` correspondientes.
 *
 * 3. SI SE AGREGAN NUEVAS CABECERAS DE SERVICIO O DIVISIONES:
 *    - Modificar el arreglo `CONFIG.serviciosHeaders` (aprox. línea 80).
 *    - Agregar palabras clave en mayúsculas (ej: 'GASODUCTO', 'INTERPROVINCIAL').
 *    - El script protegerá automáticamente el color de fondo de esas filas.
 *
 * 4. SI CAMBIA LA ESTRUCTURA DE "base datos Uni QM":
 *    - Ir a `construirMapaVenc()` (aprox. línea 160).
 *    - Actualmente toma `row[0]` como Patente y `row[1]` a `row[5]` como Fechas.
 *    - Si hay más columnas de vencimientos, ampliar el arreglo `[row[1], row[2], ...]`.
 *
 * 5. SI CAMBIAN LOS DÍAS DE ALERTA O COLORES:
 *    - En `calcularAlertas()` (aprox. línea 300):
 *      - `minDiff < 0`   → Rojo (#FF4D4D) [Vencido]
 *      - `minDiff <= 10` → Azul (#4285F4) [Próximo a vencer en 10 días o menos]
 *      - Todo lo demás   → Normal (#F5F7FA) [Habilitado]
 * ============================================================================
 */

'use strict';

const { google } = require('googleapis');
const path       = require('path');
const fs         = require('fs');

const CONFIG_PATH = path.join(__dirname, 'config.json');
const KEY_FILE    = path.join(__dirname, 'ute-logistica-key.json');

// ─── CARGA DE CONFIGURACIÓN DINÁMICA ──────────────────────────────────────────

const porDefecto = {
  spreadsheetId: '14QpWY9KvOVj2Yinn5F1hOiSkTxASYwLc-Cd7F2rFO_k',
  planillasGuardadas: [],
  colsDispo: [
     29,  42,  55,  68,  81,  94, 107, 120, 133, 146, 159,  // Días 1-11
    172, 185, 198, 211, 224, 237, 250, 263, 276, 289, 302,  // Días 12-22
    315, 328, 341, 354, 367, 380, 393, 406, 415, 419, 428   // Días 23-31
  ]
};

function cargarConfig() {
  const envSpreadsheetId = process.env.MES_MOVIMIENTOS_ID || process.env.ID_SHEET_MOVIMIENTOS;
  const defaults = { ...porDefecto };
  if (envSpreadsheetId) defaults.spreadsheetId = envSpreadsheetId;

  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      const cfg = { ...defaults, ...parsed };
      if (envSpreadsheetId) cfg.spreadsheetId = envSpreadsheetId;
      return cfg;
    } catch (e) {
      console.warn('⚠️ Error al leer config.json, usando valores por defecto.');
    }
  }
  return defaults;
}

function guardarConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

function resolverPlanillasActivas(cfg = null) {
  const envMulti = process.env.DISPO_SPREADSHEET_IDS;
  if (envMulti && envMulti.trim()) {
    const ids = envMulti
      .split(',')
      .map(s => {
        const m = s.trim().match(/\/d\/([a-zA-Z0-9-_]+)/);
        return m ? m[1] : s.trim();
      })
      .filter(Boolean);
    if (ids.length > 0) return [...new Set(ids)];
  }

  const config = cfg || cargarConfig();
  if (Array.isArray(config.spreadsheetIdsActivos) && config.spreadsheetIdsActivos.length > 0) {
    const ids = config.spreadsheetIdsActivos
      .map(s => String(s || '').trim())
      .filter(Boolean);
    if (ids.length > 0) return [...new Set(ids)];
  }

  return config.spreadsheetId ? [config.spreadsheetId] : [];
}

const DEFAULTS = {
  uniQMSheet: 'base datos Uni QM',
  serviciosHeaders: [
    'LIVIANO', 'METANOL', 'CAMPO', 'ABASTECEDOR', 'GLP', 'GENERAL', 'SOCIO'
  ],
  colores: {
    rojo:   { red: 1,     green: 0.302, blue: 0.302 }, // #FF4D4D — Vencido
    azul:   { red: 0.259, green: 0.522, blue: 0.957 }, // #4285F4 — Vence ≤ 10 días
    normal: { red: 0.961, green: 0.969, blue: 0.980 }  // #F5F7FA — Base / Habilitado
  },
  filaInicioDatos: 3
};

// ─── HELPERS ─────────────────────────────────────────────────────────────────

const norm = s => String(s || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function colToA1(colNum) {
  let n = colNum;
  let col = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

function sameColor(cur, target) {
  const c = cur || {};
  const r = c.red ?? 1, g = c.green ?? 1, b = c.blue ?? 1;
  // Tolera redondeo de float en la API de Google Sheets; trata blanco/vacío como Base (#F5F7FA) solo si coincide exactamente
  return Math.abs(r - target.red) < 0.015 &&
         Math.abs(g - target.green) < 0.015 &&
         Math.abs(b - target.blue) < 0.015;
}

function parseFecha(v) {
  if (v === null || v === undefined || v === '' || v === '#N/A') return null;
  if (typeof v === 'number') {
    const utc = new Date((v - 25569) * 86400000);
    if (!isNaN(utc)) return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
  }
  const s = String(v).trim().toLowerCase();
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
    const [dd, mm, yyyy] = s.split('/');
    const d = new Date(+yyyy, +mm - 1, +dd);
    if (!isNaN(d)) { d.setHours(0,0,0,0); return d; }
  }
  const meses = { enero:0,febrero:1,marzo:2,abril:3,mayo:4,junio:5,julio:6,
                  agosto:7,septiembre:8,setiembre:8,octubre:9,noviembre:10,diciembre:11 };
  const m = s.match(/^(\d{1,2})\s+([a-záéíóúü]+)\s+(\d{4})/);
  if (m && m[2] in meses) {
    const d = new Date(+m[3], meses[m[2]], +m[1]);
    if (!isNaN(d)) { d.setHours(0,0,0,0); return d; }
  }
  return null;
}

function fechaBaseDesdeTitulo(titulo) {
  const s = String(titulo).toLowerCase();
  const meses = { enero:0,febrero:1,marzo:2,abril:3,mayo:4,junio:5,julio:6,
                  agosto:7,septiembre:8,setiembre:8,octubre:9,noviembre:10,diciembre:11 };
  let mes = new Date().getMonth();
  for (const k in meses) { if (s.includes(k)) { mes = meses[k]; break; } }
  const aMatch = s.match(/\b(20\d{2})\b/);
  const anio = aMatch ? +aMatch[1] : new Date().getFullYear();
  const d = new Date(anio, mes, 1);
  d.setHours(0,0,0,0);
  return d;
}

// ─── AUTENTICACIÓN ────────────────────────────────────────────────────────────

async function getSheetsInstance() {
  const scopes = ['https://www.googleapis.com/auth/spreadsheets'];
  google.options({ timeout: 1200000 });

  // 1. Variable de entorno con JSON string o Base64 (estándar para Render Cloud)
  const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_CREDENTIALS_JSON;
  if (rawJson && rawJson.trim()) {
    try {
      let jsonStr = rawJson.trim();
      if (!jsonStr.startsWith('{')) {
        jsonStr = Buffer.from(jsonStr, 'base64').toString('utf8');
      }
      const credentials = JSON.parse(jsonStr);
      const auth = new google.auth.GoogleAuth({ credentials, scopes });
      const client = await auth.getClient();
      return google.sheets({ version: 'v4', auth: client });
    } catch (e) {
      console.warn('⚠️ Error al parsear GOOGLE_SERVICE_ACCOUNT_JSON:', e.message);
    }
  }

  // 2. Variable de entorno con ruta de archivo
  const fileEnv = process.env.GOOGLE_SERVICE_ACCOUNT_FILE || process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (fileEnv && fs.existsSync(fileEnv)) {
    const auth = new google.auth.GoogleAuth({ keyFile: fileEnv, scopes });
    const client = await auth.getClient();
    return google.sheets({ version: 'v4', auth: client });
  }

  // 3. Búsqueda de archivos locales y de desarrollo (resiliencia multi-entorno)
  const homeDir = require('os').homedir();
  const candidatos = [
    KEY_FILE,
    path.join(__dirname, 'credentials.json'),
    path.join(__dirname, 'gs account', 'ute-logistica-firebase-adminsdk-fbsvc-04f3a4a36e.json'),
    path.join(homeDir, 'Desktop', 'gs account', 'ute-logistica-firebase-adminsdk-fbsvc-04f3a4a36e.json'),
    path.join(homeDir, 'Desktop', 'ute-logistica-firebase-adminsdk-fbsvc-04f3a4a36e.json')
  ];

  for (const cand of candidatos) {
    if (fs.existsSync(cand)) {
      const auth = new google.auth.GoogleAuth({ keyFile: cand, scopes });
      const client = await auth.getClient();
      return google.sheets({ version: 'v4', auth: client });
    }
  }

  throw new Error(`Archivo de clave no encontrado. Configure GOOGLE_SERVICE_ACCOUNT_JSON o coloque "credentials.json" / "ute-logistica-key.json" en la carpeta del servicio.`);
}

// ─── INSPECCIÓN RÁPIDA DE METADATOS ──────────────────────────────────────────

async function inspeccionarPlanilla(spreadsheetId, sheetsClient = null) {
  const sheets = sheetsClient || await getSheetsInstance();
  const res = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'properties.title,sheets.properties(sheetId,title)'
  });
  const title = res.data.properties.title || 'Planilla sin título';
  const list = res.data.sheets.map(s => ({
    sheetId: s.properties.sheetId,
    title: s.properties.title
  }));
  const movSheet = list.find(s => s.title.toLowerCase().includes('mov.unidades'));
  const uniQMSheet = list.find(s => s.title.toLowerCase().includes('uni qm'));

  return {
    spreadsheetId,
    title,
    sheets: list,
    movSheet: movSheet ? movSheet.title : null,
    movSheetId: movSheet ? movSheet.sheetId : null,
    uniQMSheet: uniQMSheet ? uniQMSheet.title : null,
    esValida: Boolean(movSheet && uniQMSheet)
  };
}

// ─── LECTURA DE RANGOS ────────────────────────────────────────────────────────

async function leerRango(sheets, spreadsheetId, sheetName, rango) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${sheetName}'!${rango}`,
    valueRenderOption: 'UNFORMATTED_VALUE'
  });
  return res.data.values || [];
}

// ─── CÁLCULO DE DIFF + RLE VERTICAL ───────────────────────────────────────────

function construirOperacionesDiff({
  rowsMov,
  esDivision,
  trIds,
  seIds,
  mapaVenc,
  colsDispo,
  fb,
  movSheetId,
  coloresActuales = null,
  force = false
}) {
  const msPorDia = 86400000;
  const colorObj = { R: DEFAULTS.colores.rojo, A: DEFAULTS.colores.azul, N: DEFAULTS.colores.normal };
  const bloques = { R: [], A: [], N: [] };
  const conteo = { R: 0, A: 0, N: 0 };

  for (let ci = 0; ci < colsDispo.length; ci++) {
    const colNum = colsDispo[ci];
    const diaOffset = Math.min(ci, 30);
    const fechaColMs = fb.getTime() + diaOffset * msPorDia;
    const gridCol = (!force && coloresActuales) ? coloresActuales[ci] : null;
    let bState = null, bStart = -1;

    for (let r = 0; r <= rowsMov.length; r++) {
      let state = null;
      if (r < rowsMov.length && !esDivision[r]) {
        const tsTr = mapaVenc[trIds[r]] || [];
        const tsSe = mapaVenc[seIds[r]] || [];
        let minDiff = Infinity;

        for (const ts of tsTr) {
          const d = Math.round((ts - fechaColMs) / msPorDia);
          if (d < minDiff) minDiff = d;
        }
        for (const ts of tsSe) {
          const d = Math.round((ts - fechaColMs) / msPorDia);
          if (d < minDiff) minDiff = d;
        }

        const targetKey = minDiff < 0 ? 'R' : (minDiff <= 10 ? 'A' : 'N');
        conteo[targetKey]++;

        const curColor = gridCol && gridCol[r] ? gridCol[r] : null;
        if (force || !gridCol || !sameColor(curColor, colorObj[targetKey])) {
          state = targetKey;
        }
      }

      if (state !== bState) {
        if (bState) {
          bloques[bState].push({
            sr: (DEFAULTS.filaInicioDatos - 1) + bStart,
            er: (DEFAULTS.filaInicioDatos - 1) + r,
            ci: colNum - 1
          });
        }
        bState = state;
        bStart = r;
      }
    }
  }

  const requests = [];
  for (const [k, lista] of Object.entries(bloques)) {
    for (const b of lista) {
      requests.push({
        repeatCell: {
          range: {
            sheetId:          movSheetId,
            startRowIndex:    b.sr,
            endRowIndex:      b.er,
            startColumnIndex: b.ci,
            endColumnIndex:   b.ci + 1
          },
          cell:   { userEnteredFormat: { backgroundColor: colorObj[k] } },
          fields: 'userEnteredFormat.backgroundColor'
        }
      });
    }
  }

  return { requests, bloques, conteo };
}

// ─── PROCESO PRINCIPAL DE PINTADO ────────────────────────────────────────────

async function ejecutarPintado(options = {}, onLog = null) {
  const t0 = Date.now();
  const config = cargarConfig();
  const spreadsheetId = options.spreadsheetId || config.spreadsheetId;
  const colsDispo = options.colsDispo || config.colsDispo || porDefecto.colsDispo;
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);

  const log = (msg, level = 'INFO') => {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    const line = `[${new Date().toLocaleTimeString('es-AR')}][${elapsed}s][${level}] ${msg}`;
    console.log(line);
    if (typeof onLog === 'function') {
      onLog({ message: msg, level, elapsed, timestamp: new Date().toISOString() });
    }
  };

  log(`Iniciando proceso de disponibilidad...${dryRun ? ' [DRY-RUN]' : ''}${force ? ' [FORCE]' : ''}`, 'INFO');
  log(`ID Spreadsheet: ${spreadsheetId}`, 'INFO');

  const sheets = await getSheetsInstance();

  // 1. Detectar pestaña Mov.Unidades y Uni QM
  log('Verificando pestañas y metadatos...', 'INFO');
  const metadata = await inspeccionarPlanilla(spreadsheetId, sheets);
  if (!metadata.movSheet) {
    throw new Error('No se encontró ninguna pestaña con "Mov.Unidades" en el nombre.');
  }

  const movTitle = metadata.movSheet;
  const movSheetId = metadata.movSheetId;
  const uniQMTitle = metadata.uniQMSheet || DEFAULTS.uniQMSheet;
  log(`Planilla activa: "${metadata.title}"`, 'OK');
  log(`Pestaña detectada: "${movTitle}" (sheetId: ${movSheetId})`, 'OK');

  // 2. Leer vencimientos y unidades en paralelo
  log('Leyendo datos de vencimientos y unidades...', 'INFO');
  const [rowsUniQM, rowsMov] = await Promise.all([
    leerRango(sheets, spreadsheetId, uniQMTitle, 'A2:F5000'),
    leerRango(sheets, spreadsheetId, movTitle, 'A3:F2000')
  ]);

  log(`"${uniQMTitle}": ${rowsUniQM.length} filas obtenidas`, 'INFO');
  log(`"${movTitle}": ${rowsMov.length} filas obtenidas`, 'INFO');

  // 3. Procesar mapa de vencimientos (con merge inteligente)
  const agrupado = new Map();
  for (let i = 0; i < rowsUniQM.length; i++) {
    const row = rowsUniQM[i];
    const unitId = norm(row[0]);
    if (!unitId) continue;

    const filaReal = i + 2;
    const fechas = [row[1], row[2], row[3], row[4], row[5]]
      .map(parseFecha)
      .filter(Boolean)
      .map(f => f.getTime());

    if (fechas.length === 0) continue;
    const maxFecha = Math.max(...fechas);

    if (!agrupado.has(unitId)) agrupado.set(unitId, []);
    agrupado.get(unitId).push({ fila: filaReal, fechas, maxFecha });
  }

  const mapaVenc = {};
  let totalDuplicados = 0;

  for (const [unitId, entradas] of agrupado.entries()) {
    if (entradas.length === 1) {
      mapaVenc[unitId] = entradas[0].fechas;
    } else {
      totalDuplicados++;
      entradas.sort((a, b) => {
        if (b.maxFecha !== a.maxFecha) return b.maxFecha - a.maxFecha;
        if (b.fechas.length !== a.fechas.length) return b.fechas.length - a.fechas.length;
        return b.fila - a.fila;
      });
      mapaVenc[unitId] = entradas[0].fechas;
    }
  }
  log(`Vencimientos: ${Object.keys(mapaVenc).length} unidades indexadas (${totalDuplicados} duplicados resueltos)`, 'OK');

  // 4. Procesar unidades y detectar filas de servicio / cabeceras
  const esDivision = [];
  const trIds = [];
  const seIds = [];

  for (let i = 0; i < rowsMov.length; i++) {
    const row = rowsMov[i];
    const colA = String(row[0] || '').trim().toUpperCase();
    const tr   = String(row[4] || '').trim(); // Col E
    const se   = String(row[5] || '').trim(); // Col F

    const matchServicio = DEFAULTS.serviciosHeaders.some(s => colA.includes(s));
    const esDiv = Boolean(
      matchServicio ||
      !tr ||
      (!/\d/.test(tr) && tr.length > 2)
    );

    esDivision.push(esDiv);
    trIds.push(norm(tr));
    seIds.push(norm(se));
  }

  const nDivisiones = esDivision.filter(Boolean).length;
  const nUnidades   = esDivision.length - nDivisiones;
  log(`Estructura: ${rowsMov.length} filas | 🚛 ${nUnidades} unidades | 🏷️  ${nDivisiones} cabeceras protegidas`, 'OK');

  // 5. Leer colores actuales de las columnas Dispo (para diff real sin estado externo)
  let coloresActuales = null;
  if (!force && rowsMov.length > 0) {
    const startRow = DEFAULTS.filaInicioDatos;
    const endRow = startRow + rowsMov.length - 1;
    const ranges = colsDispo.map(c => {
      const col = colToA1(c);
      return `'${movTitle}'!${col}${startRow}:${col}${endRow}`;
    });
    log(`Leyendo colores actuales de ${colsDispo.length} columnas Dispo...`, 'INFO');
    const gridRes = await sheets.spreadsheets.get({
      spreadsheetId,
      ranges,
      fields: 'sheets.data.rowData.values.userEnteredFormat.backgroundColor'
    });
    const sheetData = gridRes.data.sheets?.[0]?.data || [];
    coloresActuales = sheetData.map(d =>
      (d.rowData || []).map(rd => rd.values?.[0]?.userEnteredFormat?.backgroundColor || null)
    );
  }

  // 6. Calcular diff y compresión RLE en una sola pasada
  const fb = fechaBaseDesdeTitulo(movTitle);
  log(`Fecha base del mes: ${fb.toLocaleDateString('es-AR')}`, 'INFO');

  const { requests: allRequests, bloques, conteo } = construirOperacionesDiff({
    rowsMov,
    esDivision,
    trIds,
    seIds,
    mapaVenc,
    colsDispo,
    fb,
    movSheetId,
    coloresActuales,
    force
  });

  log(`Estado calculado (celdas): 🔴${conteo.R} Rojas | 🔵${conteo.A} Azules | ⬜${conteo.N} Base`, 'INFO');
  log(`Diff RLE a aplicar: 🔴${bloques.R.length} + 🔵${bloques.A.length} + ⬜${bloques.N.length} = ${allRequests.length} operaciones`, 'OK');

  if (allRequests.length === 0 || dryRun) {
    const dur = ((Date.now() - t0) / 1000).toFixed(2);
    log(dryRun ? `SIMULACIÓN (--dry-run) FINALIZADA EN ${dur}s (0 escrituras)` : `SIN CAMBIOS QUE APLICAR — FINALIZADO EN ${dur}s`, 'OK');
    return {
      exito: true,
      dryRun,
      duracionSegundos: dur,
      title: metadata.title,
      movTitle,
      unidadesProcesadas: nUnidades,
      alertas: {
        rojos: bloques.R.length,
        azules: bloques.A.length,
        base: bloques.N.length,
        total: allRequests.length
      }
    };
  }

  // 7. Enviar en lotes acotados (máx 250 ops/lote) con reintento ante errores API o cortes de socket
  const loteSize = options.tamanoLoteBatch || Math.min(250, Math.max(1, Math.ceil(allRequests.length / 4)));
  const cantLotesReales = Math.ceil(allRequests.length / loteSize);
  log(`Aplicando ${allRequests.length} operaciones en ${cantLotesReales} lote(s) (~${loteSize} bloques/lote)...`, 'INFO');

  for (let i = 0; i < allRequests.length; i += loteSize) {
    const lote = allRequests.slice(i, i + loteSize);
    const nroLote = Math.floor(i / loteSize) + 1;
    log(`Enviando lote ${nroLote}/${cantLotesReales} (${lote.length} bloques)...`, 'INFO');

    let intento = 0;
    while (intento < 4) {
      try {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId,
          requestBody: { requests: lote }
        });
        break;
      } catch (err) {
        intento++;
        const msg = String(err.message || '');
        const code = err.code || err.errno || '';
        const esTransitorio = code === 500 || code === 503 || code === 429 ||
                              code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EPIPE' ||
                              msg.includes('backendError') || msg.includes('rateLimit') ||
                              msg.includes('ECONNRESET') || msg.includes('socket hang up');
        if (esTransitorio && intento < 4) {
          const espera = intento * 3500;
          log(`Error transitorio (${code || msg}). Reintentando en ${espera/1000}s (intento ${intento}/4)...`, 'WARN');
          await sleep(espera);
        } else {
          throw err;
        }
      }
    }
    log(`Lote ${nroLote}/${cantLotesReales} aplicado con éxito`, 'OK');
    if (nroLote < cantLotesReales) await sleep(600);
  }

  const dur = ((Date.now() - t0) / 1000).toFixed(2);
  log(`PROCESO COMPLETO FINALIZADO EXITOSAMENTE EN ${dur}s`, 'OK');

  return {
    exito: true,
    dryRun: false,
    duracionSegundos: dur,
    title: metadata.title,
    movTitle,
    unidadesProcesadas: nUnidades,
    alertas: {
      rojos: bloques.R.length,
      azules: bloques.A.length,
      base: bloques.N.length,
      total: allRequests.length
    }
  };
}

module.exports = {
  cargarConfig,
  guardarConfig,
  resolverPlanillasActivas,
  inspeccionarPlanilla,
  ejecutarPintado,
  getSheetsInstance,
  parseFecha,
  colToA1,
  sameColor,
  construirOperacionesDiff,
  DEFAULTS,
  KEY_FILE
};
