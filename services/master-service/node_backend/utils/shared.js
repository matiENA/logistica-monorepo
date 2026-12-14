// ==============================================================
// 🔧 UTILIDADES COMPARTIDAS — Módulo Central
// ==============================================================
const fs = require('fs');
const path = require('path');
const { JWT } = require('google-auth-library');
const { createClient } = require('@supabase/supabase-js');

// ==============================================================
// 📝 Funciones de normalización y fecha
// ==============================================================
const normalizar = (n) => {
    if (!n) return '';
    return String(n)
        .normalize('NFC')
        .replace(/__N_TILDE__/gi, 'ñ')
        .trim()
        .toLowerCase()
        .replace(/[áäàâ]/g, 'a')
        .replace(/[éëèê]/g, 'e')
        .replace(/[íïìî]/g, 'i')
        .replace(/[óöòô]/g, 'o')
        .replace(/[úüùû]/g, 'u')
        .replace(/\s+/g, ' ');
};

function getFechaArgentina() {
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    return new Date(utc - (3 * 3600000));
}

// ==============================================================
// 📅 Constantes de meses
// ==============================================================
const mesesAbrev = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const mesesLargo = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

// ==============================================================
// 🔑 IDs de Google Spreadsheets (Fuente Única: utils/sheetsConfig.js -> sheets.config.json)
// ==============================================================
const {
    getSheetConfig,
    getActiveMovimientosConfig,
    getTargetMovimientosSheetsForDate,
    parseDiagramaMesTab,
    getDiagramasSpreadsheetsMap,
    getDiagramasSpreadsheetId
} = require('./sheetsConfig');

const _initialSheetsCfg = getSheetConfig();
const ID_SPREADSHEET_MASTER = _initialSheetsCfg.permanente.masterId;
const ID_SPREADSHEET_DIAGRAMAS = _initialSheetsCfg.anual.diagramasId;
const ID_SHEET_OBSERVACIONES = _initialSheetsCfg.permanente.observacionesId;
const ID_SHEET_APTOS_MEDICOS = _initialSheetsCfg.permanente.aptosMedicosId;
const ID_SHEET_KILOMETROS = _initialSheetsCfg.anual.kmId;
const TAB_SHEET_KILOMETROS = _initialSheetsCfg.anual.kmTab;
const ID_SHEET_HABILITACIONES = _initialSheetsCfg.permanente.vencimientosConductoresId;
const ID_SHEET_DOCUMENTOS = _initialSheetsCfg.permanente.periodicosId;
const ID_SHEET_MOVIMIENTOS = getActiveMovimientosConfig().id;

function parseHeaderDateToYMD(str) {
    if (!str) return null;
    const clean = String(str).toLowerCase().replace(/\s+/g, ' ').trim();
    const matchWord = clean.match(/\b(\d{1,2})(?:\s+de\s+|[\s/\-]+)([a-záéíóú]+)(?:\s+de\s+|[\s/\-]+)(\d{2,4})\b/);
    if (matchWord) {
        const day = parseInt(matchWord[1], 10);
        const mStr = matchWord[2].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        let monthIdx = mesesAbrev.map(m => m.toLowerCase()).indexOf(mStr.substring(0, 3));
        if (monthIdx === -1) monthIdx = mesesLargo.map(m => m.toLowerCase()).indexOf(mStr);
        let year = parseInt(matchWord[3], 10);
        if (year < 100) year += 2000;
        if (monthIdx !== -1 && day >= 1 && day <= 31) {
            return { year, month: monthIdx + 1, day };
        }
    }
    const matchSlash = clean.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
    if (matchSlash) {
        const day = parseInt(matchSlash[1], 10);
        const month = parseInt(matchSlash[2], 10);
        let year = parseInt(matchSlash[3], 10);
        if (year < 100) year += 2000;
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
            return { year, month, day };
        }
    }
    return null;
}

// ==============================================================
// 🔐 Instancias de autenticación (Factory único Google JWT por scopes)
// ==============================================================
const googleJwtClientCache = new Map();

function resolveGoogleServiceAccountCredentials(extraPaths = []) {
    let email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    let key = process.env.GOOGLE_PRIVATE_KEY ? process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n') : '';
    let projectId = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';

    const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_CREDENTIALS_JSON;
    if ((!email || !key || !projectId) && rawJson && rawJson.trim()) {
        let parsed = null;
        try {
            parsed = JSON.parse(rawJson.trim());
        } catch (_) {
            try {
                const decoded = Buffer.from(rawJson.trim(), 'base64').toString('utf8');
                parsed = JSON.parse(decoded);
            } catch (e2) {
                console.warn('⚠️ No se pudo parsear GOOGLE_SERVICE_ACCOUNT_JSON en shared.js:', e2.message);
            }
        }
        if (parsed) {
            email = email || parsed.client_email;
            key = key || (parsed.private_key ? parsed.private_key.replace(/\\n/g, '\n') : '');
            projectId = projectId || parsed.project_id || '';
        }
    }

    if (!email || !key) {
        const candidateFiles = [
            process.env.GOOGLE_CREDENTIALS_PATH,
            process.env.GOOGLE_APPLICATION_CREDENTIALS,
            '/etc/secrets/credentials.json',
            ...extraPaths
        ].filter(Boolean);

        for (const f of candidateFiles) {
            try {
                if (fs.existsSync(f)) {
                    const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
                    if (parsed?.client_email && parsed?.private_key) {
                        email = parsed.client_email;
                        key = parsed.private_key.replace(/\\n/g, '\n');
                        projectId = projectId || parsed.project_id || '';
                        break;
                    }
                }
            } catch (_) {}
        }
    }

    if (!email || !key) return null;
    return { email, key, projectId: projectId || 'ute-logistica' };
}

