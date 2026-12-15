#!/usr/bin/env node
/**
 * scripts/reconciliar_diagramas_sheets_eor.js
 *
 * Herramienta determinística del Flujo Agéntico de Reconciliación (Google Sheets <-> Supabase EOR).
 * Utiliza la Google Service Account del proyecto ("gs account") y el pool PostgreSQL directo.
 *
 * Modos:
 *   --dry-run (defecto)   Solo lectura: detecta inconsistencias y genera diagnóstico.
 *   --apply               Aplica correcciones seguras (politica SHEETS_AUTORITATIVO) con actualizado_por = NULL
 *                         y verifica post-condición en vistas/tablas de Supabase.
 *   --force               Incluye filas con error previo en eor_sync_queue (mantiene bloqueo ante PENDIENTE/EN_PROCESO).
 *   --forensic            Agrega metadata/revisiones de Google Drive, historial completo de eor_sync_queue,
 *                         cruce con choferes_km_mensual y validación de continuidad entre meses consecutivos.
 *   --meses=Nov-26,Dic-26 Pestañas específicas a auditar (defecto: mes anterior + mes actual AR).
 *   --mes=Nov-26          Pestaña única.
 *   --all-year=2026       Todas las pestañas mensuales del año indicado.
 *   --chofer=ADASME       Filtra por nombre parcial, legajo o UUID.
 *   --json                Salida estructurada en JSON (para consumo por agentes / workflows).
 */

const path = require('path');
const { createRequire } = require('module');

const repoRoot = path.resolve(__dirname, '..');
const nodeBackendDir = path.join(repoRoot, 'services', 'master-service', 'node_backend');
const backendRequire = createRequire(path.join(nodeBackendDir, 'package.json'));

backendRequire('dotenv').config({ path: path.join(nodeBackendDir, '.env') });

const db = require(path.join(nodeBackendDir, 'utils', 'db'));
const shared = require(path.join(nodeBackendDir, 'utils', 'shared'));
const sheetsConfig = require(path.join(nodeBackendDir, 'utils', 'sheetsConfig'));
const diagramasSync = require(path.join(nodeBackendDir, 'routes', 'diagramasSync'));
const { executeSync } = require(path.join(nodeBackendDir, 'routes', 'syncQueue'));

function parseArgs(argv) {
    const opts = {
        apply: argv.includes('--apply'),
        dryRun: !argv.includes('--apply') || argv.includes('--dry-run'),
        force: argv.includes('--force'),
        forensic: argv.includes('--forensic'),
        json: argv.includes('--json'),
        chofer: null,
        allYear: null,
        meses: []
    };

    for (const arg of argv) {
        if (arg.startsWith('--meses=')) {
            opts.meses = arg.slice(8).split(',').map(s => s.trim()).filter(Boolean);
        } else if (arg.startsWith('--mes=')) {
            const m = arg.slice(6).trim();
            if (m) opts.meses = [m];
        } else if (arg.startsWith('--all-year=')) {
            opts.allYear = parseInt(arg.slice(11).trim(), 10) || null;
        } else if (arg.startsWith('--chofer=')) {
            opts.chofer = arg.slice(9).trim() || null;
        }
    }

    if (opts.apply && !argv.includes('--dry-run')) {
        opts.dryRun = false;
    }
    return opts;
}

function getDefaultTabs() {
    const hoyAr = shared.getFechaArgentina();
    const cur = new Date(hoyAr.getFullYear(), hoyAr.getMonth(), 1);
    const prev = new Date(hoyAr.getFullYear(), hoyAr.getMonth() - 1, 1);
    return [
        `${shared.mesesAbrev[prev.getMonth()]}-${String(prev.getFullYear()).slice(-2)}`,
        `${shared.mesesAbrev[cur.getMonth()]}-${String(cur.getFullYear()).slice(-2)}`
    ];
}

