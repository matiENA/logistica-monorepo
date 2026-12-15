/**
 * routes/diagramasSync.js - Partición 5: Días Diagrama (Sincronizador Autónomo)
 * 
 * Extrae la matriz mensual de turnos y estados diarios desde Google Sheets (cabecera en fila 5,
 * choferes desde fila 6), mapea estados (trabajados, francos, vacaciones, ausencias),
 * ejecuta Diffing O(1) contra Supabase y realiza un UPSERT masivo atómico en public.diagramas.
 */

const express = require('express');
const db = require('../utils/db');
const reactivityHub = require('../utils/reactivityHub');
const { requireSyncTokenIfConfigured } = require('../middleware/requireAuth');
const { 
    fetchRango, 
    getTabName, 
    ID_SPREADSHEET_DIAGRAMAS, 
    getFechaArgentina,
    mesesAbrev,
    serviceAccountAuth
} = require('../utils/shared');
const {
    getSheetConfig,
    getDiagramasSpreadsheetId,
    getDiagramasSpreadsheetsMap,
    parseDiagramaMesTab
} = require('../utils/sheetsConfig');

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

function getBaseState(val) {
    if (val === undefined || val === null) return '';
    const str = String(val).trim().toUpperCase();
    if (str.includes('+')) return str.split('+')[0].trim();
    return str;
}

function contabilizarDias(diasMap) {
    let trabajados = 0, francos = 0, vacaciones = 0, ausencias = 0, inactivos = 0;
    const desglose = { enfermedad: 0, art: 0, indisposicion: 0, suspension: 0, ausencia: 0, permiso: 0, otros: 0 };
    const entries = Object.entries(diasMap || {});
    for (const [, val] of entries) {
        if (!val || val === '-' || val === '0' || val === 'NULL' || val === 'UNDEFINED' || val === '') {
            inactivos++;
            continue;
        }
        const base = getBaseState(val);
        if ((!isNaN(base) && base !== '') || base === 'O' || base === 'OPERATIVO') {
            trabajados++;
        } else if (['F', 'FSF', 'FRANCO', 'RPT'].includes(base)) {
            francos++;
        } else if (['V', 'VSF', 'VACACIONES'].includes(base)) {
            vacaciones++;
        } else if (['E', 'ART', 'IND', 'IIND', 'A', 'S', 'P', 'MED', 'SUSP', 'LIC'].some(k => base.includes(k))) {
            ausencias++;
            if (base === 'E' || base.startsWith('MED')) desglose.enfermedad++;
            else if (base === 'ART') desglose.art++;
            else if (base.startsWith('IND')) desglose.indisposicion++;
            else if (base === 'S' || base.startsWith('SUSP')) desglose.suspension++;
            else if (base === 'A') desglose.ausencia++;
            else if (base === 'P') desglose.permiso++;
            else desglose.otros++;
        } else {
            desglose.otros++;
        }
    }
    return { total_evaluados: entries.length, trabajados, francos, vacaciones, ausencias, inactivos, desglose };
}

const blacklist = new Set([
    'APELLIDO Y NOMBRE', 'PERSONAL ACTIVO', 'LEGAJO', 'CUENTA', 'SERVICIO', 
    'DIAGRAMA', 'TOTAL', 'CHOFER', 'NOMBRE', 'FECHA', 'PASIVO EN BASE', 'PASIVO', 'NOMENCLATURAS'
]);

/**
 * Resuelve pestaña, mes, año y spreadsheetId para un mesTab dado (o el mes actual AR).
 */