function getGoogleJwtClient(scopes = ['https://www.googleapis.com/auth/spreadsheets'], options = {}) {
    const normalizedScopes = Array.from(new Set(Array.isArray(scopes) ? scopes : [scopes])).sort();
    const cacheKey = normalizedScopes.join('|');
    if (googleJwtClientCache.has(cacheKey)) {
        return googleJwtClientCache.get(cacheKey);
    }

    const creds = resolveGoogleServiceAccountCredentials(options.extraPaths || []);
    if (!creds) {
        if (options.optional) return null;
        throw new Error('Faltan credenciales de Google Service Account (GOOGLE_SERVICE_ACCOUNT_JSON o GOOGLE_SERVICE_ACCOUNT_EMAIL/KEY)');
    }

    const client = new JWT({
        email: creds.email,
        key: creds.key,
        scopes: normalizedScopes,
    });
    googleJwtClientCache.set(cacheKey, client);
    return client;
}

const serviceAccountAuth = getGoogleJwtClient(['https://www.googleapis.com/auth/spreadsheets'], { optional: true });

const supabase = (process.env.SUPABASE_URL && process.env.SUPABASE_KEY) 
    ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY, {
        auth: { persistSession: false },
        ...(typeof globalThis.WebSocket !== 'undefined' ? { realtime: { transport: globalThis.WebSocket } } : {})
    }) 
    : null;

// ==============================================================
// 📡 Helpers de Google Sheets (Opcionales si hay credenciales)
// ==============================================================
async function fetchRango(spreadsheetId, rango, reintentos = 3) {
    if (!serviceAccountAuth) return [];
    for (let i = 0; i < reintentos; i++) {
        try {
            return (await serviceAccountAuth.request({
                url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(rango)}`
            })).data.values || [];
        } catch (e) {
            if (e.response && e.response.status === 429) {
                await new Promise(resolve => setTimeout(resolve, (i + 1) * 1500));
            } else {
                return [];
            }
        }
    }
    return [];
}

async function getTabName(spreadsheetId, keyword, defaultName) {
    try {
        const resMeta = await serviceAccountAuth.request({
            url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`
        });
        const sheets = (resMeta.data.sheets || []).map(s => s.properties.title);
        if (!sheets || sheets.length === 0) return defaultName;

        let hoyAr = getFechaArgentina();
        let mesNombre = mesesLargo[hoyAr.getMonth()].toLowerCase();
        let mesAbrev = mesesAbrev[hoyAr.getMonth()].toLowerCase();
        const normKw = keyword.toLowerCase().replace(/\s+/g, '');

        // Prioridad 1: Pestaña del mes actual que contenga el keyword
        let foundCurrent = sheets.slice().reverse().find(s => {
            let low = s.toLowerCase();
            return (low.includes(mesNombre) || low.includes(mesAbrev)) && low.replace(/\s+/g, '').includes(normKw);
        });
        if (foundCurrent) return foundCurrent;

        // Prioridad 2: Última pestaña que contenga el keyword
        let foundLast = sheets.slice().reverse().find(s => s.toLowerCase().replace(/\s+/g, '').includes(normKw));
        if (foundLast) return foundLast;

        // Prioridad 3: Fallback para "mov"
        if (normKw.includes("mov")) {
            let foundMov = sheets.slice().reverse().find(s => s.toLowerCase().includes("mov"));
            if (foundMov) return foundMov;
        }

        return sheets[0] || defaultName;
    } catch (e) {
        return defaultName;
    }
}

// ==============================================================
// 📦 Exports
// ==============================================================
module.exports = {
    // Funciones
    normalizar,
    getFechaArgentina,
    fetchRango,
    getTabName,
    // Constantes de meses
    mesesAbrev,
    mesesLargo,
    // IDs de planillas
    ID_SPREADSHEET_MASTER,
    ID_SPREADSHEET_DIAGRAMAS,
    ID_SHEET_OBSERVACIONES,
    ID_SHEET_APTOS_MEDICOS,
    ID_SHEET_KILOMETROS,
    TAB_SHEET_KILOMETROS,
    ID_SHEET_HABILITACIONES,
    ID_SHEET_DOCUMENTOS,
    ID_SHEET_MOVIMIENTOS,
    getActiveMovimientosConfig,
    getTargetMovimientosSheetsForDate,
    parseDiagramaMesTab,
    getDiagramasSpreadsheetsMap,
    getDiagramasSpreadsheetId,
    parseHeaderDateToYMD,
    // Instancias de auth
    getGoogleJwtClient,
    resolveGoogleServiceAccountCredentials,
    serviceAccountAuth,
    supabase
};
