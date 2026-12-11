const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const express = require('express');
const { JWT } = require('google-auth-library');

const db = require('../utils/db');
const { requireOperatorAuth } = require('../middleware/requireAuth');
const {
    fetchRango,
    getFechaArgentina,
    mesesAbrev,
    ID_SPREADSHEET_DIAGRAMAS,
    getDiagramasSpreadsheetId
} = require('../utils/shared');

const execFileAsync = promisify(execFile);

const DEFAULT_DRIVE_FOLDER_ID = '1Y24qIiV821IL8Xvv2nWdZP7Rdkq9hKGG';
const DEFAULT_DIAGRAMAS_SHEET_ID = '14jgQZF0gkbT7k3mps1k3dM3qtoaseoCOUfK4PFRozKU';

const HEADER_BLACKLIST = new Set([
    'APELLIDO Y NOMBRE', 'PERSONAL ACTIVO', 'LEGAJO', 'CUENTA', 'SERVICIO',
    'DIAGRAMA', 'TOTAL', 'CHOFER', 'NOMBRE', 'FECHA', 'PASIVO EN BASE',
    'PASIVO', 'NOMENCLATURAS'
]);

function normText(str) {
    if (!str) return '';
    return String(str)
        .replace(/Ã‘|Ã±|\uFFFD/g, 'Ñ')
        .replace(/#/g, 'Ñ')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function isTabHeaderRow(normName) {
    return !normName || HEADER_BLACKLIST.has(normName) || /^[A-Z]{3}\s*\d{2}$/.test(normName);
}

function resolvePrevAndCurrTabs(hoyAr = getFechaArgentina()) {
    const currYear = hoyAr.getFullYear();
    const currMonthIdx = hoyAr.getMonth(); // 0-based
    const prevDate = new Date(currYear, currMonthIdx - 1, 1);
    const prevYear = prevDate.getFullYear();
    const prevMonthIdx = prevDate.getMonth();

    const currTab = `${mesesAbrev[currMonthIdx]}-${String(currYear).slice(-2)}`;
    const prevTab = `${mesesAbrev[prevMonthIdx]}-${String(prevYear).slice(-2)}`;
    const periodoBaja = `${prevYear}-${String(prevMonthIdx + 1).padStart(2, '0')}`;

    return { prevTab, currTab, periodoBaja, diaMes: hoyAr.getDate() };
}

function extractDriversMap(rows) {
    const map = new Map();
    (rows || []).forEach((r, idx) => {
        const rowNum = idx + 1;
        if (rowNum <= 2) return;
        const rawNombre = String(r[1] || '').trim();
        const norm = normText(rawNombre);
        if (isTabHeaderRow(norm) || norm.length <= 2) return;
        if (!map.has(norm)) {
            map.set(norm, {
                rowNum,
                legajo: String(r[0] || '').trim() || null,
                nombre: rawNombre
            });
        }
    });
    return map;
}

function possibleRenameMatch(ausenteNorm, nuevosList) {
    const tokensA = ausenteNorm.split(' ').filter(t => t.length >= 2);
    for (const nuevoNorm of nuevosList) {
        if (nuevoNorm.startsWith(ausenteNorm) || ausenteNorm.startsWith(nuevoNorm)) {
            return nuevoNorm;
        }
        const tokensB = new Set(nuevoNorm.split(' ').filter(t => t.length >= 2));
        const shared = tokensA.filter(t => tokensB.has(t));
        if (shared.length >= 2) return nuevoNorm;
    }
    return null;
}

async function detectarBajasPorDiffTabs({
    prevTab = null,
    currTab = null,
    spreadsheetId = null
} = {}) {
    const resolved = resolvePrevAndCurrTabs();
    const tabPrev = prevTab || resolved.prevTab;
    const tabCurr = currTab || resolved.currTab;
    const prevSheetId = spreadsheetId || getDiagramasSpreadsheetId({ mesTab: tabPrev }) || process.env.ID_SPREADSHEET_DIAGRAMAS || ID_SPREADSHEET_DIAGRAMAS || DEFAULT_DIAGRAMAS_SHEET_ID;
    const currSheetId = spreadsheetId || getDiagramasSpreadsheetId({ mesTab: tabCurr }) || process.env.ID_SPREADSHEET_DIAGRAMAS || ID_SPREADSHEET_DIAGRAMAS || DEFAULT_DIAGRAMAS_SHEET_ID;

    const [prevRows, currRows] = await Promise.all([
        fetchRango(prevSheetId, `'${tabPrev}'!A1:B300`),
        fetchRango(currSheetId, `'${tabCurr}'!A1:B300`)
    ]);

    const prevMap = extractDriversMap(prevRows);
    const currMap = extractDriversMap(currRows);

    if (currMap.size < 50) {
        return {
            ok: false,
            incompleteTab: true,
            reason: `TAB_ACTUAL_INCOMPLETA (${tabCurr} solo tiene ${currMap.size} choferes, mínimo requerido: 50)`,
            prevTab: tabPrev,
            currTab: tabCurr,
            prevCount: prevMap.size,
            currCount: currMap.size,
            elegibles: [],
            revisarRenombre: [],
            bloqueados: []
        };
    }

    const nuevosEnCurr = [];
    for (const norm of currMap.keys()) {
        if (!prevMap.has(norm)) nuevosEnCurr.push(norm);
    }

    const ausentesRaw = [];
    const revisarRenombre = [];
    for (const [norm, info] of prevMap.entries()) {
        if (!currMap.has(norm)) {
            const matchNuevo = possibleRenameMatch(norm, nuevosEnCurr);
            if (matchNuevo) {
                revisarRenombre.push({ ...info, norm, posibleCoincidenciaCurr: matchNuevo });
            } else {
                ausentesRaw.push({ ...info, norm });
            }
        }
    }

    const elegibles = [];
    const bloqueados = [];
    const noEncontradosDb = [];

    if (ausentesRaw.length > 0 && db.isConfigured()) {
        const normTargets = ausentesRaw.map(a => a.norm);
        const { rows: dbChoferes } = await db.query(
            `SELECT c.id, c.nombre, c.legajo, c.estado, c.unidad_id,
                    (SELECT count(*)::int FROM public.movimientos m WHERE m.id_chofer = c.id) AS mov_cnt,
                    (SELECT count(*)::int FROM public.diagramas d WHERE d.chofer_id = c.id) AS diag_cnt
             FROM public.choferes c`
        );

        const byNorm = new Map();
        for (const ch of dbChoferes) {
            byNorm.set(normText(ch.nombre), ch);
        }

        for (const aus of ausentesRaw) {
            const ch = byNorm.get(aus.norm);
            if (!ch) {
                noEncontradosDb.push(aus);
                continue;
            }
            if (ch.estado === 'circulando' || ch.unidad_id !== null || ch.mov_cnt > 0) {
                bloqueados.push({
                    id: ch.id,
                    nombre: ch.nombre,
                    estado: ch.estado,
                    unidad_id: ch.unidad_id,
                    mov_cnt: ch.mov_cnt,
                    razon: 'Chofer activo/circulando o con movimiento asignado'
                });
            } else {
                elegibles.push({
                    id: ch.id,
                    nombre: ch.nombre,
                    legajo: ch.legajo || aus.legajo,
                    estado: ch.estado,
                    diag_cnt: ch.diag_cnt,
                    prevRow: aus.rowNum
                });
            }
        }
    }

    return {
        ok: true,
        incompleteTab: false,
        prevTab: tabPrev,
        currTab: tabCurr,
        periodoBaja: resolved.periodoBaja,
        prevCount: prevMap.size,
        currCount: currMap.size,
        elegibles,
        revisarRenombre,
        bloqueados,
        noEncontradosDb
    };
}

async function archivarBajasDetectadas({
    dryRun = true,
    prevTab = null,
    currTab = null,
    periodoBaja = null,
    motivo = null
} = {}) {
    const diff = await detectarBajasPorDiffTabs({ prevTab, currTab });
    if (!diff.ok || diff.incompleteTab || dryRun || diff.elegibles.length === 0) {
        return {
            dryRun: Boolean(dryRun),
            ...diff,
            archived: { archived_choferes: 0, archived_diagramas: 0, deleted_choferes: 0 }
        };
    }

    const ids = diff.elegibles.map(e => e.id);
    const periodo = periodoBaja || diff.periodoBaja;
    const motivoStr = motivo || `BAJA_DIFF_${diff.prevTab.toUpperCase()}_${diff.currTab.toUpperCase()}`;

    const { rows } = await db.query(
        `SELECT * FROM public.fn_archivar_choferes_baja_cold($1::uuid[], $2, $3)`,
        [ids, motivoStr, periodo]
    );
    const archived = rows[0] || { archived_choferes: 0, archived_diagramas: 0, deleted_choferes: 0 };

    return {
        dryRun: false,
        ...diff,
        archived
    };
}

async function empaquetarColdParaExport({
    periodoBaja = null,
    retentionDays = 30,
    ignoreRetention = false
} = {}) {
    const params = [];
    const whereClauses = [];

    if (periodoBaja) {
        params.push(periodoBaja);
        whereClauses.push(`cc.periodo_baja = $${params.length}`);
    }
    if (!ignoreRetention) {
        params.push(`${Number(retentionDays) || 30} days`);
        whereClauses.push(`cc.archived_at <= (NOW() - $${params.length}::interval)`);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const { rows: choferes } = await db.query(
        `SELECT cc.* FROM public.choferes_cold cc ${whereSql} ORDER BY cc.periodo_baja, cc.nombre`,
        params
    );

    if (choferes.length === 0) {
        return {
            total_choferes: 0,
            total_diagramas: 0,
            choferIds: [],
            payload: null,
            jsonContent: null,
            sha256: null
        };
    }

    const choferIds = choferes.map(c => c.id);
    const { rows: diagramas } = await db.query(
        `SELECT dc.* FROM public.diagramas_cold dc
         WHERE dc.chofer_id = ANY($1::uuid[])
         ORDER BY dc.chofer_id, dc.anio ASC, dc.mes_numero ASC`,
        [choferIds]
    );

    const diagByChofer = new Map();
    for (const d of diagramas) {
        if (!diagByChofer.has(d.chofer_id)) diagByChofer.set(d.chofer_id, []);
        diagByChofer.get(d.chofer_id).push(d);
    }

    const payloadBody = {
        schema_version: 1,
        exported_at: new Date().toISOString(),
        periodo_baja: periodoBaja || 'RETENTION_AUTO',
        retention_days: ignoreRetention ? 0 : Number(retentionDays) || 30,
        total_choferes: choferes.length,
        total_diagramas: diagramas.length,
        choferes: choferes.map(c => ({
            ...c,
            diagramas: diagByChofer.get(c.id) || []
        }))
    };

    const jsonNoHash = JSON.stringify(payloadBody, null, 2);
    const sha256 = crypto.createHash('sha256').update(jsonNoHash).digest('hex');
    const finalPayload = { ...payloadBody, sha256 };
    const jsonContent = JSON.stringify(finalPayload, null, 2);

    return {
        total_choferes: choferes.length,
        total_diagramas: diagramas.length,
        choferIds,
        payload: finalPayload,
        jsonContent,
        sha256
    };
}

function getDriveAuthClient() {
    let email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    let key = process.env.GOOGLE_PRIVATE_KEY ? process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n') : '';

    if ((!email || !key) && process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        const parsed = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
        email = email || parsed.client_email;
        key = key || (parsed.private_key ? parsed.private_key.replace(/\\n/g, '\n') : '');
    }

    if (!email || !key) {
        throw new Error('Faltan credenciales de Google Service Account para Drive API');
    }

    return new JWT({
        email,
        key,
        scopes: ['https://www.googleapis.com/auth/drive']
    });
}

async function uploadViaServiceAccount({ fileName, jsonContent, folderId }) {
    const auth = getDriveAuthClient();
    const boundary = `bajas_cold_${Date.now()}`;
    const metadata = JSON.stringify({
        name: fileName,
        parents: [folderId],
        mimeType: 'application/json'
    });

    const body = [
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        metadata,
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        jsonContent,
        `--${boundary}--`,
        ''
    ].join('\r\n');

    const res = await auth.request({
        url: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,size,webViewLink',
        method: 'POST',
        headers: {
            'Content-Type': `multipart/related; boundary=${boundary}`
        },
        data: body
    });

    return { driver: 'sa', ...res.data };
}

async function uploadViaGdriveCli({ fileName, jsonContent, folderId }) {
    const tmpFile = path.join(os.tmpdir(), fileName);
    fs.writeFileSync(tmpFile, jsonContent, 'utf8');
    try {
        const env = { ...process.env };
        if (!env.AGY_ACCOUNT && process.env.GDRIVE_ACCOUNT) {
            env.AGY_ACCOUNT = process.env.GDRIVE_ACCOUNT;
        }
        const { stdout, stderr } = await execFileAsync(
            'gdrive',
            ['mutate', 'upload', tmpFile, '--parent', folderId],
            { env, timeout: 60000 }
        );
        const out = `${stdout || ''}\n${stderr || ''}`.trim();
        const idMatch = out.match(/([a-zA-Z0-9_-]{20,})/);
        if (!idMatch) {
            throw new Error(`gdrive upload no devolvió fileId reconocible: ${out}`);
        }
        return {
            driver: 'gdrive',
            id: idMatch[1],
            name: fileName,
            size: String(Buffer.byteLength(jsonContent, 'utf8')),
            raw: out
        };
    } finally {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
}

async function uploadJsonToDrive({ fileName, jsonContent, folderId, driver = 'auto' }) {
    if (driver === 'sa') {
        return uploadViaServiceAccount({ fileName, jsonContent, folderId });
    }
    if (driver === 'gdrive') {
        return uploadViaGdriveCli({ fileName, jsonContent, folderId });
    }

    try {
        return await uploadViaServiceAccount({ fileName, jsonContent, folderId });
    } catch (saErr) {
        const status = saErr?.response?.status;
        console.warn(`⚠️ [Bajas Cold Drive] Falló Service Account (${status || saErr.message}), intentando fallback gdrive CLI...`);
        return uploadViaGdriveCli({ fileName, jsonContent, folderId });
    }
}

async function exportarYWipeColdADrive({
    periodoBaja = null,
    retentionDays = 30,
    ignoreRetention = false,
    dryRun = true,
    skipWipe = false,
    driveFolderId = null,
    driver = 'auto'
} = {}) {
    const folderId = driveFolderId || process.env.DRIVE_FOLDER_ID_BAJAS_COLD || DEFAULT_DRIVE_FOLDER_ID;
    const pack = await empaquetarColdParaExport({ periodoBaja, retentionDays, ignoreRetention });

    if (pack.total_choferes === 0) {
        return {
            dryRun: Boolean(dryRun),
            nothingToExport: true,
            total_choferes: 0,
            total_diagramas: 0,
            purged: { purged_diagramas: 0, purged_choferes: 0 }
        };
    }

    const hoyIso = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const periodoTag = periodoBaja || `ret${retentionDays}d`;
    const fileName = `bajas_choferes_cold_${periodoTag}_${hoyIso}.json`;

    if (dryRun) {
        return {
            dryRun: true,
            fileName,
            folderId,
            total_choferes: pack.total_choferes,
            total_diagramas: pack.total_diagramas,
            bytes: Buffer.byteLength(pack.jsonContent, 'utf8'),
            sha256: pack.sha256,
            choferIds: pack.choferIds
        };
    }

    const driveResult = await uploadJsonToDrive({
        fileName,
        jsonContent: pack.jsonContent,
        folderId,
        driver
    });

    if (!driveResult?.id || Number(driveResult.size || 1) <= 0) {
        throw new Error(`Subida a Drive incompleta: ${JSON.stringify(driveResult)}`);
    }

    let purged = { purged_diagramas: 0, purged_choferes: 0 };
    if (!skipWipe) {
        const { rows } = await db.query(
            `SELECT * FROM public.fn_purgar_choferes_cold_por_ids($1::uuid[])`,
            [pack.choferIds]
        );
        purged = rows[0] || purged;
    }

    return {
        dryRun: false,
        skipWipe: Boolean(skipWipe),
        fileName,
        folderId,
        total_choferes: pack.total_choferes,
        total_diagramas: pack.total_diagramas,
        sha256: pack.sha256,
        driveResult,
        purged
    };
}

function createBajasColdRouter() {
    const router = express.Router();

    router.get('/preview', async (req, res) => {
        try {
            const { prevTab, currTab } = req.query;
            const result = await detectarBajasPorDiffTabs({ prevTab, currTab });
            return res.json({ success: true, ...result });
        } catch (err) {
            return res.status(500).json({ success: false, error: err.message });
        }
    });

    router.post('/archivar', requireOperatorAuth, async (req, res) => {
        try {
            const dryRun = req.query.dryRun !== 'false' && req.body?.dryRun !== false;
            const { prevTab, currTab, periodoBaja, motivo } = { ...req.query, ...req.body };
            const result = await archivarBajasDetectadas({ dryRun, prevTab, currTab, periodoBaja, motivo });
            return res.json({ success: true, ...result });
        } catch (err) {
            return res.status(500).json({ success: false, error: err.message });
        }
    });

    router.post('/export-wipe', requireOperatorAuth, async (req, res) => {
        try {
            const dryRun = req.query.dryRun !== 'false' && req.body?.dryRun !== false;
            const skipWipe = req.query.skipWipe === 'true' || req.body?.skipWipe === true;
            const ignoreRetention = req.query.ignoreRetention === 'true' || req.body?.ignoreRetention === true;
            const periodoBaja = req.query.periodo || req.body?.periodo || null;
            const retentionDays = Number(req.query.retentionDays || req.body?.retentionDays || process.env.BAJAS_COLD_RETENTION_DAYS || 30);
            const driver = req.query.driver || req.body?.driver || 'auto';

            const result = await exportarYWipeColdADrive({
                periodoBaja,
                retentionDays,
                ignoreRetention,
                dryRun,
                skipWipe,
                driver
            });
            return res.json({ success: true, ...result });
        } catch (err) {
            return res.status(500).json({ success: false, error: err.message });
        }
    });

    return router;
}

let bajasColdTimer = null;
let bajasColdBootTimer = null;

function iniciarAutomatizacionBajasCold(intervalMs = 24 * 60 * 60 * 1000) {
    if (process.env.ENABLE_BAJAS_COLD_AUTOMATION === 'false') {
        console.log('🧊 [Bajas Cold] Automatización deshabilitada por ENABLE_BAJAS_COLD_AUTOMATION=false.');
        return null;
    }

    if (bajasColdTimer) clearInterval(bajasColdTimer);
    if (bajasColdBootTimer) clearTimeout(bajasColdBootTimer);

    const detectionDay = Number(process.env.BAJAS_COLD_DETECTION_DAY || 5);
    const retentionDays = Number(process.env.BAJAS_COLD_RETENTION_DAYS || 30);

    const runCycle = async () => {
        if (!db.isConfigured()) return;
        try {
            const { diaMes } = resolvePrevAndCurrTabs();
            if (diaMes >= detectionDay) {
                const archRes = await archivarBajasDetectadas({ dryRun: false });
                if (archRes.archived?.archived_choferes > 0) {
                    console.log(`🧊 [Bajas Cold] Archivados ${archRes.archived.archived_choferes} choferes (${archRes.archived.archived_diagramas} diagramas) por diff ${archRes.prevTab} vs ${archRes.currTab}.`);
                }
            }

            const wipeRes = await exportarYWipeColdADrive({
                retentionDays,
                ignoreRetention: false,
                dryRun: false,
                skipWipe: false,
                driver: 'sa'
            });
            if (!wipeRes.nothingToExport) {
                console.log(`☁️ [Bajas Cold Drive] Exportados ${wipeRes.total_choferes} choferes a Drive (${wipeRes.driveResult?.id}) y purgados ${wipeRes.purged?.purged_choferes} registros.`);
            }
        } catch (err) {
            console.warn('⚠️ [Bajas Cold] Error en ciclo automático:', err.message);
        }
    };

    bajasColdBootTimer = setTimeout(runCycle, 90 * 1000);
    if (bajasColdBootTimer.unref) bajasColdBootTimer.unref();

    bajasColdTimer = setInterval(runCycle, intervalMs);
    if (bajasColdTimer.unref) bajasColdTimer.unref();

    console.log(`🧊 [Bajas Cold] Automatización activa (día >= ${detectionDay} | retención Drive+Wipe: ${retentionDays}d).`);
    return bajasColdTimer;
}

module.exports = {
    detectarBajasPorDiffTabs,
    archivarBajasDetectadas,
    empaquetarColdParaExport,
    exportarYWipeColdADrive,
    createBajasColdRouter,
    iniciarAutomatizacionBajasCold
};
