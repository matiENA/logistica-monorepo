/**
 * sync/documentacionObsSync.js — Bloque Docs & Observaciones: Particiones 10, 11 y 12
 *
 * - P10: Vencimientos Conductores ('VENCIMIENTOS'!A4:G350 -> public.chofer_documentacion)
 * - P11: Control Periódicos ('PERIODICOS'!A4:L350 -> public.chofer_documentacion)
 * - P12: Observaciones Conductores ('Movimientos'!A6:H1500 -> public.chofer_observaciones)
 *
 * Arquitectura Zero-Ingest (/db-perf-review):
 * - Cero GAS (Google Apps Script): 100% en Render/Node.
 * - Detecta ediciones manuales, copy-paste y fórmulas (IMPORTRANGE / VLOOKUP / QUERY)
 *   porque lee valores evaluados desde Google Sheets API.
 * - SHA-256 Hash Gate en RAM: si las celdas no cambiaron respecto al último barrido,
 *   retorna { skipped: true } con 0 queries a PostgreSQL, 0 bytes de Egress y 0 Log Ingestion.
 * - Cuando hay delta real, escribe vía PostgreSQL Pooler (db.query :6543, 0 PostgREST).
 * - Sin timeout artificial.
 */

const crypto = require('crypto');
const db = require('../utils/db');
const { getSheetConfig } = require('../utils/sheetsConfig');
const { fetchRangoStrict } = require('./catalogoFlotaSync');
const {
    buildChoferResolver,
    cleanDni,
    cleanCuil,
    normText,
    parseFechaFlexible,
    matrixToObjects
} = require('../utils/fuzzyChofer');

// Hash Gate en RAM (< 1 KB total)
const lastContentHash = {
    p10: null,
    p11: null,
    p12: null
};

function computeRowsHash(rawRows) {
    return crypto.createHash('sha256').update(JSON.stringify(rawRows || [])).digest('hex');
}

function getHashState() {
    return { ...lastContentHash };
}