async function resolveTargetMesDiagrama(mesTabParam = null, anioParam = null) {
    const hoyAr = getFechaArgentina();
    const parsedParam = mesTabParam ? parseDiagramaMesTab(mesTabParam) : null;
    const anioObjetivo = anioParam ? parseInt(anioParam, 10) : (parsedParam ? parsedParam.anio : hoyAr.getFullYear());
    const spreadsheetId = getDiagramasSpreadsheetId({ mesTab: mesTabParam, anio: anioObjetivo, dateObj: hoyAr }) || ID_SPREADSHEET_DIAGRAMAS;
    const yyTarget = String(anioObjetivo).slice(-2);
    const defaultTab = `${mesesAbrev[hoyAr.getMonth()]}-${yyTarget}`;
    const mesTab = mesTabParam || await getTabName(spreadsheetId, defaultTab, defaultTab);

    const parsedTab = parseDiagramaMesTab(mesTab);
    const mesNumero = parsedTab ? parsedTab.mesNumero : (hoyAr.getMonth() + 1);
    const anio = anioParam
        ? parseInt(anioParam, 10)
        : (parsedTab ? parsedTab.anio : hoyAr.getFullYear());
    const maxDays = new Date(anio, mesNumero, 0).getDate();
    return { spreadsheetId, mesTab, anio, mesNumero, mesStr: String(mesNumero).padStart(2, '0'), maxDays };
}

/**
 * Pipeline compartido de lectura Sheets <-> PostgreSQL para diffing y auditoría (0 escrituras).
 */
