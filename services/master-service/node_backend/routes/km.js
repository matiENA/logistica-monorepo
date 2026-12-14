/**
 * routes/km.js
 * Endpoints de consulta e actualización de Kilómetros y Viajes (RAM 60 días + PostgreSQL).
 */

const express = require('express');
const db = require('../utils/db');
const {
    normalizar,
    fetchRango,
    ID_SHEET_KILOMETROS,
    TAB_SHEET_KILOMETROS,
    getFechaArgentina,
    mesesAbrev
} = require('../utils/shared');
const { isMicroservicioActivo, obtenerHistorialMicroservicio } = require('../utils/kmClient');
const { requireOperatorAuth, requireSyncTokenIfConfigured } = require('../middleware/requireAuth');
const reactivityHub = require('../utils/reactivityHub');

function formatIsoLocal(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

module.exports = function createKmRouter(cacheDatosGlobales, io) {
    const router = express.Router();

    // 1. GET /api/viajes/historial y /api/km/historial
    router.get(['/viajes/historial', '/km/historial'], async (req, res) => {
        try {
            const { chofer, desde, hasta } = req.query;
            if (!chofer) return res.status(400).json({ error: "Falta parámetro 'chofer'" });

            const nBuscado = normalizar(chofer);
            const KM_RAM_DIAS = parseInt(process.env.KM_RAM_DIAS, 10) || 60;
            const hoyArKm = getFechaArgentina();
            const limiteRamIso = formatIsoLocal(new Date(hoyArKm.getTime() - (KM_RAM_DIAS * 24 * 3600 * 1000)));

            if (desde && desde >= limiteRamIso && cacheDatosGlobales.diagramas?.nuevaSeccionViajes) {
                const viajesRam = cacheDatosGlobales.diagramas.nuevaSeccionViajes[nBuscado]
                    || (nBuscado.includes('ñ') ? cacheDatosGlobales.diagramas.nuevaSeccionViajes[nBuscado.replace(/ñ/g, 'n')] : null)
                    || {};
                const filtrados = {};
                for (const f in viajesRam) {
                    if ((!desde || f >= desde) && (!hasta || f <= hasta)) {
                        filtrados[f] = viajesRam[f];
                    }
                }
                if (Object.keys(filtrados).length > 0) {
                    return res.json({ success: true, fuente: 'RAM', data: filtrados });
                }
            }

            if (db.isConfigured()) {
                try {
                    const choferClean = String(chofer).trim();
                    let sql = `
                        SELECT fecha, dominio, km_totales, array_to_string(hoja_ruta, ', ') as hoja_ruta, id_unidad
                        FROM view_calendario_km
                        WHERE (chofer_nombre ILIKE $1 OR id_chofer::text = $2)
                    `;
                    const params = ['%' + choferClean + '%', choferClean];
                    if (desde) {
                        params.push(desde);
                        sql += ` AND fecha >= $${params.length}::date`;
                    }
                    if (hasta) {
                        params.push(hasta);
                        sql += ` AND fecha <= $${params.length}::date`;
                    }
                    sql += ' ORDER BY fecha ASC';

                    const resPg = await db.query(sql, params);
                    if (resPg.rows && resPg.rows.length > 0) {
                        const parseNum = (val) => parseFloat(String(val || '').replace(/,/g, '.').replace(/[^0-9.-]/g, '')) || 0;
                        const resultadoPg = {};
                        resPg.rows.forEach(r => {
                            const iso = r.fecha instanceof Date ? r.fecha.toISOString().split('T')[0] : String(r.fecha).split('T')[0];
                            if (!resultadoPg[iso]) {
                                resultadoPg[iso] = { id_unidad: r.id_unidad || null, dominio: (r.dominio || '').trim(), km: 0, campo: 0, hoja_ruta: [] };
                            }
                            resultadoPg[iso].km += parseNum(r.km_totales);
                            if (r.hoja_ruta) {
                                String(r.hoja_ruta).split(/[,/]/).map(s => s.trim()).filter(Boolean).forEach(h => {
                                    if (!resultadoPg[iso].hoja_ruta.includes(h)) resultadoPg[iso].hoja_ruta.push(h);
                                });
                            }
                        });
                        return res.json({ success: true, fuente: 'POSTGRES_KM', data: resultadoPg });
                    }
                } catch (dbErr) {
                    console.warn('⚠️ [KM] Error consultando view_calendario_km en Postgres, continuando a fallback:', dbErr.message);
                }
            }

            if (isMicroservicioActivo()) {
                const histMicro = await obtenerHistorialMicroservicio(chofer, desde, hasta);
                if (histMicro && histMicro.success && Object.keys(histMicro.data || {}).length > 0) {
                    return res.json(histMicro);
                }
            }

            let rows = await fetchRango(ID_SHEET_KILOMETROS, `'${TAB_SHEET_KILOMETROS}'!A2:AF`);
            if (!rows || rows.length === 0) {
                rows = await fetchRango(ID_SHEET_KILOMETROS, "'KM'!A2:T");
            }
            const parseNum = (val) => {
                if (!val) return 0;
                let s = String(val).trim();
                if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, '');
                else s = s.replace(/,/g, '.');
                return parseFloat(s.replace(/[^0-9.-]/g, '')) || 0;
            };
            const resultado = {};

            rows.forEach(row => {
                const fRaw = row[1], nRaw = row[2];
                if (!fRaw || !nRaw) return;
                const norm = normalizar(nRaw);
                if (norm !== nBuscado && norm.replace(/ñ/g, 'n') !== nBuscado.replace(/ñ/g, 'n')) return;

                let dObj;
                const parts = String(fRaw).split(' ')[0].split(/[\/\-]/);
                if (parts.length >= 3) {
                    const aa = parts[2].length === 2 ? '20' + parts[2] : parts[2];
                    dObj = new Date(aa, parseInt(parts[1], 10) - 1, parts[0]);
                } else {
                    dObj = new Date(fRaw);
                }
                if (isNaN(dObj.getTime())) return;
                const isoDate = formatIsoLocal(dObj);

                if ((!desde || isoDate >= desde) && (!hasta || isoDate <= hasta)) {
                    const km = parseNum(row[30]) > 0 ? parseNum(row[30]) : (parseNum(row[17]) > 0 ? parseNum(row[17]) : (parseNum(row[16]) > 0 ? parseNum(row[16]) : parseNum(row[7])));
                    const campo = parseNum(row[5]);
                    const hojaStr = String(row[19] || '').trim();
                    if (!resultado[isoDate]) resultado[isoDate] = { dominio: String(row[0] || '').trim(), km: 0, campo: 0, hoja_ruta: [] };
                    resultado[isoDate].km += km;
                    resultado[isoDate].campo += campo;
                    if (hojaStr) {
                        hojaStr.split(',').map(s => s.trim()).filter(Boolean).forEach(h => {
                            if (!resultado[isoDate].hoja_ruta.includes(h)) resultado[isoDate].hoja_ruta.push(h);
                        });
                    }
                }
            });

            return res.json({ success: true, fuente: 'COLD_STORAGE', data: resultado });
        } catch (e) {
            return res.status(500).json({ success: false, error: e.message });
        }
    });

    // 2. POST /api/webhook/km-updated
    router.post('/webhook/km-updated', requireSyncTokenIfConfigured, async (req, res) => {
        try {
            const { actualizarSubnodosKm } = require('../cache/builder');
            const ok = await actualizarSubnodosKm(cacheDatosGlobales, io);
            reactivityHub.emitInvalidation({ scope: 'km' });
            return res.json({ success: ok, message: ok ? 'Subnodos actualizados y broadcast emitido' : 'No se pudo actualizar subnodos' });
        } catch (e) {
            return res.status(500).json({ success: false, error: e.message });
        }
    });

    // 3. GET /api/km/status
    router.get('/km/status', async (req, res) => {
        try {
            const KM_RAM_DIAS = parseInt(process.env.KM_RAM_DIAS, 10) || 60;
            const ram = cacheDatosGlobales.diagramas?.nuevaSeccionViajes || {};
            const choferesEnRam = Object.keys(ram).length;
            let dbMetrics = null;
            if (db.isConfigured()) {
                try {
                    const countRes = await db.query(`
                        SELECT COUNT(*)::int as total_registros,
                               MIN(fecha)::text as fecha_minima,
                               MAX(fecha)::text as fecha_maxima
                        FROM view_calendario_km
                    `);
                    dbMetrics = countRes.rows[0];
                } catch (e) {
                    dbMetrics = { error: e.message };
                }
            }
            return res.json({
                success: true,
                ram: {
                    ventanaDias: KM_RAM_DIAS,
                    choferesConViajes: choferesEnRam,
                    estado: choferesEnRam > 0 ? 'OPERATIVO' : 'POSTGRES_DIRECT'
                },
                database: dbMetrics
            });
        } catch (err) {
            return res.status(500).json({ success: false, error: err.message });
        }
    });

    // 4. GET /api/km/recientes y /api/km/viajes
    router.get(['/km/recientes', '/km/viajes'], (req, res) => {
        const chofer = req.query.chofer;
        const viajesRam = (cacheDatosGlobales.diagramas && cacheDatosGlobales.diagramas.nuevaSeccionViajes) || {};
        if (chofer) {
            const n = normalizar(chofer);
            let data = viajesRam[n] || (n.includes('ñ') ? viajesRam[n.replace(/ñ/g, 'n')] : null);
            if (!data) {
                const matchKey = Object.keys(viajesRam).find(k => k.includes(n));
                if (matchKey) data = viajesRam[matchKey];
            }
            return res.json({ success: true, chofer: n, fuente: 'RAM_60D', viajes: data || {} });
        }
        return res.json({
            success: true,
            fuente: 'RAM_60D',
            choferesCount: Object.keys(viajesRam).length,
            viajes: viajesRam
        });
    });

    // 5. GET /api/km/viajes/:chofer
    router.get('/km/viajes/:chofer', (req, res) => {
        const n = normalizar(req.params.chofer);
        const viajesRam = (cacheDatosGlobales.diagramas && cacheDatosGlobales.diagramas.nuevaSeccionViajes) || {};
        let data = viajesRam[n] || (n.includes('ñ') ? viajesRam[n.replace(/ñ/g, 'n')] : null);
        if (!data) {
            const matchKey = Object.keys(viajesRam).find(k => k.includes(n));
            if (matchKey) data = viajesRam[matchKey];
        }
        return res.json({ success: true, chofer: n, fuente: 'RAM_60D', viajes: data || {} });
    });

    // 6. GET /api/km/rango
    router.get('/km/rango', async (req, res) => {
        try {
            const { desde, hasta, chofer } = req.query;
            if (!desde || !hasta) return res.status(400).json({ success: false, error: "Faltan parámetros 'desde' y 'hasta'" });
            const KM_RAM_DIAS = parseInt(process.env.KM_RAM_DIAS, 10) || 60;
            const hoyArKm = getFechaArgentina();
            const limiteRamIso = formatIsoLocal(new Date(hoyArKm.getTime() - (KM_RAM_DIAS * 24 * 3600 * 1000)));

            if (desde >= limiteRamIso && cacheDatosGlobales.diagramas?.nuevaSeccionViajes) {
                const ram = cacheDatosGlobales.diagramas.nuevaSeccionViajes;
                const filtrados = {};
                if (chofer) {
                    const n = normalizar(chofer);
                    const chViajes = ram[n] || (n.includes('ñ') ? ram[n.replace(/ñ/g, 'n')] : {}) || {};
                    filtrados[n] = {};
                    for (const f in chViajes) {
                        if (f >= desde && f <= hasta) filtrados[n][f] = chViajes[f];
                    }
                } else {
                    for (const ch in ram) {
                        for (const f in ram[ch]) {
                            if (f >= desde && f <= hasta) {
                                if (!filtrados[ch]) filtrados[ch] = {};
                                filtrados[ch][f] = ram[ch][f];
                            }
                        }
                    }
                }
                return res.json({ success: true, fuente: 'RAM', data: filtrados });
            }

            if (db.isConfigured()) {
                let sql = `
                    SELECT TO_CHAR(fecha, 'YYYY-MM-DD') AS fecha, dominio, chofer_nombre, km_totales, array_to_string(hoja_ruta, ', ') AS hoja_ruta, id_unidad
                    FROM view_calendario_km
                    WHERE fecha >= $1::date AND fecha <= $2::date
                `;
                const params = [desde, hasta];
                if (chofer) {
                    params.push('%' + String(chofer).trim() + '%');
                    sql += ` AND chofer_nombre ILIKE $${params.length}`;
                }
                sql += ' ORDER BY fecha ASC';

                const resPg = await db.query(sql, params);
                const parseNum = (val) => parseFloat(String(val || '').replace(/,/g, '.').replace(/[^0-9.-]/g, '')) || 0;
                const resultado = {};
                resPg.rows.forEach(r => {
                    if (!r.chofer_nombre) return;
                    const n = normalizar(r.chofer_nombre);
                    if (!resultado[n]) resultado[n] = {};
                    if (!resultado[n][r.fecha]) resultado[n][r.fecha] = { id_unidad: r.id_unidad || null, dominio: (r.dominio || '').trim(), km: 0, campo: 0, hoja_ruta: [] };
                    resultado[n][r.fecha].km += parseNum(r.km_totales);
                    resultado[n][r.fecha].km = parseFloat(resultado[n][r.fecha].km.toFixed(2));
                    if (r.hoja_ruta) {
                        String(r.hoja_ruta).split(/[,/]/).map(s => s.trim()).filter(Boolean).forEach(h => {
                            if (!resultado[n][r.fecha].hoja_ruta.includes(h)) resultado[n][r.fecha].hoja_ruta.push(h);
                        });
                    }
                });
                return res.json({ success: true, fuente: 'POSTGRES_KM', data: resultado });
            }

            return res.status(503).json({ success: false, error: 'Base de datos no disponible para consultas fuera de RAM' });
        } catch (err) {
            return res.status(500).json({ success: false, error: err.message });
        }
    });

    // 7. GET /api/km/calendario y /api/viajes/calendario
    router.get(['/km/calendario', '/viajes/calendario'], async (req, res) => {
        try {
            const { mes, chofer, desde, hasta } = req.query;
            if (!db.isConfigured()) {
                return res.status(503).json({ success: false, error: 'Base de datos PostgreSQL no configurada' });
            }

            if (mes) {
                let sql = 'SELECT mes, id_chofer, chofer_nombre, legajo, total_km_mes, dias_activos, viajes_dia FROM view_calendario_mes_km WHERE mes = $1';
                const params = [mes];
                if (chofer) {
                    params.push('%' + String(chofer).trim() + '%');
                    sql += ` AND (chofer_nombre ILIKE $${params.length} OR id_chofer::text = $${params.length})`;
                }
                sql += ' ORDER BY chofer_nombre ASC';
                const resView = await db.query(sql, params);
                return res.json({ success: true, fuente: 'VIEW_CALENDARIO_MES_KM', count: resView.rows.length, data: resView.rows });
            }

            let sql = `
                SELECT TO_CHAR(fecha, 'YYYY-MM-DD') AS fecha, id_chofer, chofer_nombre, legajo, id_unidad, n_ute, dominio, km, cant_viajes, hoja_ruta
                FROM view_calendario_km
                WHERE 1=1
            `;
            const params = [];
            if (desde) {
                params.push(desde);
                sql += ` AND fecha >= $${params.length}::date`;
            }
            if (hasta) {
                params.push(hasta);
                sql += ` AND fecha <= $${params.length}::date`;
            }
            if (chofer) {
                params.push('%' + String(chofer).trim() + '%');
                sql += ` AND (chofer_nombre ILIKE $${params.length} OR id_chofer::text = $${params.length})`;
            }
            sql += ' ORDER BY fecha ASC, chofer_nombre ASC';
            const resView = await db.query(sql, params);
            return res.json({ success: true, fuente: 'VIEW_CALENDARIO_KM', count: resView.rows.length, data: resView.rows });
        } catch (err) {
            return res.status(500).json({ success: false, error: err.message });
        }
    });

    // 8. POST /api/km/hoja-ruta — Persistencia real en PostgreSQL (choferes_km_mensual.dias_km) + RAM
    router.post('/km/hoja-ruta', requireOperatorAuth, async (req, res) => {
        try {
            const { chofer, choferId, fecha, hoja_ruta, startIso, endIso, nombre, hojas } = req.body || {};
            const identChofer = choferId || chofer || nombre;
            const fInicio = fecha || startIso;
            const fFin = fecha || endIso || startIso;
            const hrArray = (Array.isArray(hojas) ? hojas : (hoja_ruta ? [hoja_ruta] : []))
                .map(s => String(s || '').trim())
                .filter(Boolean);

            if (!identChofer || !fInicio || hrArray.length === 0) {
                return res.status(400).json({ success: false, error: 'Faltan datos obligatorios (chofer/choferId, fecha/startIso, hoja_ruta/hojas)' });
            }

            const hrStr = hrArray.join(', ');
            const cur = new Date(fInicio + 'T12:00:00');
            const fin = new Date(fFin + 'T12:00:00');
            if (isNaN(cur.getTime()) || isNaN(fin.getTime()) || cur > fin) {
                return res.status(400).json({ success: false, error: 'Rango de fechas inválido.' });
            }

            const fechasIso = [];
            for (let d = new Date(cur); d <= fin; d.setDate(d.getDate() + 1)) {
                fechasIso.push(formatIsoLocal(d));
            }

            let targetChoferId = null;
            if (db.isConfigured()) {
                const chRes = await db.query(
                    `SELECT id, nombre FROM public.choferes
                     WHERE id::text = $1 OR UPPER(TRIM(nombre)) ILIKE $2
                     LIMIT 1`,
                    [String(identChofer).trim(), `%${String(identChofer).trim()}%`]
                );
                targetChoferId = chRes.rows[0]?.id || null;

                if (targetChoferId) {
                    const porMes = new Map();
                    for (const iso of fechasIso) {
                        const [yyStr, mmStr] = iso.split('-');
                        const anio = parseInt(yyStr, 10);
                        const mesNumero = parseInt(mmStr, 10);
                        const mesTab = `${mesesAbrev[mesNumero - 1]}-${yyStr.slice(-2)}`;
                        if (!porMes.has(mesTab)) porMes.set(mesTab, { anio, mesNumero, mesTab, fechas: [] });
                        porMes.get(mesTab).fechas.push(iso);
                    }

                    for (const bucket of porMes.values()) {
                        const ex = await db.query(
                            'SELECT dias_km FROM public.choferes_km_mensual WHERE chofer_id = $1::uuid AND mes_tab = $2 LIMIT 1',
                            [targetChoferId, bucket.mesTab]
                        );
                        const diasKm = (ex.rows[0]?.dias_km && typeof ex.rows[0].dias_km === 'object') ? { ...ex.rows[0].dias_km } : {};
                        for (const iso of bucket.fechas) {
                            const prev = diasKm[iso] || { km: 0, hr: '' };
                            const existingParts = String(prev.hr || '').split(',').map(s => s.trim()).filter(Boolean);
                            for (const h of hrArray) {
                                if (!existingParts.includes(h)) existingParts.push(h);
                            }
                            diasKm[iso] = { ...prev, hr: existingParts.join(', ') };
                        }

                        await db.query(
                            `INSERT INTO public.choferes_km_mensual (
                                chofer_id, mes_tab, anio, mes_numero, km_mes_total, cant_viajes, dias_km, actualizado_el
                             ) VALUES ($1::uuid, $2, $3, $4, 0, 0, $5::jsonb, NOW())
                             ON CONFLICT (chofer_id, mes_tab)
                             DO UPDATE SET dias_km = EXCLUDED.dias_km, actualizado_el = NOW()`,
                            [targetChoferId, bucket.mesTab, bucket.anio, bucket.mesNumero, JSON.stringify(diasKm)]
                        );
                    }
                }
            }

            // Actualizar RAM si estuviera activa
            const n = normalizar(String(identChofer));
            if (cacheDatosGlobales.diagramas?.nuevaSeccionViajes) {
                if (!cacheDatosGlobales.diagramas.nuevaSeccionViajes[n]) cacheDatosGlobales.diagramas.nuevaSeccionViajes[n] = {};
                for (const iso of fechasIso) {
                    if (!cacheDatosGlobales.diagramas.nuevaSeccionViajes[n][iso]) {
                        cacheDatosGlobales.diagramas.nuevaSeccionViajes[n][iso] = { dominio: '', km: 0, campo: 0, hoja_ruta: [] };
                    }
                    const target = cacheDatosGlobales.diagramas.nuevaSeccionViajes[n][iso];
                    hrArray.forEach(h => { if (!target.hoja_ruta.includes(h)) target.hoja_ruta.push(h); });
                }
            }

            reactivityHub.emitInvalidation({ scope: 'km', choferId: targetChoferId });
            return res.json({
                success: true,
                persistedInDb: Boolean(targetChoferId),
                choferId: targetChoferId,
                hoja_ruta: hrStr,
                message: targetChoferId
                    ? 'Hoja de ruta persistida en PostgreSQL'
                    : 'Hoja de ruta actualizada en memoria (chofer no hallado en PostgreSQL)'
            });
        } catch (err) {
            return res.status(500).json({ success: false, error: err.message });
        }
    });

    // 9. GET /api/km/resumen
    router.get('/km/resumen', async (req, res) => {
        try {
            const ram = cacheDatosGlobales.diagramas?.nuevaSeccionViajes || {};
            const choferesCount = Object.keys(ram).length;
            let totalKm = 0;
            let totalViajes = 0;
            for (const ch in ram) {
                for (const f in ram[ch]) {
                    totalViajes++;
                    totalKm += (ram[ch][f].km || 0);
                }
            }
            let totalesDb = null;
            if (db.isConfigured()) {
                try {
                    const rDb = await db.query(`
                        SELECT
                            COUNT(*)::int as total_viajes,
                            ROUND(SUM(km_totales))::float as total_kms_flota,
                            COUNT(DISTINCT chofer_nombre)::int as total_choferes
                        FROM public.view_calendario_km;
                    `);
                    totalesDb = rDb.rows[0];
                } catch (eDb) {
                    console.warn('⚠️ Error consultando agregados en Supabase:', eDb.message);
                }
            }
            return res.json({
                success: true,
                resumen: {
                    total_kms_flota: totalesDb ? totalesDb.total_kms_flota : +totalKm.toFixed(2),
                    total_viajes: totalesDb ? totalesDb.total_viajes : totalViajes,
                    total_choferes: totalesDb ? totalesDb.total_choferes : choferesCount,
                    totales_ram: {
                        total_kms: +totalKm.toFixed(2),
                        total_viajes: totalViajes,
                        choferes: choferesCount
                    }
                }
            });
        } catch (e) {
            return res.status(500).json({ success: false, error: e.message });
        }
    });

    return router;
};