async function resolveAllYearTabs(anio) {
    const sid = sheetsConfig.getDiagramasSpreadsheetId({ anio }) || shared.ID_SPREADSHEET_DIAGRAMAS;
    const auth = shared.getGoogleJwtClient(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const meta = await auth.request({
        url: `https://sheets.googleapis.com/v4/spreadsheets/${sid}?fields=sheets.properties.title`
    });
    const yy = String(anio).slice(-2);
    const tabs = (meta.data?.sheets || [])
        .map(s => s.properties?.title)
        .filter(Boolean)
        .filter(t => {
            const p = sheetsConfig.parseDiagramaMesTab(t);
            return p && p.anio === anio && t.trim().endsWith(`-${yy}`);
        });
    tabs.sort((a, b) => (sheetsConfig.parseDiagramaMesTab(a)?.mesNumero || 0) - (sheetsConfig.parseDiagramaMesTab(b)?.mesNumero || 0));
    return tabs;
}

async function fetchDriveForensics(spreadsheetIds) {
    const out = {};
    const auth = shared.getGoogleJwtClient([
        'https://www.googleapis.com/auth/drive.readonly'
    ], { optional: true });
    if (!auth) return out;

    for (const sid of spreadsheetIds) {
        try {
            const [fileRes, revRes] = await Promise.all([
                auth.request({
                    url: `https://www.googleapis.com/drive/v3/files/${sid}?fields=id,name,modifiedTime,lastModifyingUser,version`
                }),
                auth.request({
                    url: `https://www.googleapis.com/drive/v3/files/${sid}/revisions?fields=revisions(id,modifiedTime,lastModifyingUser)&pageSize=20`
                })
            ]);
            out[sid] = {
                name: fileRes.data?.name,
                modifiedTime: fileRes.data?.modifiedTime,
                lastModifyingUser: fileRes.data?.lastModifyingUser?.emailAddress || fileRes.data?.lastModifyingUser?.displayName || null,
                version: fileRes.data?.version,
                survivingRevisions: (revRes.data?.revisions || []).map(r => ({
                    id: r.id,
                    modifiedTime: r.modifiedTime,
                    user: r.lastModifyingUser?.emailAddress || r.lastModifyingUser?.displayName || null
                }))
            };
        } catch (err) {
            out[sid] = { error: err.message };
        }
    }
    return out;
}

async function enrichForensicsForDiffs(report) {
    const choferIds = Array.from(new Set(report.diferencias.map(d => d.chofer_id)));
    if (choferIds.length === 0) return;

    const [kmRes, queueHistRes, nextMonthRes] = await Promise.all([
        db.query(`
            SELECT chofer_id, dias_km
            FROM public.choferes_km_mensual
            WHERE anio = $1 AND mes_numero = $2 AND chofer_id = ANY($3::uuid[])
        `, [report.anio, report.mes_numero, choferIds]),
        db.query(`
            SELECT id, chofer_id, destino_sheet, estado_sync, usuario, creado_el, sincronizado_el, error_detalle
            FROM public.eor_sync_queue
            WHERE entidad = 'DIAGRAMA' AND chofer_id = ANY($1::uuid[])
            ORDER BY creado_el DESC
            LIMIT 100
        `, [choferIds]),
        db.query(`
            SELECT chofer_id, mes_tab, tira_dias
            FROM public.diagramas
            WHERE chofer_id = ANY($1::uuid[])
              AND (anio * 12 + mes_numero) = ($2 * 12 + $3 + 1)
        `, [choferIds, report.anio, report.mes_numero])
    ]);

    const kmByChofer = new Map(kmRes.rows.map(r => [r.chofer_id, r.dias_km || {}]));
    const qHistByChofer = new Map();
    for (const q of queueHistRes.rows) {
        if (!qHistByChofer.has(q.chofer_id)) qHistByChofer.set(q.chofer_id, []);
        if (qHistByChofer.get(q.chofer_id).length < 10) qHistByChofer.get(q.chofer_id).push(q);
    }
    const nextMonthByChofer = new Map(nextMonthRes.rows.map(r => [r.chofer_id, r]));

    for (const diff of report.diferencias) {
        const kmMap = kmByChofer.get(diff.chofer_id) || {};
        diff.dias_divergentes = diff.dias_divergentes.map(dd => {
            const kmInfo = kmMap[dd.fecha];
            return {
                ...dd,
                km_registrado: kmInfo ? Number(kmInfo.km || 0) : 0,
                n_ute_km: kmInfo?.n_ute || null,
                hr_km: kmInfo?.hr || null
            };
        });

        diff.historial_cola_reciente = qHistByChofer.get(diff.chofer_id) || [];

        const nextM = nextMonthByChofer.get(diff.chofer_id);
        if (nextM && nextM.tira_dias) {
            const nextDay1Raw = String(nextM.tira_dias.split(',')[0] || '').trim();
            const nextDay1Num = parseInt(diagramasSync.getBaseState(nextDay1Raw), 10);
            const lastSheetRaw = String((diff.tira_sheets || '').split(',').pop() || '').trim();
            const lastSheetNum = parseInt(diagramasSync.getBaseState(lastSheetRaw), 10);
            const lastDbRaw = String((diff.tira_db || '').split(',').pop() || '').trim();
            const lastDbNum = parseInt(diagramasSync.getBaseState(lastDbRaw), 10);

            if (!isNaN(nextDay1Num) && nextDay1Num > 1) {
                diff.continuidad_mes_siguiente = {
                    mes_siguiente: nextM.mes_tab,
                    dia_1_siguiente: nextDay1Raw,
                    ultimo_dia_sheets: lastSheetRaw,
                    ultimo_dia_db: lastDbRaw,
                    sheets_continuo: !isNaN(lastSheetNum) && lastSheetNum === nextDay1Num - 1,
                    db_continuo: !isNaN(lastDbNum) && lastDbNum === nextDay1Num - 1
                };
            }
        }
    }
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (!db.isConfigured()) {
        throw new Error('DATABASE_URL no está configurada en services/master-service/node_backend/.env');
    }

    const creds = shared.resolveGoogleServiceAccountCredentials();
    const tabs = opts.allYear
        ? await resolveAllYearTabs(opts.allYear)
        : (opts.meses.length > 0 ? opts.meses : getDefaultTabs());

    const reportes = [];
    const spreadsheetIds = new Set();

    // Fase 1: Si vamos a aplicar cambios, drenar primero eor_sync_queue PENDIENTE para evitar colisión Front->DB->Sheets
    let drainedQueue = null;
    if (!opts.dryRun) {
        const pendingRes = await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.eor_sync_queue WHERE entidad = 'DIAGRAMA' AND estado_sync = 'PENDIENTE'`
        );
        if ((pendingRes.rows[0]?.cnt || 0) > 0) {
            drainedQueue = await executeSync({ batchLimit: 50, dryRun: false });
        }
    }

    // Fase 2: Auditoría read-only usando lógica canónica compartida de diagramasSync
    for (const tab of tabs) {
        const evalRes = await diagramasSync.evaluarPlanillaDiagramasVsDb({
            mesTab: tab,
            choferFilter: opts.chofer,
            forceOverwrite: false
        });
        if (evalRes.spreadsheet_id) spreadsheetIds.add(evalRes.spreadsheet_id);

        if (opts.forensic && !evalRes.emptySheet && evalRes.diferencias?.length > 0) {
            await enrichForensicsForDiffs(evalRes);
        }

        let aplicados = 0;
        let omitidosPolitica = 0;
        let postVerificacion = null;

        // Fase 3: Remediación quirúrgica bajo matriz de decisión Anti-Race
        if (!opts.dryRun && !evalRes.emptySheet && evalRes.diferencias?.length > 0) {
            const eligibleIds = new Set(
                evalRes.diferencias
                    .filter(d => d.politica_resolucion === 'SHEETS_AUTORITATIVO' || (opts.force && d.politica_resolucion === 'REVISAR_ERROR_COLA'))
                    .map(d => d.chofer_id)
            );
            omitidosPolitica = evalRes.diferencias.length - eligibleIds.size;
            const batchToApply = (evalRes.deltaBatch || []).filter(item => eligibleIds.has(item.chofer_id));

            if (batchToApply.length > 0) {
                aplicados = await diagramasSync.aplicarBatchDiagramasDb(batchToApply, evalRes.mes_tab);
                const postRes = await diagramasSync.evaluarPlanillaDiagramasVsDb({
                    mesTab: tab,
                    choferFilter: opts.chofer,
                    forceOverwrite: false
                });
                postVerificacion = {
                    diferencias_restantes: postRes.total_diferencias || 0,
                    identicos: postRes.identicos || 0
                };
            }
        }

        const { deltaBatch, ...cleanReport } = evalRes;
        reportes.push({
            ...cleanReport,
            aplicados_en_db: aplicados,
            omitidos_por_politica: omitidosPolitica,
            post_verificacion: postVerificacion
        });
    }

    const driveForensics = opts.forensic ? await fetchDriveForensics(Array.from(spreadsheetIds)) : null;

    const summary = {
        timestamp: new Date().toISOString(),
        modo: opts.dryRun ? 'DRY_RUN' : (opts.force ? 'APPLY_FORCE' : 'APPLY_SAFE'),
        gs_account: creds ? creds.email : null,
        filtro_chofer: opts.chofer,
        tabs_evaluadas: tabs,
        cola_drenada_previa: drainedQueue,
        drive_forensics: driveForensics,
        reportes
    };

    if (opts.json) {
        console.log(JSON.stringify(summary, null, 2));
    } else {
        console.log('========================================================================');
        console.log(`🤖 RECONCILIADOR AGÉNTICO DIAGRAMAS (Sheets <-> Supabase EOR)`);
        console.log(`   Modo: ${summary.modo} | GS Account: ${summary.gs_account || 'N/A'}`);
        console.log(`   Pestañas: ${tabs.join(', ')}${opts.chofer ? ` | Filtro: ${opts.chofer}` : ''}`);
        console.log('========================================================================');
        for (const r of reportes) {
            console.log(`\n📅 [${r.mes_tab}] Evaluados: ${r.total_evaluados} | Idénticos: ${r.identicos} | Diferencias: ${r.total_diferencias} | Aplicados: ${r.aplicados_en_db}`);
            for (const d of (r.diferencias || [])) {
                console.log(`   • Fila ${d.fila_sheet} | ${d.nombre} (Legajo ${d.legajo || '-'}) | ${d.tipo_discrepancia} | Política: ${d.politica_resolucion}`);
                console.log(`     DB actualizado_el: ${d.db_actualizado_el || 'N/A'} (por: ${d.db_actualizado_por || 'SYNC'})`);
                console.log(`     Días divergentes (${d.dias_divergentes.length}): ${d.dias_divergentes.map(x => `${x.fecha}[DB:${x.db}->Sheet:${x.sheets}${x.km_registrado !== undefined ? `|KM:${x.km_registrado}` : ''}]`).join(', ')}`);
                if (d.continuidad_mes_siguiente) {
                    const c = d.continuidad_mes_siguiente;
                    console.log(`     Continuidad -> ${c.mes_siguiente} día 1=${c.dia_1_siguiente} | Sheet fin=${c.ultimo_dia_sheets} (${c.sheets_continuo ? 'OK' : 'SALTO'}) | DB fin=${c.ultimo_dia_db} (${c.db_continuo ? 'OK' : 'SALTO'})`);
                }
            }
            if (r.post_verificacion) {
                console.log(`   ✅ Post-verificación [${r.mes_tab}]: ${r.post_verificacion.diferencias_restantes} diferencias restantes.`);
            }
        }
        if (driveForensics) {
            console.log('\n📁 Forensics Google Drive:');
            for (const [sid, info] of Object.entries(driveForensics)) {
                console.log(`   • ${sid} (${info.name || 'N/A'}): lastMod=${info.modifiedTime} por ${info.lastModifyingUser} | revisiones=${info.survivingRevisions?.length || 0}`);
            }
        }
    }

    await db.pool.end();
}

main().catch(err => {
    console.error('❌ Error fatal en reconciliador:', err.message);
    process.exit(1);
});