async function evaluarPlanillaDiagramasVsDb({ mesTab: mesTabParam = null, anio: anioParam = null, choferFilter = null, forceOverwrite = false } = {}) {
    const target = await resolveTargetMesDiagrama(mesTabParam, anioParam);
    const { spreadsheetId, mesTab, anio, mesNumero, mesStr, maxDays } = target;

    if (!db.isConfigured()) {
        return { success: false, error: 'DB not configured', ...target };
    }

    const pgDataRes = await db.query(`
        SELECT
          (SELECT COALESCE(json_agg(json_build_object(
              'chofer_id', chofer_id,
              'mes_tab', mes_tab,
              'mes_numero', mes_numero,
              'anio', anio,
              'diagrama_tipo', diagrama_tipo,
              'tira_dias', tira_dias,
              'contabilizador', contabilizador,
              'actualizado_el', actualizado_el,
              'actualizado_por', actualizado_por
            )), '[]'::json)
           FROM public.diagramas
           WHERE anio = $1 AND (mes_tab = $2 OR mes_numero = $3)) AS preexistentes,
          (SELECT COALESCE(json_agg(json_build_object(
              'id', id,
              'nombre', UPPER(TRIM(nombre)),
              'legajo', legajo
            )), '[]'::json)
           FROM public.choferes WHERE nombre IS NOT NULL) AS choferes,
          (SELECT COALESCE(json_agg(json_build_object(
              'id', id,
              'chofer_id', chofer_id,
              'chofer_nombre', chofer_nombre,
              'estado_sync', estado_sync,
              'usuario', usuario,
              'creado_el', creado_el,
              'sincronizado_el', sincronizado_el,
              'error_detalle', error_detalle
            )), '[]'::json)
           FROM public.eor_sync_queue
           WHERE entidad = 'DIAGRAMA'
             AND UPPER(COALESCE(destino_sheet, '')) = UPPER($2)
             AND (
               estado_sync IN ('PENDIENTE', 'EN_PROCESO', 'ERROR')
               OR (estado_sync = 'COMPLETADO' AND COALESCE(sincronizado_el, creado_el) > NOW() - INTERVAL '90 seconds')
             )) AS cola_relevante;
    `, [anio, mesTab, mesNumero]);

    const dbPreexistentes = pgDataRes.rows[0]?.preexistentes || [];
    const dbChoferes = pgDataRes.rows[0]?.choferes || [];
    const colaRelevante = pgDataRes.rows[0]?.cola_relevante || [];

    const diagDbMap = new Map();
    for (const d of dbPreexistentes) {
        if (d && d.chofer_id && (d.mes_tab === mesTab || d.mes_numero === mesNumero)) {
            diagDbMap.set(d.chofer_id, d);
        }
    }

    const choferesMap = new Map();
    for (const c of dbChoferes) {
        if (c.nombre) choferesMap.set('NOM:' + normText(c.nombre), c.id);
        if (c.legajo && c.legajo !== 'null') choferesMap.set('LEG:' + c.legajo, c.id);
    }

    const queueByChofer = new Map();
    for (const q of colaRelevante) {
        if (!q.chofer_id) continue;
        if (!queueByChofer.has(q.chofer_id)) queueByChofer.set(q.chofer_id, []);
        queueByChofer.get(q.chofer_id).push(q);
    }

    const rawRows = await fetchRango(spreadsheetId, `'${mesTab}'!A5:AN500`);
    if (!rawRows || rawRows.length < 2) {
        return {
            success: true,
            emptySheet: true,
            spreadsheet_id: spreadsheetId,
            anio,
            mes_numero: mesNumero,
            mes_tab: mesTab,
            total_evaluados: 0,
            identicos: 0,
            nuevos: 0,
            modificados: 0,
            omitidos_protegidos: 0,
            diferencias: [],
            deltaBatch: []
        };
    }

    const headers = rawRows[0];
    const mesTabLower = mesTab.toLowerCase();
    const normFilter = choferFilter ? normText(choferFilter) : '';
    const deltaBatchMap = new Map();
    const diferencias = [];
    let totalEvaluados = 0;
    let identicos = 0;
    let nuevos = 0;
    let modificados = 0;
    let omitidosProtegidos = 0;

    for (let i = 1; i < rawRows.length; i++) {
        const row = rawRows[i];
        const obj = {};
        headers.forEach((h, hIdx) => {
            if (h) obj[h] = row[hIdx] !== undefined ? row[hIdx] : '';
            else obj[`col_${hIdx + 1}`] = row[hIdx] !== undefined ? row[hIdx] : '';
        });

        const rawLegajo = String(obj.col_1 ?? obj.LEGAJO ?? obj.legajo ?? obj['0'] ?? '').trim();
        const rawNombre = String(obj['APELLIDO Y NOMBRE'] ?? obj.col_2 ?? obj.nombre ?? obj['1'] ?? obj[mesTabLower] ?? '').trim().toUpperCase();
        const rawDiag = String(obj.DIAGRAMA ?? obj.col_4 ?? obj.diagrama ?? obj['3'] ?? '').trim().toUpperCase();

        const cleanNombre = rawNombre.replace(/\.+$/, '').trim();
        if (!cleanNombre || cleanNombre.length < 3 || /^\d+$/.test(cleanNombre) || blacklist.has(cleanNombre)) continue;
        if (/^[A-Z]{3}-\d{2}$/i.test(cleanNombre) || cleanNombre.startsWith('%')) continue;
        if (cleanNombre.startsWith('TOTAL') || cleanNombre.startsWith('PERSONAL ') || cleanNombre.startsWith('PASIVO ') ||
            ['FRANCO', 'FRANCOS', 'DIAS', 'NOMENCLATURAS'].includes(cleanNombre)) continue;

        if (normFilter && !normText(cleanNombre).includes(normFilter) && rawLegajo !== String(choferFilter).trim()) {
            continue;
        }

        // PRIORIDAD AL NOMBRE NORMALIZADO (Evita colisiones de legajo en la planilla)
        const choferId = choferesMap.get('NOM:' + normText(cleanNombre)) ||
            (rawLegajo && rawLegajo !== '-' && rawLegajo !== 'null' ? choferesMap.get('LEG:' + rawLegajo) : null);
        if (!choferId) continue;

        const qItems = queueByChofer.get(choferId) || [];
        const hasBlockingQueue = qItems.some(q => q.estado_sync === 'PENDIENTE' || q.estado_sync === 'EN_PROCESO' || q.estado_sync === 'COMPLETADO');
        const hasQueueError = qItems.some(q => q.estado_sync === 'ERROR');

        totalEvaluados++;

        const dayEntries = [];
        const dayFound = new Set();
        for (const k of Object.keys(obj)) {
            const trimmedKey = k.trim();
            const m = trimmedKey.match(/^(\d+)[\/\-](\d+)$/);
            if (m) {
                const dNum = parseInt(m[1], 10);
                const moNum = parseInt(m[2], 10);
                if (moNum === mesNumero && dNum >= 1 && dNum <= maxDays && !dayFound.has(dNum)) {
                    dayEntries.push({ key: k, dayNum: dNum });
                    dayFound.add(dNum);
                }
            } else {
                const mNumCol = trimmedKey.match(/^([1-9]|[12]\d|3[01])$/);
                if (mNumCol) {
                    const dNum = parseInt(mNumCol[1], 10);
                    if (dNum >= 1 && dNum <= maxDays && !dayFound.has(dNum)) {
                        dayEntries.push({ key: k, dayNum: dNum });
                        dayFound.add(dNum);
                    }
                }
            }
        }
        dayEntries.sort((a, b) => a.dayNum - b.dayNum);

        const diasMap = {};
        const tiraArr = [];
        for (const d of dayEntries) {
            const val = (obj[d.key] !== undefined && obj[d.key] !== null && String(obj[d.key]).trim() !== '') ? String(obj[d.key]).trim().toUpperCase() : '-';
            const cleanVal = val === '' ? '-' : val;
            const isoDate = `${anio}-${mesStr}-${String(d.dayNum).padStart(2, '0')}`;
            diasMap[isoDate] = cleanVal;
            tiraArr.push(cleanVal);
        }

        const tiraDias = tiraArr.join(',');
        const contabilizador = contabilizarDias(diasMap);
        const ex = diagDbMap.get(choferId);
        const isDifferent = !ex || ex.tira_dias !== tiraDias;

        if (isDifferent) {
            const diasDbArr = ex?.tira_dias ? String(ex.tira_dias).split(',') : [];
            const diasDivergentes = [];
            for (let dIdx = 0; dIdx < tiraArr.length; dIdx++) {
                const vSheet = tiraArr[dIdx] || '-';
                const vDb = diasDbArr[dIdx] || '-';
                if (vSheet !== vDb) {
                    diasDivergentes.push({
                        dia: dIdx + 1,
                        fecha: `${anio}-${mesStr}-${String(dIdx + 1).padStart(2, '0')}`,
                        sheets: vSheet,
                        db: vDb
                    });
                }
            }

            diferencias.push({
                fila_sheet: i + 5,
                chofer_id: choferId,
                nombre: cleanNombre,
                legajo: rawLegajo || null,
                diagrama_tipo: (rawDiag && rawDiag !== '-') ? rawDiag : (ex?.diagrama_tipo || null),
                tipo_discrepancia: !ex ? 'FALTA_EN_DB' : 'TIRA_DIVERGENTE',
                politica_resolucion: hasBlockingQueue ? 'BLOQUEADO_COLA_PENDIENTE' : (hasQueueError ? 'REVISAR_ERROR_COLA' : 'SHEETS_AUTORITATIVO'),
                db_actualizado_el: ex?.actualizado_el || null,
                db_actualizado_por: ex?.actualizado_por || null,
                cola_items: qItems,
                dias_divergentes: diasDivergentes,
                tira_db: ex?.tira_dias || null,
                tira_sheets: tiraDias,
                dias_sheets: diasMap,
                contabilizador_sheets: contabilizador
            });
        }

        // Escudo Anti-Race para deltaBatch (no sobrescribir si hay edición reciente/en vuelo)
        if (!forceOverwrite && hasBlockingQueue) {
            omitidosProtegidos++;
            continue;
        }

        if (forceOverwrite || isDifferent) {
            if (!ex) nuevos++;
            else modificados++;
            deltaBatchMap.set(choferId, {
                chofer_id: choferId,
                diagrama_tipo: (rawDiag && rawDiag !== '-') ? rawDiag : null,
                mes_tab: mesTab,
                anio,
                mes_numero: mesNumero,
                dias: diasMap,
                tira_dias: tiraDias,
                contabilizador
            });
        } else {
            identicos++;
        }
    }

    return {
        success: true,
        emptySheet: false,
        spreadsheet_id: spreadsheetId,
        anio,
        mes_numero: mesNumero,
        mes_tab: mesTab,
        total_evaluados: totalEvaluados,
        identicos,
        nuevos,
        modificados,
        omitidos_protegidos: omitidosProtegidos,
        total_diferencias: diferencias.length,
        diferencias,
        deltaBatch: Array.from(deltaBatchMap.values())
    };
}