// ============================================================================
// PARTICIÓN 10: VENCIMIENTOS CONDUCTORES (Habilitaciones)
// ============================================================================
async function sincronizarVencimientosConductores(options = {}) {
    const { force = false } = options;
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const cfg = getSheetConfig();
    const spreadsheetId = cfg.permanente.vencimientosConductoresId;
    const tabName = cfg.permanente.vencimientosConductoresTab;

    // 1. Leer Google Sheets (gratis, cubre manual + copy-paste + fórmulas)
    const rawRows = await fetchRangoStrict(spreadsheetId, `'${tabName}'!A4:G350`);
    const hash = computeRowsHash(rawRows);

    // 2. SHA-256 Hash Gate en RAM -> 0 queries a Supabase si no cambió nada
    if (!force && lastContentHash.p10 === hash) {
        return {
            success: true,
            particion: 'P10_VENCIMIENTOS',
            skipped: true,
            reason: 'hash_unchanged',
            hash: hash.slice(0, 12),
            ms: Date.now() - t0
        };
    }

    // 3. Consultar Postgres solo cuando hubo cambio real (o primer arranque / force)
    const pgRes = await db.query(`
        SELECT
          (SELECT json_agg(json_build_object('id', id, 'nombre', UPPER(TRIM(nombre)), 'legajo', legajo))
           FROM public.choferes WHERE nombre IS NOT NULL) AS choferes,
          (SELECT COALESCE(json_agg(json_build_object(
              'chofer_id', chofer_id,
              'dni', dni,
              'venc_cargas_peligrosas', venc_cargas_peligrosas::text,
              'venc_licencia_nacional', venc_licencia_nacional::text,
              'venc_psicofisico', venc_psicofisico::text,
              'obs_documentacion', obs_documentacion
            )), '[]'::json)
           FROM public.chofer_documentacion) AS preexistentes
    `);

    const dbChoferes = pgRes.rows[0]?.choferes || [];
    const preexistentes = pgRes.rows[0]?.preexistentes || [];
    const preMap = new Map();
    preexistentes.forEach(p => { if (p?.chofer_id) preMap.set(p.chofer_id, p); });

    const resolver = buildChoferResolver(dbChoferes);
    const rows = matrixToObjects(rawRows, 0);

    const itemsMap = new Map();
    let omitidos = 0;
    let procesados = 0;
    let descartados = 0;

    for (const row of rows) {
        const rawNom = row['APELLIDO - NOMBRE'] ?? row['APELLIDO Y NOMBRE'] ?? row.nombre ?? row['1'] ?? '';
        const rawDni = row['DNI'] ?? row.dni ?? row['2'] ?? '';
        const rawCargas = row['CURSO DE MERCANCIAS PELIGROSAS'] ?? row.cargas_peligrosas ?? row['3'] ?? '';
        const rawLic = row['LICENCIA NACIONAL DE CONDUCIR'] ?? row.licencia ?? row['4'] ?? '';
        const rawPsico = row['PSICOFISICOS'] ?? row.psicofisico ?? row['5'] ?? '';
        const rawObs = row['OBSERVACIONES'] ?? row.observaciones ?? row['6'] ?? '';

        if (!rawNom && !rawDni) continue;

        const chofer = resolver.resolveByName(rawNom);
        if (!chofer) {
            descartados++;
            continue;
        }
        procesados++;

        const cleanDniVal = cleanDni(rawDni);
        const parsedCargas = parseFechaFlexible(rawCargas);
        const parsedLic = parseFechaFlexible(rawLic);
        const parsedPsico = parseFechaFlexible(rawPsico);
        const cleanObs = normText(rawObs);

        const pre = preMap.get(chofer.id);
        if (pre) {
            const sameDni = (!cleanDniVal || pre.dni === cleanDniVal);
            const sameCargas = (pre.venc_cargas_peligrosas === parsedCargas);
            const sameLic = (pre.venc_licencia_nacional === parsedLic);
            const samePsico = (pre.venc_psicofisico === parsedPsico);
            const sameObs = (!cleanObs || cleanObs === '-' || (pre.obs_documentacion && pre.obs_documentacion.includes(cleanObs)));
            if (sameDni && sameCargas && sameLic && samePsico && sameObs) {
                omitidos++;
                continue;
            }
        }

        if (itemsMap.has(chofer.id)) {
            const cur = itemsMap.get(chofer.id);
            itemsMap.set(chofer.id, {
                chofer_id: chofer.id,
                dni: cleanDniVal || cur.dni,
                venc_cargas_peligrosas: parsedCargas || cur.venc_cargas_peligrosas,
                venc_licencia_nacional: parsedLic || cur.venc_licencia_nacional,
                venc_psicofisico: parsedPsico || cur.venc_psicofisico,
                obs_documentacion: (cleanObs && cleanObs !== '-') ? cleanObs : cur.obs_documentacion
            });
        } else {
            itemsMap.set(chofer.id, {
                chofer_id: chofer.id,
                dni: cleanDniVal || (pre ? pre.dni : null),
                venc_cargas_peligrosas: parsedCargas,
                venc_licencia_nacional: parsedLic,
                venc_psicofisico: parsedPsico,
                obs_documentacion: (cleanObs && cleanObs !== '-') ? cleanObs : null
            });
        }
    }

    const itemsParaUpsert = Array.from(itemsMap.values());
    if (itemsParaUpsert.length > 0) {
        await db.query(`
            INSERT INTO public.chofer_documentacion (
              chofer_id, dni, venc_cargas_peligrosas, venc_licencia_nacional, venc_psicofisico, obs_documentacion, actualizado_el
            )
            SELECT DISTINCT ON ((x->>'chofer_id')::uuid)
              (x->>'chofer_id')::uuid,
              x->>'dni',
              CASE WHEN x->>'venc_cargas_peligrosas' IS NULL OR x->>'venc_cargas_peligrosas' = '' THEN NULL ELSE (x->>'venc_cargas_peligrosas')::date END,
              CASE WHEN x->>'venc_licencia_nacional' IS NULL OR x->>'venc_licencia_nacional' = '' THEN NULL ELSE (x->>'venc_licencia_nacional')::date END,
              CASE WHEN x->>'venc_psicofisico' IS NULL OR x->>'venc_psicofisico' = '' THEN NULL ELSE (x->>'venc_psicofisico')::date END,
              x->>'obs_documentacion',
              NOW()
            FROM jsonb_array_elements($1::jsonb) AS x
            ON CONFLICT (chofer_id) DO UPDATE SET
              dni = COALESCE(EXCLUDED.dni, public.chofer_documentacion.dni),
              venc_cargas_peligrosas = EXCLUDED.venc_cargas_peligrosas,
              venc_licencia_nacional = EXCLUDED.venc_licencia_nacional,
              venc_psicofisico = EXCLUDED.venc_psicofisico,
              obs_documentacion = CASE
                WHEN public.chofer_documentacion.obs_documentacion IS NULL OR public.chofer_documentacion.obs_documentacion = ''
                THEN EXCLUDED.obs_documentacion
                WHEN EXCLUDED.obs_documentacion IS NOT NULL AND EXCLUDED.obs_documentacion != '' AND public.chofer_documentacion.obs_documentacion NOT LIKE '%' || EXCLUDED.obs_documentacion || '%'
                THEN public.chofer_documentacion.obs_documentacion || ' | ' || EXCLUDED.obs_documentacion
                ELSE public.chofer_documentacion.obs_documentacion
              END,
              actualizado_el = NOW()
        `, [JSON.stringify(itemsParaUpsert)]);
    }

    // Actualizar hash SOLO tras éxito completo
    lastContentHash.p10 = hash;

    return {
        success: true,
        particion: 'P10_VENCIMIENTOS',
        skipped: false,
        hash: hash.slice(0, 12),
        procesados,
        descartados,
        modificados: itemsParaUpsert.length,
        omitidos,
        ms: Date.now() - t0
    };
}

