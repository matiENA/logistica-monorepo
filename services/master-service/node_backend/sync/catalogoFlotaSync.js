/**
 * sync/catalogoFlotaSync.js — Bloque Diario: Particiones 1, 2, 3, 4, 13 y 15
 *
 * - P1: Choferes (Diagramas -> public.choferes + public.servicios_choferes)
 * - P2: Tractores (Movimientos -> public.tractores + public.servicios_unidades)
 * - P3: Semis (Movimientos -> public.semis + public.servicios_unidades)
 * - P4: Unidades / Formaciones (Movimientos -> public.unidades)
 * - P13: Vencimientos Flota (base datos Uni QM -> public.tractores + public.semis)
 * - P15: Humand Control Pendientes (-> public.chofer_documentacion.nivel_prioridad)
 *
 * Características:
 * - 100% PostgreSQL Pooler (db.query / db.getClient en puerto 6543, 0 PostgREST Log Ingestion)
 * - Sin timeout artificial (tarda lo que necesite)
 * - Reintento automático ante fallo con backoff exponencial (0s -> 30s -> 2m)
 * - P2, P3 y P4 comparten 1 sola lectura de Google Sheets ('MOV'!A1:F350)
 */

const db = require('../utils/db');
const { getTabName, serviceAccountAuth, getFechaArgentina } = require('../utils/shared');
const { getSheetConfig, getActiveMovimientosConfig, getDiagramasTabForDate, getDiagramasSpreadsheetId } = require('../utils/sheetsConfig');
const {
    buildChoferResolver,
    cleanDigits,
    cleanDni,
    cleanCuil,
    matrixToObjects
} = require('../utils/fuzzyChofer');

const SLEEP = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Lectura estricta de Google Sheets (lanza error en fallo real de red/auth para habilitar reintentos;
 * nunca devuelve [] silenciosamente ante un corte de red).
 */