/**
 * Ejecuta el UPSERT masivo atómico en public.diagramas con actualizado_por = NULL
 * (evita que trg_sync_diagramas re-encole en eor_sync_queue).
 */
async function aplicarBatchDiagramasDb(deltaBatch = [], mesTab = null) {
    if (!Array.isArray(deltaBatch) || deltaBatch.length === 0) return 0;
    const batchJsonStr = JSON.stringify(deltaBatch).replace(/'/g, "''");
    const sqlQuery = `
      DO $$
      BEGIN
        INSERT INTO public.diagramas (
          chofer_id, diagrama_tipo, mes_tab, anio, mes_numero, dias, tira_dias, contabilizador, actualizado_el
        )
        SELECT DISTINCT ON ((x->>'chofer_id')::uuid)
          (x->>'chofer_id')::uuid,
          NULLIF(x->>'diagrama_tipo', ''),
          x->>'mes_tab',
          (x->>'anio')::int,
          (x->>'mes_numero')::int,
          (x->>'dias')::jsonb,
          x->>'tira_dias',
          (x->>'contabilizador')::jsonb,
          NOW()
        FROM jsonb_array_elements('${batchJsonStr}'::jsonb) AS x
        ON CONFLICT (chofer_id, anio, mes_numero)
        DO UPDATE SET
          diagrama_tipo = COALESCE(EXCLUDED.diagrama_tipo, public.diagramas.diagrama_tipo),
          mes_tab = EXCLUDED.mes_tab,
          dias = EXCLUDED.dias,
          tira_dias = EXCLUDED.tira_dias,
          contabilizador = EXCLUDED.contabilizador,
          actualizado_el = NOW(),
          actualizado_por = NULL;
      END $$;
    `;
    await db.query(sqlQuery);
    reactivityHub.emitInvalidation({ scope: 'diagramas', mesTab: mesTab || deltaBatch[0]?.mes_tab || null });
    return deltaBatch.length;
}

/**
 * Función central de extracción y sincronización de Partición 5
 */
async function sincronizarDiagramasDesdeSheets(cacheDatosGlobales = null, io = null, ioDash = null, mesTabParam = null, anioParam = null, forceOverwrite = false) {
    const t0 = Date.now();
    const { spreadsheetId, mesTab, anio, mesNumero, maxDays } = await resolveTargetMesDiagrama(mesTabParam, anioParam);

    console.log(`🔄 [Partición 5 Auto-Sync] Sincronizando Días Diagrama (Spreadsheet: ${spreadsheetId}, Pestaña: ${mesTab}, Mes: ${mesNumero}, Año: ${anio}, Días: ${maxDays}, Force: ${forceOverwrite})...`);

    if (!db.isConfigured()) {
        console.warn("⚠️ [Partición 5] Base de datos no configurada en db.js");
        return { success: false, error: "DB not configured" };
    }

    // 0. Prioridad Front -> DB -> Sheets: drenar ediciones pendientes en eor_sync_queue antes de leer Sheets.
    try {
        const pendingQ = await db.query(
            `SELECT COUNT(*)::int AS cnt
             FROM public.eor_sync_queue
             WHERE entidad = 'DIAGRAMA'
               AND UPPER(COALESCE(destino_sheet, '')) = UPPER($1)
               AND estado_sync = 'PENDIENTE'`,
            [mesTab]
        );
        if ((pendingQ.rows[0]?.cnt || 0) > 0) {
            const { executeSync } = require('./syncQueue');
            console.log(`⚡ [Partición 5 Anti-Race] Drenando ${pendingQ.rows[0].cnt} edición(es) pendiente(s) hacia Sheets [${mesTab}] antes de leer...`);
            await executeSync({ batchLimit: 50, dryRun: false });
        }
    } catch (qErr) {
        console.warn(`⚠️ [Partición 5 Anti-Race] Advertencia verificando cola previa:`, qErr.message);
    }

    const evalRes = await evaluarPlanillaDiagramasVsDb({ mesTab, anio, forceOverwrite });
    if (evalRes.emptySheet) {
        console.warn(`⚠️ [Partición 5] Pestaña '${mesTab}' vacía o sin datos suficientes.`);
        return { success: true, message: "Sin datos en planilla", totalEvaluados: 0, modificados: 0 };
    }

    const { deltaBatch, total_evaluados, nuevos, modificados, identicos, omitidos_protegidos } = evalRes;
    const omitidosCount = identicos + omitidos_protegidos;

    if (deltaBatch.length > 0) {
        await aplicarBatchDiagramasDb(deltaBatch, mesTab);
        console.log(`✅ [Partición 5] Upsert completado en Supabase: ${deltaBatch.length} registros (${nuevos} nuevos, ${modificados} modificados, ${omitidosCount} omitidos idénticos) en ${Date.now() - t0}ms.`);
    } else {
        console.log(`✅ [Partición 5] Sin cambios pendientes. Todos los ${omitidosCount} diagramas idénticos (Diffing O(1) Zero Egress).`);
    }

    return {
        success: true,
        spreadsheet_id: spreadsheetId,
        anio,
        mes_tab: mesTab,
        total_evaluados,
        nuevos,
        modificados,
        omitidos_identicos: omitidosCount,
        total_upsert: deltaBatch.length,
        duracion_ms: Date.now() - t0
    };
}

async function fetchSpreadsheetTitles(spreadsheetId) {
    if (!serviceAccountAuth || !spreadsheetId) return [];
    try {
        const resMeta = await serviceAccountAuth.request({
            url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties.title`
        });
        return (resMeta.data?.sheets || []).map(s => s.properties?.title).filter(Boolean);
    } catch (errMeta) {
        console.warn(`⚠️ [Partición 5] No se pudo consultar metadata de pestañas (${spreadsheetId}):`, errMeta.message);
        return [];
    }
}

/**
 * Audita diferencias entre Google Sheets y public.diagramas sin mutar la base de datos.
 */
async function auditarDiagramasContraSheets({ mesTab = null, anio = null, choferFilter = null } = {}) {
    const evalRes = await evaluarPlanillaDiagramasVsDb({ mesTab, anio, choferFilter, forceOverwrite: false });
    const { deltaBatch, emptySheet, ...report } = evalRes;
    return report;
}

let lastPrevMonthReconcileAt = 0;

/**
 * Construye la ventana multi-año de pestañas a sincronizar:
 * - Días 1..transitionDays: mes_anterior en cada ciclo (cierre caliente)
 * - Días > transitionDays: mes_anterior reconciliado en cadencia reducida (default cada 60m)
 *   para capturar ajustes tardíos de nómina/cierre sin generar ego/cuota innecesaria.
 * - Siempre: mes_actual y mes_siguiente (si existe la pestaña).
 */
function buildVentanaDiagramasTargets(hoyAr, cfg, options = {}) {
    const transitionDays = Number(cfg?.mensual?.diasTransicionLecturaDual) || 7;
    const prevReconcileMinRaw = options.prevReconcileMin ?? process.env.DIAGRAMAS_PREV_MONTH_RECONCILE_MIN ?? cfg?.anual?.diagramasReconcileAnteriorMin ?? 60;
    const prevReconcileMin = Number(prevReconcileMinRaw);
    const nowMs = options.nowMs ?? Date.now();
    const lastPrevAt = options.lastPrevMonthReconcileAt ?? lastPrevMonthReconcileAt;

    const curDate = new Date(hoyAr.getFullYear(), hoyAr.getMonth(), 1);
    const prevDate = new Date(hoyAr.getFullYear(), hoyAr.getMonth() - 1, 1);
    const nextDate = new Date(hoyAr.getFullYear(), hoyAr.getMonth() + 1, 1);

    const buildTarget = (d, required = false) => {
        const anio = d.getFullYear();
        const tabTarget = `${mesesAbrev[d.getMonth()]}-${String(anio).slice(-2)}`;
        const spreadsheetId = getDiagramasSpreadsheetId({ anio, mesTab: tabTarget, dateObj: d }) || ID_SPREADSHEET_DIAGRAMAS;
        return { anio, tabTarget, spreadsheetId, required };
    };

    const targets = {};
    const inHotTransition = hoyAr.getDate() <= transitionDays;
    const postTransitionDue = Number.isFinite(prevReconcileMin) && prevReconcileMin > 0 && (nowMs - lastPrevAt >= prevReconcileMin * 60 * 1000);

    if (inHotTransition || options.forceIncludePrev === true || postTransitionDue) {
        targets.mes_anterior = buildTarget(prevDate, false);
    }
    targets.mes_actual = buildTarget(curDate, true);
    targets.mes_siguiente = buildTarget(nextDate, false);
    return targets;
}

/**
 * Sincroniza la ventana operativa activa multi-año:
 *  - Días 1..diasTransicionLecturaDual del mes: incluye mes anterior en cada corrida (15m)
 *  - Días posteriores al corte: reconcilia mes anterior cada 60m (configurable) para evitar drifts tardíos
 *  - Siempre: mes vigente (ej. Dic-26) y próximo mes si la pestaña existe (ej. Ene-27)
 */
async function sincronizarVentanaDiagramasDesdeSheets(cacheDatosGlobales = null, io = null, ioDash = null, forceOverwrite = false) {
    const hoyAr = getFechaArgentina();
    const cfg = getSheetConfig();
    const nowMs = Date.now();
    const targets = buildVentanaDiagramasTargets(hoyAr, cfg, {
        nowMs,
        forceIncludePrev: Boolean(forceOverwrite)
    });

    // Consultar metadata una sola vez por cada spreadsheetId involucrado (2026 y/o 2027)
    const titlesBySheetId = new Map();
    const uniqueSheetIds = Array.from(new Set(Object.values(targets).map(t => t.spreadsheetId).filter(Boolean)));
    for (const sid of uniqueSheetIds) {
        titlesBySheetId.set(sid, await fetchSpreadsheetTitles(sid));
    }

    const findExactTab = (sheetId, target) => {
        const list = titlesBySheetId.get(sheetId) || [];
        return list.find(t => t.toLowerCase().trim() === target.toLowerCase());
    };

    const ejecutarTarget = async (t) => {
        if (!t || !t.spreadsheetId) return null;
        const exactTab = findExactTab(t.spreadsheetId, t.tabTarget);
        if (!exactTab && !t.required) return null;
        const tabToSync = exactTab || t.tabTarget;
        try {
            return await sincronizarDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash, tabToSync, t.anio, forceOverwrite);
        } catch (err) {
            if (t.required) throw err;
            console.warn(`⚠️ [Partición 5 Ventana] Fallo no bloqueante en ${tabToSync} (${t.spreadsheetId}):`, err.message);
            return { success: false, mes_tab: tabToSync, anio: t.anio, spreadsheet_id: t.spreadsheetId, error: err.message };
        }
    };

    const resAnterior = targets.mes_anterior ? await ejecutarTarget(targets.mes_anterior) : null;
    if (targets.mes_anterior && resAnterior?.success !== false) {
        lastPrevMonthReconcileAt = nowMs;
    }
    const resActual = await ejecutarTarget(targets.mes_actual);
    const resSiguiente = await ejecutarTarget(targets.mes_siguiente);

    return {
        success: true,
        mes_anterior: resAnterior,
        mes_actual: resActual,
        mes_siguiente: resSiguiente
    };
}

/**
 * Sincroniza todas las pestañas mensuales (Ene-YY..Dic-YY) existentes en la planilla de un año dado.
 */
async function sincronizarAnioCompletoDiagramas(cacheDatosGlobales = null, io = null, ioDash = null, anioTarget = null, forceOverwrite = false) {
    const hoyAr = getFechaArgentina();
    const anio = anioTarget ? parseInt(anioTarget, 10) : hoyAr.getFullYear();
    const spreadsheetId = getDiagramasSpreadsheetId({ anio }) || ID_SPREADSHEET_DIAGRAMAS;
    const titles = await fetchSpreadsheetTitles(spreadsheetId);
    const yy = String(anio).slice(-2);

    const monthTabs = titles.filter((t) => {
        const parsed = parseDiagramaMesTab(t);
        return parsed && parsed.anio === anio && t.trim().endsWith(`-${yy}`);
    });

    monthTabs.sort((a, b) => (parseDiagramaMesTab(a)?.mesNumero || 0) - (parseDiagramaMesTab(b)?.mesNumero || 0));

    const resultados = [];
    for (const tab of monthTabs) {
        const r = await sincronizarDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash, tab, anio, forceOverwrite);
        resultados.push(r);
    }

    return {
        success: true,
        anio,
        spreadsheet_id: spreadsheetId,
        pestanas_procesadas: monthTabs,
        resultados
    };
}

module.exports = function(cacheDatosGlobales, io, ioDash) {
    const router = express.Router();

    // POST /api/sync/diagramas o /api/sync/diagramas/sync
    router.post(['/', '/sync', '/sync-supabase'], requireSyncTokenIfConfigured, async (req, res) => {
        try {
            const { mesTab, anio, forceOverwrite, overwrite, allTabs } = req.body || {};
            const isOverwrite = Boolean(forceOverwrite || overwrite);
            const isAllTabs = Boolean(allTabs || req.query?.allTabs === 'true');

            let resultado;
            if (isAllTabs) {
                resultado = await sincronizarAnioCompletoDiagramas(cacheDatosGlobales, io, ioDash, anio, isOverwrite);
            } else if (mesTab) {
                resultado = await sincronizarDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash, mesTab, anio, isOverwrite);
            } else {
                resultado = await sincronizarVentanaDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash, isOverwrite);
            }
            res.json(resultado);
        } catch (err) {
            console.error('❌ Error en sincronización de diagramas:', err.message);
            res.status(500).json({ success: false, error: err.message });
        }
    });

    // GET /api/sync/diagramas/audit — Auditoría solo-lectura de drifts Sheets vs Supabase
    router.get('/audit', requireSyncTokenIfConfigured, async (req, res) => {
        try {
            const { mesTab, meses, anio, chofer } = req.query || {};
            const tabs = meses
                ? String(meses).split(',').map(s => s.trim()).filter(Boolean)
                : (mesTab ? [String(mesTab).trim()] : [null]);
            const reportes = [];
            for (const t of tabs) {
                reportes.push(await auditarDiagramasContraSheets({ mesTab: t, anio, choferFilter: chofer }));
            }
            res.json({
                success: true,
                total_tabs: reportes.length,
                reportes
            });
        } catch (err) {
            console.error('❌ Error en auditoría de diagramas:', err.message);
            res.status(500).json({ success: false, error: err.message });
        }
    });

    // GET /api/sync/diagramas/status
    router.get('/status', (req, res) => {
        res.json({
            servicio: 'Partición 5: Sincronizador de Días Diagrama (Google Sheets -> Supabase)',
            estado: 'activo',
            spreadsheetId: getDiagramasSpreadsheetId() || ID_SPREADSHEET_DIAGRAMAS || '14jgQZF0gkbT7k3mps1k3dM3qtoaseoCOUfK4PFRozKU',
            spreadsheetsPorAnio: getDiagramasSpreadsheetsMap()
        });
    });

    return router;
};

module.exports.sincronizarDiagramasDesdeSheets = sincronizarDiagramasDesdeSheets;
module.exports.sincronizarVentanaDiagramasDesdeSheets = sincronizarVentanaDiagramasDesdeSheets;
module.exports.sincronizarAnioCompletoDiagramas = sincronizarAnioCompletoDiagramas;
module.exports.auditarDiagramasContraSheets = auditarDiagramasContraSheets;
module.exports.evaluarPlanillaDiagramasVsDb = evaluarPlanillaDiagramasVsDb;
module.exports.aplicarBatchDiagramasDb = aplicarBatchDiagramasDb;
module.exports.buildVentanaDiagramasTargets = buildVentanaDiagramasTargets;
module.exports.normText = normText;
module.exports.getBaseState = getBaseState;
module.exports.contabilizarDias = contabilizarDias;