// ============================================================================
// PARTICIÓN 11: CONTROL PERIÓDICOS (Exámenes y Aptitud)
// ============================================================================
async function sincronizarControlPeriodicos(options = {}) {
    const { force = false } = options;
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const cfg = getSheetConfig();
    const spreadsheetId = cfg.permanente.periodicosId;
    const tabName = cfg.permanente.periodicosTab;

    const rawRows = await fetchRangoStrict(spreadsheetId, `'${tabName}'!A4:L350`);
    const hash = computeRowsHash(rawRows);

    if (!force && lastContentHash.p11 === hash) {
        return {
            success: true,
            particion: 'P11_PERIODICOS',
            skipped: true,
            reason: 'hash_unchanged',
            hash: hash.slice(0, 12),
            ms: Date.now() - t0
        };
    }

    const pgRes = await db.query(`
        SELECT
          (SELECT json_agg(json_build_object('id', id, 'nombre', UPPER(TRIM(nombre)), 'legajo', legajo))
           FROM public.choferes WHERE nombre IS NOT NULL) AS choferes,
          (SELECT COALESCE(json_agg(json_build_object(
              'chofer_id', chofer_id,
              'cuil', cuil,
              'venc_periodico', venc_periodico::text,
              'fecha_nacimiento', fecha_nacimiento::text,
              'edad', edad::float,
              'obs_documentacion', obs_documentacion
            )), '[]'::json)
           FROM public.chofer_documentacion) AS preexistentes
    `);

    const dbChoferes = pgRes.rows[0]?.choferes || [];
    const preexistentes = pgRes.rows[0]?.preexistentes || [];
    const preMap = new Map();
    preexistentes.forEach(p => { if (p?.chofer_id) preMap.set(p.chofer_id, p); });

    const resolver = buildChoferResolver(dbChoferes);
    const rows = matrixToObjects(rawRows, 0);

    const itemsMap = new Map();
    let omitidos = 0;
    let procesados = 0;
    let descartados = 0;

    for (const row of rows) {
        const rawNom = row['Apellido y Nombre'] ?? row['APELLIDO Y NOMBRE'] ?? row.nombre ?? row['1'] ?? '';
        const rawCuil = row['Cuil'] ?? row.cuil ?? row['4'] ?? '';
        const rawFecNac = row['Fec. Nac.'] ?? row.fecha_nacimiento ?? row['5'] ?? '';
        const rawEdad = row['Edad'] ?? row.edad ?? row['6'] ?? '';
        const rawVencPer = row['VENCIMIENTO'] ?? row.vencimiento ?? row['8'] ?? '';
        const rawTurnoObs = row['TURNO/OBSER'] ?? row.turno ?? row['10'] ?? '';

        if (!rawNom && !rawCuil) continue;

        const chofer = resolver.resolveByName(rawNom);
        if (!chofer) {
            descartados++;
            continue;
        }
        procesados++;

        const cleanCuilVal = cleanCuil(rawCuil);
        const parsedFecNac = parseFechaFlexible(rawFecNac);
        const parsedVencPer = parseFechaFlexible(rawVencPer);
        const cleanObs = normText(rawTurnoObs);
        let parsedEdad = null;
        if (rawEdad) {
            const num = parseFloat(String(rawEdad).replace(',', '.'));
            if (!isNaN(num)) parsedEdad = num;
        }

        const pre = preMap.get(chofer.id);
        if (pre) {
            const sameCuil = (!cleanCuilVal || pre.cuil === cleanCuilVal);
            const sameFecNac = (!parsedFecNac || pre.fecha_nacimiento === parsedFecNac);
            const sameVencPer = (pre.venc_periodico === parsedVencPer);
            const sameEdad = (parsedEdad === null || Math.abs((pre.edad || 0) - parsedEdad) < 0.1);
            const sameObs = (!cleanObs || cleanObs === '-' || (pre.obs_documentacion && pre.obs_documentacion.includes(cleanObs)));
            if (sameCuil && sameFecNac && sameVencPer && sameEdad && sameObs) {
                omitidos++;
                continue;
            }
        }

        if (itemsMap.has(chofer.id)) {
            const cur = itemsMap.get(chofer.id);
            itemsMap.set(chofer.id, {
                chofer_id: chofer.id,
                cuil: cleanCuilVal || cur.cuil,
                venc_periodico: parsedVencPer || cur.venc_periodico,
                fecha_nacimiento: parsedFecNac || cur.fecha_nacimiento,
                edad: parsedEdad !== null ? parsedEdad : cur.edad,
                obs_documentacion: (cleanObs && cleanObs !== '-') ? cleanObs : cur.obs_documentacion
            });
        } else {
            itemsMap.set(chofer.id, {
                chofer_id: chofer.id,
                cuil: cleanCuilVal || (pre ? pre.cuil : null),
                venc_periodico: parsedVencPer,
                fecha_nacimiento: parsedFecNac || (pre ? pre.fecha_nacimiento : null),
                edad: parsedEdad !== null ? parsedEdad : (pre ? pre.edad : null),
                obs_documentacion: (cleanObs && cleanObs !== '-') ? cleanObs : null
            });
        }
    }

    const itemsParaUpsert = Array.from(itemsMap.values());
    if (itemsParaUpsert.length > 0) {
        await db.query(`
            INSERT INTO public.chofer_documentacion (
              chofer_id, cuil, venc_periodico, fecha_nacimiento, edad, obs_documentacion, actualizado_el
            )
            SELECT DISTINCT ON ((x->>'chofer_id')::uuid)
              (x->>'chofer_id')::uuid,
              x->>'cuil',
              CASE WHEN x->>'venc_periodico' IS NULL OR x->>'venc_periodico' = '' THEN NULL ELSE (x->>'venc_periodico')::date END,
              CASE WHEN x->>'fecha_nacimiento' IS NULL OR x->>'fecha_nacimiento' = '' THEN NULL ELSE (x->>'fecha_nacimiento')::date END,
              CASE WHEN x->>'edad' IS NULL OR x->>'edad' = '' THEN NULL ELSE (x->>'edad')::numeric END,
              x->>'obs_documentacion',
              NOW()
            FROM jsonb_array_elements($1::jsonb) AS x
            ON CONFLICT (chofer_id) DO UPDATE SET
              cuil = COALESCE(EXCLUDED.cuil, public.chofer_documentacion.cuil),
              venc_periodico = EXCLUDED.venc_periodico,
              fecha_nacimiento = COALESCE(EXCLUDED.fecha_nacimiento, public.chofer_documentacion.fecha_nacimiento),
              edad = COALESCE(EXCLUDED.edad, public.chofer_documentacion.edad),
              obs_documentacion = CASE
                WHEN public.chofer_documentacion.obs_documentacion IS NULL OR public.chofer_documentacion.obs_documentacion = ''
                THEN EXCLUDED.obs_documentacion
                WHEN EXCLUDED.obs_documentacion IS NOT NULL AND EXCLUDED.obs_documentacion != '' AND public.chofer_documentacion.obs_documentacion NOT LIKE '%' || EXCLUDED.obs_documentacion || '%'
                THEN public.chofer_documentacion.obs_documentacion || ' | ' || EXCLUDED.obs_documentacion
                ELSE public.chofer_documentacion.obs_documentacion
              END,
              actualizado_el = NOW()
        `, [JSON.stringify(itemsParaUpsert)]);
    }

    lastContentHash.p11 = hash;

    return {
        success: true,
        particion: 'P11_PERIODICOS',
        skipped: false,
        hash: hash.slice(0, 12),
        procesados,
        descartados,
        modificados: itemsParaUpsert.length,
        omitidos,
        ms: Date.now() - t0
    };
}