async function fetchRangoStrict(spreadsheetId, rango) {
    if (!serviceAccountAuth) {
        throw new Error('Google Service Account no configurado (GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_PRIVATE_KEY)');
    }
    if (!spreadsheetId) {
        throw new Error(`spreadsheetId vacío para rango ${rango}`);
    }
    const res = await serviceAccountAuth.request({
        url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(rango)}`
    });
    return res.data?.values || [];
}

/**
 * Ejecuta una partición con reintentos ante fallo (backoff exponencial, sin timeout artificial).
 */
async function withRetries(label, fn, retryDelaysMs = [30000, 120000]) {
    let lastErr = null;
    const maxAttempts = retryDelaysMs.length + 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            const result = await fn();
            return { ...result, attempts: attempt };
        } catch (err) {
            lastErr = err;
            console.warn(`⚠️ [${label}] Intento ${attempt}/${maxAttempts} falló: ${err.message}`);
            if (attempt < maxAttempts) {
                const delay = retryDelaysMs[attempt - 1];
                console.log(`⏳ [${label}] Reintentando en ${Math.round(delay / 1000)}s...`);
                await SLEEP(delay);
            }
        }
    }
    throw lastErr;
}

function normSimple(str) {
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

const SERVICIOS_VALIDOS_MOV = new Set([
    'LIVIANO', 'METANOL', 'CAMPO', 'ABASTECEDORES', 'GLP', 'C. GENERALES', 'SOCIO', 'GENERAL', 'DISTRIBUCION'
]);

const BLACKLIST_FLOTA = new Set([
    'TRACTOR', 'PATENTE', 'SEMI', 'CISTERNADO', 'NOVEDADES', 'LIVIANO',
    'METANOL', 'CAMPO', 'GLP', 'SOCIO', 'ENERO', 'FEBRERO', 'MARZO', 'ABRIL',
    'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE',
    'DICIEMBRE', 'FECHA', 'N', 'ABASTECEDORES', 'C. GENERALES', 'DISTRIBUCION'
]);

// ============================================================================
// PARTICIÓN 1: CHOFERES (Diagramas -> public.choferes)
// ============================================================================
async function sincronizarChoferes() {
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const hoyAr = getFechaArgentina();
    const defaultTab = getDiagramasTabForDate(hoyAr);
    let spreadsheetId = getDiagramasSpreadsheetId({ mesTab: defaultTab, dateObj: hoyAr }) || getSheetConfig().anual.diagramasId;
    let tabName = await getTabName(spreadsheetId, defaultTab, defaultTab);

    let [pgRes, rawRows] = await Promise.all([
        db.query(`
            SELECT
              (SELECT COALESCE(json_agg(json_build_object(
                  'id', c.id,
                  'nombre', UPPER(TRIM(c.nombre)),
                  'legajo', c.legajo,
                  'estado', c.estado,
                  'servicio_id', c.servicio_id,
                  'c_servicio', s.denominacion
                )), '[]'::json)
               FROM public.choferes c
               LEFT JOIN public.servicios_choferes s ON s.id = c.servicio_id
               WHERE c.nombre IS NOT NULL) AS choferes
        `),
        fetchRangoStrict(spreadsheetId, `'${tabName}'!A6:D350`)
    ]);

    // Poka-Yoke cambio de año / inicio de mes: si la pestaña nueva aún tiene < 10 filas, usar mes anterior
    if (!rawRows || rawRows.length < 10) {
        const prevDate = new Date(hoyAr.getFullYear(), hoyAr.getMonth() - 1, 1);
        const prevTab = getDiagramasTabForDate(prevDate);
        const prevSheetId = getDiagramasSpreadsheetId({ mesTab: prevTab, dateObj: prevDate }) || spreadsheetId;
        const resolvedPrevTab = await getTabName(prevSheetId, prevTab, prevTab);
        const prevRows = await fetchRangoStrict(prevSheetId, `'${resolvedPrevTab}'!A6:D350`);
        if (prevRows && prevRows.length >= 10) {
            console.warn(`⚠️ [P1_CHOFERES] '${tabName}' tiene ${rawRows?.length || 0} filas; fallback seguro a '${resolvedPrevTab}' (${prevSheetId}).`);
            rawRows = prevRows;
            tabName = resolvedPrevTab;
            spreadsheetId = prevSheetId;
        }
    }

    if (!rawRows || rawRows.length === 0) {
        throw new Error(`Pestaña '${tabName}' en Diagramas devolvió 0 filas (se aborta para proteger catálogo)`);
    }

    const dbChoferes = pgRes.rows[0]?.choferes || [];
    const choferesDbMap = new Map();
    for (const c of dbChoferes) {
        if (c.legajo) choferesDbMap.set('LEG:' + c.legajo, c);
        if (c.nombre) choferesDbMap.set('NOM:' + normSimple(c.nombre), c);
    }

    const blacklist = new Set([
        'APELLIDO Y NOMBRE', 'PERSONAL ACTIVO', 'LEGAJO', 'CUENTA', 'SERVICIO',
        'DIAGRAMA', 'TOTAL', 'CHOFER', 'NOMBRE', 'FECHA', 'PASIVO EN BASE', 'PASIVO',
        'PERSONAL PASIVO', 'NOMENCLATURAS', 'CAMPO', 'GLP', 'GRALES', 'LIVIANO',
        'METANOL', 'SUMA TOTAL', 'ABAST', 'VACANTE'
    ]);

    const deltaBatch = [];
    const processedNames = new Set();
    let nuevosCount = 0;
    let modificadosCount = 0;
    let omitidosCount = 0;

    for (const r of rawRows) {
        const rawLegajo = String(r[0] ?? '').trim();
        const rawNombre = String(r[1] ?? '').trim().toUpperCase();
        const rawServicio = String(r[2] ?? '').trim().toUpperCase();
        const rawDiag = String(r[3] ?? '').trim().toUpperCase();

        const cleanNombre = rawNombre.replace(/\.+$/, '').trim();
        if (!cleanNombre || cleanNombre.length < 3 || /^\d+$/.test(cleanNombre) || blacklist.has(cleanNombre)) continue;
        if (/^[A-Z]{3}-\d{2}$/i.test(cleanNombre) || cleanNombre.startsWith('%')) continue;
        if (
            cleanNombre.startsWith('TOTAL') ||
            cleanNombre.startsWith('PERSONAL ') ||
            cleanNombre.startsWith('PASIVO ') ||
            ['FRANCO', 'FRANCOS', 'DIAS', 'NOMENCLATURAS'].includes(cleanNombre)
        ) continue;

        const normNom = normSimple(cleanNombre);
        if (processedNames.has(normNom)) continue;
        processedNames.add(normNom);

        const cleanLegajo = (rawLegajo && rawLegajo !== '-' && /^\d+$/.test(rawLegajo)) ? rawLegajo : null;
        const cleanServicio = (rawServicio && rawServicio !== '-') ? rawServicio : 'S/A';
        const existing = (cleanLegajo ? choferesDbMap.get('LEG:' + cleanLegajo) : null) || choferesDbMap.get('NOM:' + normNom);

        if (!existing) {
            nuevosCount++;
            deltaBatch.push({
                id: null,
                nombre: cleanNombre,
                legajo: cleanLegajo,
                c_servicio: cleanServicio,
                diagrama_tipo: (rawDiag && rawDiag !== '-') ? rawDiag : null
            });
        } else {
            const legChanged = cleanLegajo && existing.legajo !== cleanLegajo;
            const srvChanged = cleanServicio !== 'S/A' && normSimple(existing.c_servicio) !== normSimple(cleanServicio);
            if (legChanged || srvChanged) {
                modificadosCount++;
                deltaBatch.push({
                    id: existing.id,
                    nombre: existing.nombre || cleanNombre,
                    legajo: cleanLegajo || existing.legajo,
                    c_servicio: (cleanServicio !== 'S/A') ? cleanServicio : (existing.c_servicio || 'S/A'),
                    diagrama_tipo: (rawDiag && rawDiag !== '-') ? rawDiag : null
                });
            } else {
                omitidosCount++;
            }
        }
    }

    // Protección anti-vaciado accidental si el parseo devolvió menos de 10 choferes
    const desvinculadosBatch = [];
    if (processedNames.size >= 10) {
        for (const c of dbChoferes) {
            if (!c || !c.nombre || !c.id) continue;
            const norm = normSimple(c.nombre);
            if (!processedNames.has(norm) && c.estado !== 'inactivo') {
                desvinculadosBatch.push(c.id);
            }
        }
    }

    if (deltaBatch.length > 0 || desvinculadosBatch.length > 0) {
        const client = await db.getClient();
        try {
            await client.query('BEGIN');
            if (deltaBatch.length > 0) {
                const jsonStr = JSON.stringify(deltaBatch);
                await client.query(`
                    INSERT INTO public.servicios_choferes (denominacion)
                    SELECT DISTINCT x->>'c_servicio'
                    FROM jsonb_array_elements($1::jsonb) AS x
                    WHERE x->>'c_servicio' IS NOT NULL AND x->>'c_servicio' <> '' AND x->>'c_servicio' <> 'S/A'
                    ON CONFLICT (denominacion) DO NOTHING
                `, [jsonStr]);

                await client.query(`
                    INSERT INTO public.choferes (nombre, legajo, servicio_id, estado, actualizado_el)
                    SELECT
                      x->>'nombre',
                      NULLIF(x->>'legajo', ''),
                      s.id,
                      'inactivo',
                      NOW()
                    FROM jsonb_array_elements($1::jsonb) AS x
                    LEFT JOIN public.servicios_choferes s ON UPPER(s.denominacion) = UPPER(x->>'c_servicio')
                    WHERE x->>'id' IS NULL
                `, [jsonStr]);

                await client.query(`
                    UPDATE public.choferes c
                    SET
                      legajo = COALESCE(NULLIF(x->>'legajo', ''), c.legajo),
                      servicio_id = COALESCE(s.id, c.servicio_id),
                      actualizado_el = NOW()
                    FROM jsonb_array_elements($1::jsonb) AS x
                    LEFT JOIN public.servicios_choferes s ON UPPER(s.denominacion) = UPPER(x->>'c_servicio')
                    WHERE x->>'id' IS NOT NULL AND c.id = (x->>'id')::uuid
                `, [jsonStr]);
            }

            if (desvinculadosBatch.length > 0) {
                await client.query(`
                    UPDATE public.choferes
                    SET estado = 'inactivo', actualizado_el = NOW()
                    WHERE id = ANY($1::uuid[]) AND estado <> 'inactivo'
                `, [desvinculadosBatch]);
            }
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return {
        success: true,
        particion: 'P1_CHOFERES',
        tabName,
        total_choferes: processedNames.size,
        nuevos: nuevosCount,
        modificados: modificadosCount,
        desvinculados: desvinculadosBatch.length,
        omitidos: omitidosCount,
        ms: Date.now() - t0
    };
}

// ============================================================================
// HELPER COMPARTIDO: Lectura única de 'MOV'!A1:F350 para P2, P3 y P4
// ============================================================================
async function leerFilasMovimientosCatalogo() {
    const activeMov = getActiveMovimientosConfig(getFechaArgentina());
    const tabName = await getTabName(activeMov.id, 'Mov.Unidades', activeMov.tabName);
    const rawRows = await fetchRangoStrict(activeMov.id, `'${tabName}'!A1:F350`);
    if (!rawRows || rawRows.length < 2) {
        throw new Error(`Planilla Movimientos '${tabName}' devolvió datos insuficientes (${rawRows?.length || 0} filas)`);
    }
    return { tabName, spreadsheetId: activeMov.id, rows: matrixToObjects(rawRows, 0) };
}

// ============================================================================
// PARTICIÓN 2: TRACTORES (Movimientos -> public.tractores)
// ============================================================================
async function sincronizarTractores(sharedMov = null) {
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const mov = sharedMov || await leerFilasMovimientosCatalogo();
    const pgRes = await db.query(`
        SELECT COALESCE(json_agg(json_build_object(
            'id', t.id,
            'patente', UPPER(TRIM(t.patente)),
            'servicio_id', t.servicio_id,
            'servicio_nombre', s.denominacion
        )), '[]'::json) AS tractores
        FROM public.tractores t
        LEFT JOIN public.servicios_unidades s ON s.id = t.servicio_id
    `);

    const dbTractores = pgRes.rows[0]?.tractores || [];
    const tracDbMap = new Map();
    for (const t of dbTractores) {
        if (t.patente) tracDbMap.set(t.patente.toUpperCase().trim(), t);
    }

    let currentServicio = 'GENERAL';
    const sheetMap = new Map();

    for (const row of mov.rows) {
        const colA = String(row['N'] || row.col_1 || row['0'] || '').trim().toUpperCase();
        if (SERVICIOS_VALIDOS_MOV.has(colA)) currentServicio = colA;
        if (currentServicio === 'SOCIO') continue;

        const rawTractor = String(row['Tractor'] || row.col_5 || row['4'] || '').replace(/[^A-Z0-9]/g, '').toUpperCase();
        if (!rawTractor || rawTractor.length < 5 || rawTractor.length > 8 || /^\d+$/.test(rawTractor) || BLACKLIST_FLOTA.has(rawTractor)) {
            continue;
        }
        if (!sheetMap.has(rawTractor)) sheetMap.set(rawTractor, currentServicio);
    }

    const deltaBatch = [];
    let nuevos = 0;
    let modificados = 0;
    let omitidos = 0;

    for (const [patente, srv] of sheetMap.entries()) {
        const existing = tracDbMap.get(patente);
        if (!existing) {
            nuevos++;
            deltaBatch.push({ patente, servicio: srv });
        } else {
            const srvChanged = srv !== 'GENERAL' && existing.servicio_nombre && existing.servicio_nombre.toUpperCase() !== srv;
            if (srvChanged) {
                modificados++;
                deltaBatch.push({ patente, servicio: srv });
            } else {
                omitidos++;
            }
        }
    }

    if (deltaBatch.length > 0) {
        const client = await db.getClient();
        try {
            await client.query('BEGIN');
            const jsonStr = JSON.stringify(deltaBatch);
            await client.query(`
                INSERT INTO public.servicios_unidades (denominacion)
                SELECT DISTINCT x->>'servicio'
                FROM jsonb_array_elements($1::jsonb) AS x
                WHERE x->>'servicio' IS NOT NULL AND x->>'servicio' <> ''
                ON CONFLICT (denominacion) DO NOTHING
            `, [jsonStr]);

            await client.query(`
                INSERT INTO public.tractores (patente, servicio_id, estado, actualizado_el)
                SELECT x->>'patente', s.id, 'disponible', NOW()
                FROM jsonb_array_elements($1::jsonb) AS x
                LEFT JOIN public.servicios_unidades s ON UPPER(s.denominacion) = UPPER(x->>'servicio')
                ON CONFLICT (patente) DO UPDATE SET
                  servicio_id = COALESCE(EXCLUDED.servicio_id, public.tractores.servicio_id),
                  actualizado_el = NOW()
            `, [jsonStr]);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return {
        success: true,
        particion: 'P2_TRACTORES',
        tabName: mov.tabName,
        detectados: sheetMap.size,
        nuevos,
        modificados,
        omitidos,
        ms: Date.now() - t0
    };
}

// ============================================================================
// PARTICIÓN 3: SEMIS (Movimientos -> public.semis)
// ============================================================================
async function sincronizarSemis(sharedMov = null) {
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const mov = sharedMov || await leerFilasMovimientosCatalogo();
    const pgRes = await db.query(`
        SELECT COALESCE(json_agg(json_build_object(
            'id', s.id,
            'patente', UPPER(TRIM(s.patente)),
            'cisternado', s.cisternado,
            'servicio_id', s.servicio_id,
            'servicio_nombre', srv.denominacion
        )), '[]'::json) AS semis
        FROM public.semis s
        LEFT JOIN public.servicios_unidades srv ON srv.id = s.servicio_id
    `);

    const dbSemis = pgRes.rows[0]?.semis || [];
    const semisDbMap = new Map();
    for (const s of dbSemis) {
        if (s.patente) semisDbMap.set(s.patente.toUpperCase().trim(), s);
    }

    let currentServicio = 'GENERAL';
    const sheetMap = new Map();

    for (const row of mov.rows) {
        const colA = String(row['N'] || row.col_1 || row['0'] || '').trim().toUpperCase();
        if (SERVICIOS_VALIDOS_MOV.has(colA)) currentServicio = colA;
        if (currentServicio === 'SOCIO') continue;

        const rawSemi = String(row['SEMI'] || row.col_6 || row['5'] || '').replace(/[^A-Z0-9]/g, '').toUpperCase();
        const rawTractorInSemi = String(row['Tractor'] || row.col_5 || row['4'] || '').replace(/[^A-Z0-9]/g, '').toUpperCase();
        if (!rawSemi || rawSemi === rawTractorInSemi || rawSemi.length < 5 || rawSemi.length > 8 || /^\d+$/.test(rawSemi) || BLACKLIST_FLOTA.has(rawSemi)) {
            continue;
        }

        const rawCisternado = String(row['Cisternado'] || row.col_4 || row['3'] || '').trim();
        const validCisternado = (rawCisternado && rawCisternado !== '-' && !BLACKLIST_FLOTA.has(rawCisternado.toUpperCase())) ? rawCisternado : null;

        if (!sheetMap.has(rawSemi)) {
            sheetMap.set(rawSemi, { cisternado: validCisternado, servicio: currentServicio });
        } else if (validCisternado && !sheetMap.get(rawSemi).cisternado) {
            sheetMap.get(rawSemi).cisternado = validCisternado;
        }
    }

    const deltaBatch = [];
    let nuevos = 0;
    let modificados = 0;
    let omitidos = 0;

    for (const [patente, val] of sheetMap.entries()) {
        const existing = semisDbMap.get(patente);
        if (!existing) {
            nuevos++;
            deltaBatch.push({ patente, cisternado: val.cisternado, servicio: val.servicio });
        } else {
            const cistChanged = val.cisternado && existing.cisternado !== val.cisternado;
            const srvChanged = val.servicio !== 'GENERAL' && existing.servicio_nombre && existing.servicio_nombre.toUpperCase() !== val.servicio;
            if (cistChanged || srvChanged) {
                modificados++;
                deltaBatch.push({ patente, cisternado: val.cisternado || existing.cisternado, servicio: val.servicio });
            } else {
                omitidos++;
            }
        }
    }

    if (deltaBatch.length > 0) {
        const client = await db.getClient();
        try {
            await client.query('BEGIN');
            const jsonStr = JSON.stringify(deltaBatch);
            await client.query(`
                INSERT INTO public.servicios_unidades (denominacion)
                SELECT DISTINCT x->>'servicio'
                FROM jsonb_array_elements($1::jsonb) AS x
                WHERE x->>'servicio' IS NOT NULL AND x->>'servicio' <> ''
                ON CONFLICT (denominacion) DO NOTHING
            `, [jsonStr]);

            await client.query(`
                INSERT INTO public.semis (patente, cisternado, servicio_id, estado, actualizado_el)
                SELECT x->>'patente', NULLIF(x->>'cisternado', ''), srv.id, 'disponible', NOW()
                FROM jsonb_array_elements($1::jsonb) AS x
                LEFT JOIN public.servicios_unidades srv ON UPPER(srv.denominacion) = UPPER(x->>'servicio')
                ON CONFLICT (patente) DO UPDATE SET
                  cisternado = COALESCE(EXCLUDED.cisternado, public.semis.cisternado),
                  servicio_id = COALESCE(EXCLUDED.servicio_id, public.semis.servicio_id),
                  actualizado_el = NOW()
            `, [jsonStr]);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return {
        success: true,
        particion: 'P3_SEMIS',
        tabName: mov.tabName,
        detectados: sheetMap.size,
        nuevos,
        modificados,
        omitidos,
        ms: Date.now() - t0
    };
}

// ============================================================================
// PARTICIÓN 4: UNIDADES / FORMACIONES (Movimientos -> public.unidades)
// ============================================================================
async function sincronizarUnidades(sharedMov = null) {
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const mov = sharedMov || await leerFilasMovimientosCatalogo();
    const pgRes = await db.query(`
        SELECT COALESCE(json_agg(json_build_object(
            'id', u.id,
            'n_ute', u.n_ute,
            'tractor_id', u.tractor_id,
            'semi_id', u.semi_id,
            'tr_patente', t.patente,
            'semi_patente', s.patente,
            'servicio_id', u.servicio_id,
            'servicio_nombre', srv.denominacion
        )), '[]'::json) AS unidades
        FROM public.unidades u
        LEFT JOIN public.tractores t ON t.id = u.tractor_id
        LEFT JOIN public.semis s ON s.id = u.semi_id
        LEFT JOIN public.servicios_unidades srv ON srv.id = u.servicio_id
    `);

    const dbUnidades = pgRes.rows[0]?.unidades || [];
    const uniByUte = new Map();
    const uniByTractor = new Map();
    const uniBySemi = new Map();

    for (const u of dbUnidades) {
        if (u.n_ute) uniByUte.set(String(u.n_ute).trim(), u);
        if (u.tr_patente) uniByTractor.set(u.tr_patente.toUpperCase().trim(), u);
        if (u.semi_patente) uniBySemi.set(u.semi_patente.toUpperCase().trim(), u);
    }

    let currentServicio = 'GENERAL';
    const deltaBatch = [];
    let nuevas = 0;
    let mutadas = 0;
    let omitidas = 0;
    let evaluadas = 0;

    for (const row of mov.rows) {
        const colA = String(row['N'] || row.col_1 || row['0'] || '').trim().toUpperCase();
        if (SERVICIOS_VALIDOS_MOV.has(colA)) currentServicio = colA;
        if (currentServicio === 'SOCIO') continue;

        let rawUte = String(row['N° UTE'] || row.col_3 || row['2'] || '').trim();
        if (!rawUte && row['NOVEDADES']) {
            const rawNov = String(row['NOVEDADES']).trim();
            if (/^\d+/.test(rawNov)) rawUte = rawNov;
        }

        if (currentServicio === 'GLP' || currentServicio === 'C. GENERALES' || rawUte.includes('.')) {
            rawUte = null;
        } else {
            rawUte = rawUte.replace(/[^0-9]/g, '');
            if (!rawUte) rawUte = null;
            else if (currentServicio === 'ABASTECEDORES') rawUte = rawUte + '-C';
        }

        const rawTractor = String(row['Tractor'] || row.col_5 || row['4'] || '').replace(/[^A-Z0-9]/g, '').toUpperCase();
        const rawSemi = String(row['SEMI'] || row.col_6 || row['5'] || '').replace(/[^A-Z0-9]/g, '').toUpperCase();

        const validTractor = (rawTractor.length >= 5 && rawTractor.length <= 8 && !/^\d+$/.test(rawTractor) && !BLACKLIST_FLOTA.has(rawTractor)) ? rawTractor : null;
        const validSemi = (rawSemi.length >= 5 && rawSemi.length <= 8 && !/^\d+$/.test(rawSemi) && !BLACKLIST_FLOTA.has(rawSemi) && rawSemi !== validTractor) ? rawSemi : null;

        if (!validTractor && !validSemi && !rawUte) continue;
        evaluadas++;

        const isDouble = Boolean(validTractor && validSemi);
        let finalUte = isDouble ? rawUte : null;

        let ex = null;
        if (finalUte && uniByUte.has(finalUte)) {
            ex = uniByUte.get(finalUte);
        } else if (validTractor && validSemi && uniByTractor.has(validTractor) && uniBySemi.has(validSemi) && uniByTractor.get(validTractor).id === uniBySemi.get(validSemi).id) {
            ex = uniByTractor.get(validTractor);
            if (!finalUte && ex.n_ute) finalUte = ex.n_ute;
        } else if (validTractor && uniByTractor.has(validTractor)) {
            ex = uniByTractor.get(validTractor);
        } else if (validSemi && uniBySemi.has(validSemi)) {
            ex = uniBySemi.get(validSemi);
        }

        if (!ex) {
            nuevas++;
            deltaBatch.push({
                n_ute: finalUte,
                patente_tractor: validTractor,
                patente_semi: validSemi,
                servicio_nombre: currentServicio
            });
        } else {
            const sameT = (ex.tr_patente || null) === validTractor;
            const sameS = (ex.semi_patente || null) === validSemi;
            const sameUte = (!finalUte && !ex.n_ute) || (String(ex.n_ute).trim() === finalUte);
            if (sameT && sameS && sameUte) {
                omitidas++;
            } else {
                mutadas++;
                deltaBatch.push({
                    n_ute: finalUte || (isDouble ? ex.n_ute : null),
                    patente_tractor: validTractor,
                    patente_semi: validSemi,
                    servicio_nombre: currentServicio
                });
            }
        }
    }

    // Ejecución limpia con set_config parametrizado en 1 transacción ACID
    if (deltaBatch.length > 0) {
        const client = await db.getClient();
        try {
            await client.query('BEGIN');
            await client.query(`SELECT set_config('app.unidades_batch', $1, true)`, [JSON.stringify(deltaBatch)]);
            await client.query(`
                DO $$
                DECLARE
                  r JSONB;
                  v_trac_id UUID;
                  v_semi_id UUID;
                  v_srv_id UUID;
                  v_unit_id UUID;
                  v_curr_trac UUID;
                  v_curr_semi UUID;
                  v_curr_ute TEXT;
                  v_ute TEXT;
                  v_pat_trac TEXT;
                  v_pat_semi TEXT;
                  v_srv_name TEXT;
                BEGIN
                  FOR r IN SELECT * FROM jsonb_array_elements(current_setting('app.unidades_batch')::jsonb)
                  LOOP
                    v_trac_id := NULL;
                    v_semi_id := NULL;
                    v_srv_id := NULL;
                    v_unit_id := NULL;
                    v_curr_trac := NULL;
                    v_curr_semi := NULL;
                    v_curr_ute := NULL;

                    v_ute := NULLIF(TRIM(r->>'n_ute'), '');
                    v_pat_trac := TRIM(COALESCE(r->>'patente_tractor', ''));
                    v_pat_semi := TRIM(COALESCE(r->>'patente_semi', ''));
                    v_srv_name := TRIM(COALESCE(r->>'servicio_nombre', ''));

                    IF v_pat_trac <> '' THEN
                      SELECT id INTO v_trac_id FROM public.tractores WHERE UPPER(patente) = UPPER(v_pat_trac) LIMIT 1;
                    END IF;
                    IF v_pat_semi <> '' THEN
                      SELECT id INTO v_semi_id FROM public.semis WHERE UPPER(patente) = UPPER(v_pat_semi) LIMIT 1;
                    END IF;
                    IF v_trac_id IS NULL OR v_semi_id IS NULL THEN
                      v_ute := NULL;
                    END IF;
                    IF v_srv_name <> '' THEN
                      INSERT INTO public.servicios_unidades (denominacion) VALUES (v_srv_name) ON CONFLICT (denominacion) DO NOTHING;
                      SELECT id INTO v_srv_id FROM public.servicios_unidades WHERE UPPER(denominacion) = UPPER(v_srv_name) LIMIT 1;
                    END IF;

                    IF v_ute IS NOT NULL THEN
                      SELECT id, tractor_id, semi_id, n_ute INTO v_unit_id, v_curr_trac, v_curr_semi, v_curr_ute
                      FROM public.unidades WHERE n_ute = v_ute LIMIT 1;
                    END IF;

                    IF v_unit_id IS NULL AND v_trac_id IS NOT NULL AND v_semi_id IS NOT NULL THEN
                      SELECT id, tractor_id, semi_id, n_ute INTO v_unit_id, v_curr_trac, v_curr_semi, v_curr_ute
                      FROM public.unidades WHERE tractor_id = v_trac_id AND semi_id = v_semi_id LIMIT 1;
                      IF v_unit_id IS NOT NULL AND v_ute IS NULL AND v_curr_ute IS NOT NULL THEN
                        v_ute := v_curr_ute;
                      END IF;
                    END IF;

                    IF v_unit_id IS NULL THEN
                      IF v_trac_id IS NOT NULL THEN
                        SELECT id, tractor_id, semi_id, n_ute INTO v_unit_id, v_curr_trac, v_curr_semi, v_curr_ute
                        FROM public.unidades WHERE tractor_id = v_trac_id AND (n_ute IS NULL OR n_ute = '') LIMIT 1;
                      END IF;
                      IF v_unit_id IS NULL AND v_semi_id IS NOT NULL THEN
                        SELECT id, tractor_id, semi_id, n_ute INTO v_unit_id, v_curr_trac, v_curr_semi, v_curr_ute
                        FROM public.unidades WHERE semi_id = v_semi_id AND (n_ute IS NULL OR n_ute = '') LIMIT 1;
                      END IF;
                    END IF;

                    IF v_trac_id IS NOT NULL THEN
                      UPDATE public.unidades SET tractor_id = NULL WHERE tractor_id = v_trac_id AND (v_unit_id IS NULL OR id <> v_unit_id);
                    END IF;
                    IF v_semi_id IS NOT NULL THEN
                      UPDATE public.unidades SET semi_id = NULL WHERE semi_id = v_semi_id AND (v_unit_id IS NULL OR id <> v_unit_id);
                    END IF;
                    IF v_ute IS NOT NULL THEN
                      UPDATE public.unidades SET n_ute = NULL WHERE n_ute = v_ute AND (v_unit_id IS NULL OR id <> v_unit_id);
                    END IF;

                    IF v_unit_id IS NOT NULL THEN
                      UPDATE public.unidades
                      SET n_ute = v_ute,
                          tractor_id = v_trac_id,
                          semi_id = v_semi_id,
                          servicio_id = COALESCE(v_srv_id, unidades.servicio_id),
                          fecha_acople = CASE
                            WHEN (v_trac_id IS DISTINCT FROM v_curr_trac OR v_semi_id IS DISTINCT FROM v_curr_semi) THEN NOW()
                            ELSE unidades.fecha_acople
                          END
                      WHERE id = v_unit_id;
                    ELSE
                      INSERT INTO public.unidades (n_ute, tractor_id, semi_id, servicio_id, fecha_acople, estado)
                      VALUES (v_ute, v_trac_id, v_semi_id, v_srv_id, NOW(), 'disponible');
                    END IF;
                  END LOOP;

                  DELETE FROM public.unidades
                  WHERE tractor_id IS NULL AND semi_id IS NULL
                    AND id NOT IN (SELECT id_unidad FROM public.movimientos WHERE id_unidad IS NOT NULL);
                END $$;
            `);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return {
        success: true,
        particion: 'P4_UNIDADES',
        tabName: mov.tabName,
        evaluadas,
        nuevas,
        mutadas,
        omitidas,
        ms: Date.now() - t0
    };
}

// ============================================================================
// PARTICIÓN 13: VENCIMIENTOS FLOTA (base datos Uni QM -> tractores & semis)
// ============================================================================
function parseFechaIsoFlota(val) {
    if (!val) return null;
    const s = String(val).trim();
    if (!s || s === '-' || s.toUpperCase() === 'S/D' || s.toUpperCase() === 'OK') return null;
    const isoMatch = s.match(/^\d{4}-\d{2}-\d{2}/);
    if (isoMatch) return isoMatch[0];
    const parts = s.split(/[\/\-]/);
    if (parts.length === 3) {
        let y = parseInt(parts[2], 10);
        if (y < 100) y += 2000;
        const m = String(parseInt(parts[1], 10)).padStart(2, '0');
        const d = String(parseInt(parts[0], 10)).padStart(2, '0');
        if (!isNaN(y) && !isNaN(parseInt(m, 10)) && !isNaN(parseInt(d, 10))) {
            return `${y}-${m}-${d}`;
        }
    }
    return null;
}

function cleanTextDateFlota(val) {
    if (!val) return null;
    const s = String(val).trim();
    if (!s || s === '-' || s.toUpperCase() === 'S/D' || s.toUpperCase() === 'OK') return null;
    return s;
}

function parseDateForScore(val) {
    if (!val) return null;
    const str = String(val).trim();
    const parts = str.split(/[\/\-]/);
    if (parts.length >= 3) {
        if (parts[0].length === 4) {
            const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
            return isNaN(d.getTime()) ? null : d;
        }
        const yr = parts[2].length === 2 ? 2000 + parseInt(parts[2], 10) : parseInt(parts[2], 10);
        const d = new Date(yr, parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
        return isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(str);
    return isNaN(d.getTime()) ? null : d;
}

function scoreFlotaRow(row) {
    let score = 0;
    let maxTime = 0;
    for (const f of [row.mas, row.vtv, row.esp_es, row.vi, row.ve]) {
        if (f) {
            score += 10;
            const d = parseDateForScore(f);
            if (d) {
                const t = d.getTime();
                if (t > maxTime) maxTime = t;
                if (d.getFullYear() >= 2026) score += 50;
            }
        }
    }
    return { score, maxTime };
}

function getRowVal(row, keys) {
    for (const k of keys) {
        if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') {
            return String(row[k]).trim();
        }
    }
    return null;
}

async function sincronizarVencimientosFlota() {
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const cfg = getSheetConfig();
    const activeMov = getActiveMovimientosConfig(getFechaArgentina());
    const tabName = cfg.permanente.vencimientosFlotaTab;

    const [pgRes, rawRows] = await Promise.all([
        db.query(`
            SELECT
              (SELECT COALESCE(json_agg(json_build_object(
                  'id', t.id,
                  'patente', UPPER(TRIM(t.patente)),
                  'vtv', t.vtv::text,
                  'mas', t.mas::text
                )), '[]'::json)
               FROM public.tractores t
               WHERE t.patente IS NOT NULL
                 AND (t.servicio_id IS NULL OR t.servicio_id NOT IN (SELECT id FROM public.servicios_unidades WHERE UPPER(denominacion) = 'SOCIO'))
              ) AS tractores,
              (SELECT COALESCE(json_agg(json_build_object(
                  'id', s.id,
                  'patente', UPPER(TRIM(s.patente)),
                  'vtv', s.vtv::text,
                  'mas', s.mas::text,
                  'esp_es', s.esp_es,
                  'vi', s.vi,
                  've', s.ve
                )), '[]'::json)
               FROM public.semis s
               WHERE s.patente IS NOT NULL
                 AND (s.servicio_id IS NULL OR s.servicio_id NOT IN (SELECT id FROM public.servicios_unidades WHERE UPPER(denominacion) = 'SOCIO'))
              ) AS semis
        `),
        fetchRangoStrict(activeMov.id, `'${tabName}'!A1:G1000`)
    ]);

    const dbTractores = pgRes.rows[0]?.tractores || [];
    const dbSemis = pgRes.rows[0]?.semis || [];
    const tracMap = new Map();
    dbTractores.forEach(t => { if (t?.patente) tracMap.set(String(t.patente).toUpperCase().replace(/\s+/g, ''), t); });
    const semisMap = new Map();
    dbSemis.forEach(s => { if (s?.patente) semisMap.set(String(s.patente).toUpperCase().replace(/\s+/g, ''), s); });

    const objRows = matrixToObjects(rawRows, 0);
    const dedupeMap = new Map();

    for (let i = 0; i < objRows.length; i++) {
        const r = objRows[i];
        const pat = getRowVal(r, ['PATENTE', 'patente', 'Patente', 'DOMINIO', 'dominio', '0', 'col_1']);
        if (!pat) continue;
        const cleanPat = String(pat).toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!cleanPat || cleanPat === 'PATENTE' || cleanPat === 'DOMINIO' || cleanPat.length < 5 || cleanPat.length > 8) continue;

        const rawServ = getRowVal(r, ['SERVICIO', 'servicio', 'col_7', 'TIPO', 'tipo']);
        if (rawServ && String(rawServ).toUpperCase().includes('SOCIO')) continue;

        const rowObj = {
            patente: cleanPat,
            mas: getRowVal(r, ['MAS', 'mas', 'Mas', 'M.A.S.', '1', 'col_2']),
            vtv: getRowVal(r, ['VTV', 'vtv', 'Vtv', 'V.T.V.', '2', 'col_3']),
            esp_es: getRowVal(r, ['ESP_ES', 'esp_es', 'ESP. ES.', 'ESP ES', 'Esp. Es.', 'ESPESOR', '3', 'col_4']),
            vi: getRowVal(r, ['VI', 'vi', 'Vi', 'V.I.', '4', 'col_5']),
            ve: getRowVal(r, ['VE', 've', 'Ve', 'V.E.', '5', 'col_6'])
        };
        const sc = scoreFlotaRow(rowObj);
        rowObj._score = sc.score;
        rowObj._maxTime = sc.maxTime;

        if (!dedupeMap.has(cleanPat)) {
            dedupeMap.set(cleanPat, rowObj);
        } else {
            const ex = dedupeMap.get(cleanPat);
            if (rowObj._score > ex._score || (rowObj._score === ex._score && rowObj._maxTime >= ex._maxTime)) {
                dedupeMap.set(cleanPat, rowObj);
            }
        }
    }

    const deltaTractores = [];
    const deltaSemis = [];
    let omitidos = 0;
    let fueraFlota = 0;

    for (const [pat, row] of dedupeMap.entries()) {
        const esTractor = tracMap.has(pat);
        const esSemi = semisMap.has(pat);
        if (!esTractor && !esSemi) {
            fueraFlota++;
            continue;
        }

        if (esTractor) {
            const ex = tracMap.get(pat);
            const vtvIso = parseFechaIsoFlota(row.vtv);
            const masIso = parseFechaIsoFlota(row.mas);
            const vtvDb = ex.vtv ? String(ex.vtv).substring(0, 10) : null;
            const masDb = ex.mas ? String(ex.mas).substring(0, 10) : null;
            if ((vtvIso || null) !== vtvDb || (masIso || null) !== masDb) {
                deltaTractores.push({ id: ex.id, patente: pat, vtv: vtvIso, mas: masIso });
            } else {
                omitidos++;
            }
        }

        if (esSemi) {
            const ex = semisMap.get(pat);
            const vtvIso = parseFechaIsoFlota(row.vtv);
            const masIso = parseFechaIsoFlota(row.mas);
            const espVal = cleanTextDateFlota(row.esp_es);
            const viVal = cleanTextDateFlota(row.vi);
            const veVal = cleanTextDateFlota(row.ve);
            const vtvDb = ex.vtv ? String(ex.vtv).substring(0, 10) : null;
            const masDb = ex.mas ? String(ex.mas).substring(0, 10) : null;
            const espDb = ex.esp_es ? String(ex.esp_es).trim() : null;
            const viDb = ex.vi ? String(ex.vi).trim() : null;
            const veDb = ex.ve ? String(ex.ve).trim() : null;
            if (
                (vtvIso || null) !== vtvDb ||
                (masIso || null) !== masDb ||
                (espVal || null) !== espDb ||
                (viVal || null) !== viDb ||
                (veVal || null) !== veDb
            ) {
                deltaSemis.push({ id: ex.id, patente: pat, vtv: vtvIso, mas: masIso, esp_es: espVal, vi: viVal, ve: veVal });
            } else {
                omitidos++;
            }
        }
    }

    if (deltaTractores.length > 0 || deltaSemis.length > 0) {
        const client = await db.getClient();
        try {
            await client.query('BEGIN');
            if (deltaTractores.length > 0) {
                await client.query(`
                    UPDATE public.tractores AS t
                    SET
                      vtv = CASE WHEN x->>'vtv' IS NULL OR x->>'vtv' = '' THEN NULL ELSE (x->>'vtv')::date END,
                      mas = CASE WHEN x->>'mas' IS NULL OR x->>'mas' = '' THEN NULL ELSE (x->>'mas')::date END,
                      actualizado_el = NOW()
                    FROM jsonb_array_elements($1::jsonb) AS x
                    WHERE t.id = (x->>'id')::uuid
                `, [JSON.stringify(deltaTractores)]);
            }
            if (deltaSemis.length > 0) {
                await client.query(`
                    UPDATE public.semis AS s
                    SET
                      vtv = CASE WHEN x->>'vtv' IS NULL OR x->>'vtv' = '' THEN NULL ELSE (x->>'vtv')::date END,
                      mas = CASE WHEN x->>'mas' IS NULL OR x->>'mas' = '' THEN NULL ELSE (x->>'mas')::date END,
                      esp_es = NULLIF(x->>'esp_es', ''),
                      vi = NULLIF(x->>'vi', ''),
                      ve = NULLIF(x->>'ve', ''),
                      actualizado_el = NOW()
                    FROM jsonb_array_elements($1::jsonb) AS x
                    WHERE s.id = (x->>'id')::uuid
                `, [JSON.stringify(deltaSemis)]);
            }
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return {
        success: true,
        particion: 'P13_VENCIMIENTOS_FLOTA',
        tabName,
        patentes_unicas: dedupeMap.size,
        tractores_modificados: deltaTractores.length,
        semis_modificados: deltaSemis.length,
        omitidos,
        fuera_flota: fueraFlota,
        ms: Date.now() - t0
    };
}

// ============================================================================
// PARTICIÓN 15: HUMAND CONTROL PENDIENTES (-> chofer_documentacion.nivel_prioridad)
// ============================================================================
function normalizePrioridad(val) {
    if (!val) return null;
    const clean = String(val).trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (clean.includes('critica')) return 'critica';
    if (clean.includes('alta')) return 'alta';
    if (clean.includes('media')) return 'media';
    if (clean.includes('baja')) return 'baja';
    return clean || null;
}

function getValCaseInsensitive(row, candidates) {
    for (const c of candidates) {
        if (row[c] !== undefined && row[c] !== null && String(row[c]).trim() !== '') {
            return String(row[c]).trim();
        }
    }
    const keys = Object.keys(row);
    for (const c of candidates) {
        const k = keys.find(k => k.trim().toLowerCase() === c.toLowerCase());
        if (k && row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') {
            return String(row[k]).trim();
        }
    }
    return '';
}

async function sincronizarHumandPendientes() {
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const cfg = getSheetConfig();
    const spreadsheetId = cfg.permanente.humandPendientesId;
    const tabName = cfg.permanente.humandPendientesTab;

    const [pgRes, rawRows] = await Promise.all([
        db.query(`
            SELECT
              (SELECT json_agg(json_build_object('id', id, 'nombre', UPPER(TRIM(nombre)), 'legajo', legajo))
               FROM public.choferes WHERE nombre IS NOT NULL) AS choferes,
              (SELECT COALESCE(json_agg(json_build_object(
                  'chofer_id', chofer_id,
                  'cuil', cuil,
                  'dni', dni,
                  'nivel_prioridad', nivel_prioridad
                )), '[]'::json)
               FROM public.chofer_documentacion) AS preexistentes
        `),
        fetchRangoStrict(spreadsheetId, `'${tabName}'!A7:Z500`)
    ]);

    const dbChoferes = pgRes.rows[0]?.choferes || [];
    const preexistentes = pgRes.rows[0]?.preexistentes || [];
    const preMap = new Map();
    preexistentes.forEach(p => { if (p?.chofer_id) preMap.set(p.chofer_id, p); });

    const resolver = buildChoferResolver(dbChoferes, preexistentes);
    const objRows = matrixToObjects(rawRows, 0);

    const modifiedList = [];
    let matchedCuit = 0;
    let matchedName = 0;
    let unchanged = 0;
    let unmatched = 0;

    for (const row of objRows) {
        const rawCuit = getValCaseInsensitive(row, ['Usuario / CUIT', 'cuit', 'cuil', 'dni']);
        const rawNombre = getValCaseInsensitive(row, ['Chofer', 'nombre', 'apellido y nombre']);
        const rawPrio = getValCaseInsensitive(row, ['Nivel de Prioridad', 'prioridad', 'nivel prioridad']);
        if (!rawCuit && !rawNombre) continue;

        const { chofer: matched, method } = resolver.resolveByCuitOrName(rawCuit, rawNombre);
        if (!matched) {
            unmatched++;
            continue;
        }
        if (method === 'cuit' || method === 'dni') matchedCuit++;
        else matchedName++;

        const newPrio = normalizePrioridad(rawPrio);
        const prev = preMap.get(matched.id);
        const prevPrio = prev?.nivel_prioridad ? String(prev.nivel_prioridad).trim().toLowerCase() : null;

        if (prevPrio === (newPrio ? newPrio.toLowerCase() : null)) {
            unchanged++;
        } else {
            modifiedList.push({
                chofer_id: matched.id,
                nivel_prioridad: newPrio,
                cuil: cleanCuil(rawCuit),
                dni: cleanDni(rawCuit)
            });
        }
    }

    if (modifiedList.length > 0) {
        await db.query(`
            INSERT INTO public.chofer_documentacion (
              chofer_id, nivel_prioridad, cuil, dni, actualizado_el
            )
            SELECT DISTINCT ON ((x->>'chofer_id')::uuid)
              (x->>'chofer_id')::uuid,
              x->>'nivel_prioridad',
              NULLIF(x->>'cuil', ''),
              NULLIF(x->>'dni', ''),
              NOW()
            FROM jsonb_array_elements($1::jsonb) AS x
            ON CONFLICT (chofer_id) DO UPDATE SET
              nivel_prioridad = EXCLUDED.nivel_prioridad,
              cuil = COALESCE(public.chofer_documentacion.cuil, EXCLUDED.cuil),
              dni = COALESCE(public.chofer_documentacion.dni, EXCLUDED.dni),
              actualizado_el = NOW()
        `, [JSON.stringify(modifiedList)]);
    }

    return {
        success: true,
        particion: 'P15_HUMAND_PENDIENTES',
        tabName,
        total_rows: objRows.length,
        matched_cuit: matchedCuit,
        matched_name: matchedName,
        modificados: modifiedList.length,
        omitidos: unchanged,
        unmatched,
        ms: Date.now() - t0
    };
}

// ============================================================================
// ORQUESTADOR DIARIO (P1-4, P13, P15) — Secuencial por dependencias + Retries
// ============================================================================
async function sincronizarCatalogoFlotaDiario(options = {}) {
    const retryDelaysMs = Array.isArray(options.retryDelaysMs) ? options.retryDelaysMs : [30000, 120000];
    const t0 = Date.now();
    const resultados = {};
    const fallidas = [];

    console.log('🌅 [Catálogo Diario P1-4, P13, P15] Iniciando barrido diario secuencial (sin timeout)...');

    // 1. P1 Choferes (base para P15)
    try {
        resultados.particion_1 = await withRetries('P1 Choferes', sincronizarChoferes, retryDelaysMs);
    } catch (err) {
        resultados.particion_1 = { success: false, error: err.message };
        fallidas.push('1');
    }

    // Lectura única compartida de Movimientos A1:F350 para P2, P3 y P4
    let sharedMov = null;
    try {
        sharedMov = await withRetries('Lectura Movimientos A1:F350', leerFilasMovimientosCatalogo, retryDelaysMs);
    } catch (err) {
        console.error('❌ [Catálogo Diario] No se pudo leer Movimientos A1:F350:', err.message);
    }

    // 2. P2 Tractores
    try {
        resultados.particion_2 = await withRetries('P2 Tractores', () => sincronizarTractores(sharedMov), retryDelaysMs);
    } catch (err) {
        resultados.particion_2 = { success: false, error: err.message };
        fallidas.push('2');
    }

    // 3. P3 Semis
    try {
        resultados.particion_3 = await withRetries('P3 Semis', () => sincronizarSemis(sharedMov), retryDelaysMs);
    } catch (err) {
        resultados.particion_3 = { success: false, error: err.message };
        fallidas.push('3');
    }

    // 4. P4 Unidades (depende de P2 y P3)
    try {
        resultados.particion_4 = await withRetries('P4 Unidades', () => sincronizarUnidades(sharedMov), retryDelaysMs);
    } catch (err) {
        resultados.particion_4 = { success: false, error: err.message };
        fallidas.push('4');
    }

    // 5. P13 Vencimientos Flota (depende de P2 y P3)
    try {
        resultados.particion_13 = await withRetries('P13 Vencimientos Flota', sincronizarVencimientosFlota, retryDelaysMs);
    } catch (err) {
        resultados.particion_13 = { success: false, error: err.message };
        fallidas.push('13');
    }

    // 6. P15 Humand Control Pendientes (depende de P1)
    try {
        resultados.particion_15 = await withRetries('P15 Humand Pendientes', sincronizarHumandPendientes, retryDelaysMs);
    } catch (err) {
        resultados.particion_15 = { success: false, error: err.message };
        fallidas.push('15');
    }

    const totalMs = Date.now() - t0;
    console.log(`✅ [Catálogo Diario P1-4, P13, P15] Finalizado en ${(totalMs / 1000).toFixed(1)}s. Fallidas: [${fallidas.join(', ') || 'ninguna'}]`);

    return {
        success: fallidas.length === 0,
        fallidas,
        totalMs,
        resultados
    };
}

module.exports = {
    sincronizarChoferes,
    sincronizarTractores,
    sincronizarSemis,
    sincronizarUnidades,
    sincronizarVencimientosFlota,
    sincronizarHumandPendientes,
    sincronizarCatalogoFlotaDiario,
    fetchRangoStrict,
    withRetries
};
