/**
 * utils/sheetsConfig.js — Fuente Única de Verdad para IDs de Google Sheets
 *
 * Prioridad de resolución:
 *   1. Variable de entorno en Render (override puntual sin redeploy de código)
 *   2. services/master-service/sheets.config.json (agrupado por periodicidad: mensual / anual / permanente)
 *
 * Cambiar cualquier ID para Render requiere editar solo 1 línea en sheets.config.json + git push.
 */

const fs = require('fs');
const path = require('path');

const mesesLargo = [
    'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
];
const mesesAbrev = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

function getFechaArgentina() {
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    return new Date(utc - (3 * 3600000));
}

function ymKey(year, month) {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function findConfigPath() {
    const candidates = [
        path.join(__dirname, '../../sheets.config.json'),
        path.join(process.cwd(), 'sheets.config.json'),
        path.join(process.cwd(), '../sheets.config.json'),
        path.join(process.cwd(), 'services/master-service/sheets.config.json')
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function loadRawSheetsConfig() {
    const cfgPath = findConfigPath();
    if (!cfgPath) {
        console.warn('⚠️ [sheetsConfig] No se encontró sheets.config.json, usando valores de entorno.');
        return { mensual: { calendario: {}, dias_dual_print_cruce: [1, 2] }, anual: {}, permanente: {} };
    }
    try {
        return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    } catch (err) {
        console.error('❌ [sheetsConfig] Error parseando sheets.config.json:', err.message);
        return { mensual: { calendario: {}, dias_dual_print_cruce: [1, 2] }, anual: {}, permanente: {} };
    }
}

function getLatestCalendarioEntry(calendario) {
    const keys = Object.keys(calendario || {}).sort();
    if (keys.length === 0) return null;
    return calendario[keys[keys.length - 1]];
}

function parseDiagramaMesTab(mesTab) {
    const str = String(mesTab || '').trim();
    const parts = str.split('-');
    if (parts.length !== 2) return null;
    const mIdx = mesesAbrev.findIndex((m) => m.toLowerCase() === parts[0].trim().toLowerCase());
    const yyDigits = parts[1].replace(/\D/g, '');
    if (mIdx === -1 || !yyDigits) return null;
    const anio = yyDigits.length <= 2
        ? parseInt('20' + yyDigits.padStart(2, '0'), 10)
        : parseInt(yyDigits, 10);
    const mesNumero = mIdx + 1;
    const canonicalTab = `${mesesAbrev[mIdx]}-${String(anio).slice(-2)}`;
    return { mesTab: canonicalTab, anio, mesNumero };
}

function getDiagramasSpreadsheetsMap(rawCfg = null) {
    const raw = rawCfg || loadRawSheetsConfig();
    const anual = raw.anual || {};
    const map = {};

    if (anual.diagramas_por_anio && typeof anual.diagramas_por_anio === 'object') {
        for (const [k, v] of Object.entries(anual.diagramas_por_anio)) {
            const yr = String(k).trim();
            if (/^\d{4}$/.test(yr) && v) {
                map[yr] = String(v).trim();
            }
        }
    }

    if (!map['2026'] && anual.diagramas_id) {
        map['2026'] = String(anual.diagramas_id).trim();
    }
    if (!map['2027'] && anual.diagramas_2027_id) {
        map['2027'] = String(anual.diagramas_2027_id).trim();
    }

    // Overrides explícitos por año: ID_SPREADSHEET_DIAGRAMAS_2026, ID_SPREADSHEET_DIAGRAMAS_2027, etc.
    for (const [envKey, envVal] of Object.entries(process.env)) {
        const m = envKey.match(/^ID_SPREADSHEET_DIAGRAMAS_(\d{4})$/);
        if (m && envVal && String(envVal).trim()) {
            map[m[1]] = String(envVal).trim();
        }
    }

    // Env var legacy ID_SPREADSHEET_DIAGRAMAS aplica solo a 2026 si no hay override específico de 2026
    // para jamás pisar 2027 ni otros años configurados en diagramas_por_anio.
    if (process.env.ID_SPREADSHEET_DIAGRAMAS && !process.env.ID_SPREADSHEET_DIAGRAMAS_2026) {
        map['2026'] = String(process.env.ID_SPREADSHEET_DIAGRAMAS).trim();
    }

    return map;
}

function getDiagramasSpreadsheetId(target = null, rawCfg = null) {
    const map = getDiagramasSpreadsheetsMap(rawCfg);
    let anio = null;

    if (target instanceof Date && !isNaN(target.getTime())) {
        anio = target.getFullYear();
    } else if (typeof target === 'number' && Number.isFinite(target)) {
        anio = target;
    } else if (typeof target === 'string') {
        const trimmed = target.trim();
        if (/^\d{4}$/.test(trimmed)) {
            anio = parseInt(trimmed, 10);
        } else {
            const parsed = parseDiagramaMesTab(trimmed);
            if (parsed) anio = parsed.anio;
        }
    } else if (target && typeof target === 'object') {
        if (target.anio !== undefined && target.anio !== null && !isNaN(Number(target.anio))) {
            anio = parseInt(target.anio, 10);
        } else if (target.mesTab) {
            const parsed = parseDiagramaMesTab(target.mesTab);
            if (parsed) anio = parsed.anio;
        } else if (target.dateObj instanceof Date && !isNaN(target.dateObj.getTime())) {
            anio = target.dateObj.getFullYear();
        }
    }

    if (!anio || isNaN(anio)) {
        anio = getFechaArgentina().getFullYear();
    }

    const exact = map[String(anio)];
    if (exact) return exact;

    const years = Object.keys(map).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (years.length > 0) {
        const prevOrEqual = years.filter((y) => y <= anio);
        const chosenYear = prevOrEqual.length > 0 ? prevOrEqual[prevOrEqual.length - 1] : years[years.length - 1];
        return map[String(chosenYear)] || '';
    }

    return process.env.ID_SPREADSHEET_DIAGRAMAS || '';
}

/**
 * Retorna la configuración completa de IDs y pestañas combinando Env Vars > sheets.config.json.
 */
function getSheetConfig() {
    const raw = loadRawSheetsConfig();
    const mensual = raw.mensual || {};
    const anual = raw.anual || {};
    const perm = raw.permanente || {};
    const calendario = mensual.calendario || {};
    const diagramasPorAnio = getDiagramasSpreadsheetsMap(raw);
    const activeDiagramasId = getDiagramasSpreadsheetId({ dateObj: getFechaArgentina() }, raw)
        || process.env.ID_SPREADSHEET_DIAGRAMAS
        || anual.diagramas_id
        || '';

    return {
        mensual: {
            calendario,
            diasDualPrintCruce: Array.isArray(mensual.dias_dual_print_cruce)
                ? mensual.dias_dual_print_cruce.map(Number).filter(Boolean)
                : [1, 2],
            diasTransicionLecturaDual: Number(mensual.dias_transicion_lectura_dual) || 7
        },
        anual: {
            diagramasPorAnio,
            diagramasId: activeDiagramasId,
            kmId: process.env.ID_SHEET_KM || process.env.SHEET_KM_ID || anual.km_id || '',
            kmTab: process.env.TAB_SHEET_KM || process.env.SHEET_KM_TAB || anual.km_tab || 'Reporte Novedades',
            confViajeId: process.env.CONF_SPREADSHEET_ID || anual.conf_viaje_id || ''
        },
        permanente: {
            masterId: process.env.ID_SPREADSHEET_MASTER || process.env.SPREADSHEET_ID || perm.master_id || '',
            vencimientosFlotaTab: process.env.TAB_VENCIMIENTOS_FLOTA || perm.vencimientos_flota_tab || 'base datos Uni QM',
            vencimientosConductoresId: process.env.ID_SHEET_HABILITACIONES || perm.vencimientos_conductores_id || '',
            vencimientosConductoresTab: process.env.TAB_SHEET_HABILITACIONES || perm.vencimientos_conductores_tab || 'VENCIMIENTOS',
            periodicosId: process.env.ID_SHEET_DOCUMENTOS || perm.periodicos_id || '',
            periodicosTab: process.env.TAB_SHEET_DOCUMENTOS || perm.periodicos_tab || 'PERIODICOS',
            observacionesId: process.env.ID_SHEET_OBSERVACIONES || perm.observaciones_id || '',
            observacionesTab: process.env.TAB_SHEET_OBSERVACIONES || perm.observaciones_tab || 'Movimientos',
            aptosMedicosId: process.env.ID_SHEET_APTOS_MEDICOS || perm.aptos_medicos_id || '',
            humandPendientesId: process.env.ID_SHEET_HUMAND || perm.humand_pendientes_id || '',
            humandPendientesTab: process.env.TAB_SHEET_HUMAND || perm.humand_pendientes_tab || 'Control Pendientes'
        }
    };
}

/**
 * Resuelve la planilla de Movimientos activa para una fecha (default: hoy AR).
 * Prioridad: Env Var explícita (si difiere del mes) -> calendario[YYYY-MM] -> último mes en calendario.
 */
function getActiveMovimientosConfig(dateObj = null) {
    const d = dateObj || getFechaArgentina();
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const key = ymKey(year, month);
    const cfg = getSheetConfig();
    const cal = cfg.mensual.calendario || {};
    const envMovId = process.env.ID_SHEET_MOVIMIENTOS || process.env.MES_MOVIMIENTOS_ID || '';

    const found = cal[key];
    if (found && found.movimientos_id) {
        return {
            id: envMovId || found.movimientos_id,
            tabName: process.env.TAB_MOVIMIENTOS || found.tab_movimientos || `${mesesLargo[month - 1].toUpperCase()} ${year}- Mov.Unidades y Choferes`,
            nombre: found.nombre || `${mesesLargo[month - 1]} ${year}`,
            year,
            month
        };
    }

    const latest = getLatestCalendarioEntry(cal);
    return {
        id: envMovId || latest?.movimientos_id || '',
        tabName: process.env.TAB_MOVIMIENTOS || `${mesesLargo[month - 1].toUpperCase()} ${year}- Mov.Unidades y Choferes`,
        nombre: `${mesesLargo[month - 1]} ${year}`,
        year,
        month
    };
}

function getTargetMovimientosSheetsForDate(dateObj = null) {
    const d = dateObj || getFechaArgentina();
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const cfg = getSheetConfig();
    const cal = cfg.mensual.calendario || {};
    const dualDays = cfg.mensual.diasDualPrintCruce;

    const targets = [];
    const seen = new Set();
    const primary = getActiveMovimientosConfig(d);
    if (primary && primary.id) {
        targets.push({ role: 'primary', ...primary });
        seen.add(primary.id);
    }

    if (dualDays.includes(day)) {
        const prevY = month === 1 ? year - 1 : year;
        const prevM = month === 1 ? 12 : month - 1;
        const prevEntry = cal[ymKey(prevY, prevM)];
        if (prevEntry && prevEntry.movimientos_id && !seen.has(prevEntry.movimientos_id)) {
            targets.push({
                role: 'bridge_tail',
                id: prevEntry.movimientos_id,
                tabName: prevEntry.tab_movimientos || `${mesesLargo[prevM - 1].toUpperCase()} ${prevY}- Mov.Unidades y Choferes`,
                nombre: prevEntry.nombre || `${mesesLargo[prevM - 1]} ${prevY}`,
                year: prevY,
                month: prevM
            });
            seen.add(prevEntry.movimientos_id);
        }
    }

    return targets;
}

function getDiagramasTabForDate(dateObj = null) {
    const d = dateObj || getFechaArgentina();
    const yy = String(d.getFullYear()).slice(-2);
    return `${mesesAbrev[d.getMonth()]}-${yy}`;
}

module.exports = {
    getSheetConfig,
    getActiveMovimientosConfig,
    getTargetMovimientosSheetsForDate,
    getDiagramasTabForDate,
    parseDiagramaMesTab,
    getDiagramasSpreadsheetsMap,
    getDiagramasSpreadsheetId,
    loadRawSheetsConfig,
    findConfigPath
};