// ============================================================================
// PARTICIÓN 12: OBSERVACIONES CONDUCTORES (Diffing O(1) Nuevas y Modificadas)
// ============================================================================
async function sincronizarObservacionesConductores(options = {}) {
    const { force = false } = options;
    const t0 = Date.now();
    if (!db.isConfigured()) throw new Error('PostgreSQL no configurado');

    const cfg = getSheetConfig();
    const spreadsheetId = cfg.permanente.observacionesId;
    const tabName = cfg.permanente.observacionesTab;

    const rawRows = await fetchRangoStrict(spreadsheetId, `'${tabName}'!A6:H1500`);
    const hash = computeRowsHash(rawRows);

    if (!force && lastContentHash.p12 === hash) {
        return {
            success: true,
            particion: 'P12_OBSERVACIONES',
            skipped: true,
            reason: 'hash_unchanged',
            hash: hash.slice(0, 12),
            ms: Date.now() - t0
        };
    }

    const pgRes = await db.query(`
        SELECT
          (SELECT json_agg(json_build_object('id', id, 'nombre', UPPER(TRIM(nombre))))
           FROM public.choferes WHERE nombre IS NOT NULL) AS choferes,
          (SELECT json_agg(json_build_object('unidad_id', u.id, 'tr_patente', t.patente, 'semi_patente', s.patente, 'n_ute', u.n_ute))
           FROM public.unidades u
           LEFT JOIN public.tractores t ON t.id = u.tractor_id
           LEFT JOIN public.semis s ON s.id = u.semi_id) AS unidades,
          (SELECT COALESCE(json_agg(json_build_object(
              'id', id,
              'chofer_id', chofer_id,
              'fecha', fecha::text,
              'evento', evento,
              'obs_evento', obs_evento,
              'estado', estado,
              'obs_estado', obs_estado,
              'admin_carga', admin_carga,
              'unidad_id', unidad_id
            )), '[]'::json)
           FROM public.chofer_observaciones) AS preexistentes
    `);

    const dbChoferes = pgRes.rows[0]?.choferes || [];
    const dbUnidades = pgRes.rows[0]?.unidades || [];
    const preexistentes = pgRes.rows[0]?.preexistentes || [];

    const unidadMap = new Map();
    for (const u of dbUnidades) {
        if (u.tr_patente) unidadMap.set(u.tr_patente.toUpperCase().trim(), u.unidad_id);
        if (u.semi_patente) unidadMap.set(u.semi_patente.toUpperCase().trim(), u.unidad_id);
        if (u.n_ute) unidadMap.set(u.n_ute.toUpperCase().trim(), u.unidad_id);
    }

    const preMap = new Map();
    preexistentes.forEach(obs => {
        const k = `${obs.chofer_id}__${obs.fecha}__${normText(obs.evento).toLowerCase()}__${normText(obs.obs_evento).toLowerCase()}`;
        preMap.set(k, obs);
    });

    const resolver = buildChoferResolver(dbChoferes);
    const rows = matrixToObjects(rawRows, 0);

    const nuevasEntradas = [];
    const cambiosActualizados = [];
    let sinCambios = 0;
    let procesados = 0;
    let descartados = 0;

    for (const row of rows) {
        const admin = normText(row['Administrador\nde Carga'] ?? row['Administrador de Carga'] ?? row.admin ?? row['0'] ?? '');
        const rawNom = normText(row['Chofer'] ?? row.chofer ?? row['1'] ?? '');
        const rawFecha = normText(row['Fecha'] ?? row.fecha ?? row['2'] ?? '');
        const rawUnidad = normText(row['Unidad'] ?? row.unidad ?? row['3'] ?? '');
        const evento = normText(row['Evento'] ?? row.evento ?? row['4'] ?? '');
        const obsEvento = normText(row['Obs. Evento'] ?? row.obs_evento ?? row['5'] ?? '');
        const estado = normText(row['Estado'] ?? row.estado ?? row['6'] ?? '');
        const obsEstado = normText(row['Obs. Estado'] ?? row.obs_estado ?? row['7'] ?? '');

        if (!rawNom && !evento && !obsEvento) continue;

        const chofer = resolver.resolveByName(rawNom);
        if (!chofer) {
            descartados++;
            continue;
        }
        procesados++;

        const fechaNorm = parseFechaFlexible(rawFecha);
        const unidadId = rawUnidad ? (unidadMap.get(rawUnidad.toUpperCase().replace(/\s+/g, '')) || null) : null;
        const businessKey = `${chofer.id}__${fechaNorm}__${evento.toLowerCase()}__${obsEvento.toLowerCase()}`;
        const pre = preMap.get(businessKey);

        const record = {
            chofer_id: chofer.id,
            fecha: fechaNorm,
            evento: evento || null,
            obs_evento: obsEvento || null,
            estado: estado || null,
            obs_estado: obsEstado || null,
            admin_carga: admin || null,
            unidad_id: unidadId
        };

        if (!pre) {
            const newEntry = { ...record };
            nuevasEntradas.push(newEntry);
            preMap.set(businessKey, { ...newEntry, id: 'temp-batch', _ref: newEntry });
        } else if (pre.id === 'temp-batch') {
            const same =
                normText(pre.estado) === normText(estado) &&
                normText(pre.obs_estado) === normText(obsEstado) &&
                normText(pre.admin_carga) === normText(admin) &&
                (pre.unidad_id || null) === (unidadId || null);
            if (same) {
                sinCambios++;
            } else if (pre._ref) {
                Object.assign(pre._ref, record);
                Object.assign(pre, record);
            }
        } else {
            const same =
                normText(pre.estado) === normText(estado) &&
                normText(pre.obs_estado) === normText(obsEstado) &&
                normText(pre.admin_carga) === normText(admin) &&
                (pre.unidad_id || null) === (unidadId || null);
            if (same) {
                sinCambios++;
            } else if (pre._updateRef) {
                Object.assign(pre._updateRef, record);
                Object.assign(pre, record);
            } else {
                const updEntry = { id: pre.id, ...record };
                cambiosActualizados.push(updEntry);
                Object.assign(pre, record, { _updateRef: updEntry });
            }
        }
    }

    if (nuevasEntradas.length > 0 || cambiosActualizados.length > 0) {
        const client = await db.getClient();
        try {
            await client.query('BEGIN');
            if (nuevasEntradas.length > 0) {
                await client.query(`
                    INSERT INTO public.chofer_observaciones (
                      chofer_id, fecha, evento, obs_evento, estado, obs_estado, admin_carga, unidad_id, creado_el
                    )
                    SELECT
                      (x->>'chofer_id')::uuid,
                      CASE WHEN x->>'fecha' IS NULL OR x->>'fecha' = '' THEN NULL ELSE (x->>'fecha')::date END,
                      x->>'evento',
                      x->>'obs_evento',
                      x->>'estado',
                      x->>'obs_estado',
                      x->>'admin_carga',
                      CASE WHEN x->>'unidad_id' IS NULL OR x->>'unidad_id' = '' THEN NULL ELSE (x->>'unidad_id')::uuid END,
                      NOW()
                    FROM jsonb_array_elements($1::jsonb) AS x
                `, [JSON.stringify(nuevasEntradas)]);
            }

            if (cambiosActualizados.length > 0) {
                await client.query(`
                    UPDATE public.chofer_observaciones o
                    SET
                      estado = u.estado,
                      obs_estado = u.obs_estado,
                      admin_carga = u.admin_carga,
                      unidad_id = u.unidad_id
                    FROM (
                      SELECT
                        (y->>'id')::uuid AS id,
                        y->>'estado' AS estado,
                        y->>'obs_estado' AS obs_estado,
                        y->>'admin_carga' AS admin_carga,
                        CASE WHEN y->>'unidad_id' IS NULL OR y->>'unidad_id' = '' THEN NULL ELSE (y->>'unidad_id')::uuid END AS unidad_id
                      FROM jsonb_array_elements($1::jsonb) AS y
                      WHERE (y->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    ) AS u
                    WHERE o.id = u.id
                `, [JSON.stringify(cambiosActualizados)]);
            }
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    lastContentHash.p12 = hash;

    return {
        success: true,
        particion: 'P12_OBSERVACIONES',
        skipped: false,
        hash: hash.slice(0, 12),
        procesados,
        descartados,
        nuevas: nuevasEntradas.length,
        modificadas: cambiosActualizados.length,
        omitidas: sinCambios,
        ms: Date.now() - t0
    };
}

// ============================================================================
// ORQUESTADOR BLOQUE 10-12 (Aislado por partición)
// ============================================================================
async function sincronizarDocsYObservaciones(options = {}) {
    const t0 = Date.now();
    const resultados = {};

    try {
        resultados.particion_10 = await sincronizarVencimientosConductores(options);
    } catch (err) {
        resultados.particion_10 = { success: false, error: err.message };
    }

    try {
        resultados.particion_11 = await sincronizarControlPeriodicos(options);
    } catch (err) {
        resultados.particion_11 = { success: false, error: err.message };
    }

    try {
        resultados.particion_12 = await sincronizarObservacionesConductores(options);
    } catch (err) {
        resultados.particion_12 = { success: false, error: err.message };
    }

    return {
        success: Boolean(resultados.particion_10.success && resultados.particion_11.success && resultados.particion_12.success),
        totalMs: Date.now() - t0,
        resultados
    };
}

module.exports = {
    sincronizarVencimientosConductores,
    sincronizarControlPeriodicos,
    sincronizarObservacionesConductores,
    sincronizarDocsYObservaciones,
    getHashState
};
