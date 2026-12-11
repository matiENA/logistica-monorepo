const express = require('express');
const sharp = require('sharp');
const db = require('../utils/db');
const { supabase, serviceAccountAuth, ID_SPREADSHEET_MASTER } = require('../utils/shared');
const { emitirDatosSiCambiaron } = require('../cache/builder');
const { requireOperatorAuth } = require('../middleware/requireAuth');
const reactivityHub = require('../utils/reactivityHub');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rsvajuxihvmpmrmlcbul.supabase.co';

function respaldarFotoEnSheets(dniP, linkOficial) {
    if (!serviceAccountAuth || !dniP || !linkOficial) return;
    (async () => {
        try {
            const responseSheets = await serviceAccountAuth.request({
                url: `https://sheets.googleapis.com/v4/spreadsheets/${ID_SPREADSHEET_MASTER}/values/'fotos'!A:B`
            });
            const rowsFotos = responseSheets.data.values || [];
            let rIdx = -1;

            for (let i = 0; i < rowsFotos.length; i++) {
                if (String(rowsFotos[i][0]).replace(/\D/g, '') === dniP) {
                    rIdx = i + 1;
                    break;
                }
            }

            if (rIdx !== -1) {
                await serviceAccountAuth.request({
                    url: `https://sheets.googleapis.com/v4/spreadsheets/${ID_SPREADSHEET_MASTER}/values/'fotos'!B${rIdx}?valueInputOption=USER_ENTERED`,
                    method: 'PUT',
                    data: { values: [[linkOficial]] }
                });
            } else {
                await serviceAccountAuth.request({
                    url: `https://sheets.googleapis.com/v4/spreadsheets/${ID_SPREADSHEET_MASTER}/values/'fotos'!A:B:append?valueInputOption=USER_ENTERED`,
                    method: 'POST',
                    data: { values: [[dniP, linkOficial]] }
                });
            }
        } catch (sheetsErr) {
            console.warn('⚠️ [Respaldo Sheets] No se pudo guardar copia de respaldo en Sheets:', sheetsErr.message);
        }
    })().catch(() => {});
}

module.exports = function createFotosRouter(cacheDatosGlobales, io) {
    const router = express.Router();

    router.post('/', requireOperatorAuth, async (req, res) => {
        try {
            const { dni, chofer_id, fotoUrl, imagenBase64 } = req.body || {};
            const dniP = dni ? String(dni).replace(/\D/g, '') : '';

            if (!fotoUrl && (!dniP || !imagenBase64)) {
                return res.status(400).json({ success: false, error: 'Se requiere fotoUrl o bien dni + imagenBase64.' });
            }

            let linkOficial = fotoUrl || null;

            // Si se envió imagen en Base64 (flujo legacy), optimizar a WebP y subir a Supabase Storage
            if (!linkOficial) {
                const rawBase64 = imagenBase64.replace(/^data:image\/\w+;base64,/, '');
                const inputBuffer = Buffer.from(rawBase64, 'base64');

                const webpBuffer = await sharp(inputBuffer)
                    .resize(384, 512, { fit: 'cover', position: 'center' })
                    .webp({ quality: 82, effort: 4 })
                    .toBuffer();

                const fileName = `${dniP}.webp`;
                const { error: uploadError } = await supabase.storage
                    .from('choferes-fotos')
                    .upload(fileName, webpBuffer, {
                        contentType: 'image/webp',
                        upsert: true
                    });

                if (uploadError) {
                    console.error('❌ Error subiendo a Supabase Storage:', uploadError.message);
                    return res.status(500).json({ success: false, error: 'Error al almacenar foto en Supabase Storage.' });
                }

                linkOficial = `${SUPABASE_URL}/storage/v1/object/public/choferes-fotos/${fileName}?t=${Date.now()}`;
            }

            // Persistir en PostgreSQL (public.choferes) por chofer_id o por DNI
            if (db.isConfigured()) {
                try {
                    if (chofer_id) {
                        await db.query(
                            'UPDATE public.choferes SET foto = $1, actualizado_el = NOW() WHERE id::text = $2',
                            [linkOficial, String(chofer_id)]
                        );
                    } else if (dniP) {
                        await db.query(
                            `UPDATE public.choferes c
                             SET foto = $1, actualizado_el = NOW()
                             FROM public.chofer_documentacion cd
                             WHERE cd.chofer_id = c.id
                               AND regexp_replace(COALESCE(cd.dni, ''), '\\D', '', 'g') = $2`,
                            [linkOficial, dniP]
                        );
                    }
                } catch (dbErr) {
                    console.warn('⚠️ Advertencia al actualizar foto en choferes DB:', dbErr.message);
                }
            }

            // Actualizar memoria RAM si está activa
            if (cacheDatosGlobales?.diagramas && Array.isArray(cacheDatosGlobales.diagramas.diagramas)) {
                const choferObj = cacheDatosGlobales.diagramas.diagramas.find(
                    c => (chofer_id && c.id === chofer_id) || (dniP && String(c.dni || '').replace(/\D/g, '') === dniP)
                );
                if (choferObj) choferObj.foto = linkOficial;
            }
            if (cacheDatosGlobales?.choferesRouter && dniP) {
                const routerObj = Object.values(cacheDatosGlobales.choferesRouter).find(
                    c => String(c.dni || c.dniFallback || '').replace(/\D/g, '') === dniP
                );
                if (routerObj) routerObj.foto = linkOficial;
            }
            if (cacheDatosGlobales?.diagramas?.fotosImgur && dniP) {
                cacheDatosGlobales.diagramas.fotosImgur[dniP] = linkOficial;
            }

            if (cacheDatosGlobales?.diagramas) {
                emitirDatosSiCambiaron(io, cacheDatosGlobales);
            }
            reactivityHub.emitInvalidation({ scope: 'choferes', choferId: chofer_id || null });

            if (dniP) {
                respaldarFotoEnSheets(dniP, linkOficial);
            }

            return res.json({ success: true, link: linkOficial, mensaje: 'Foto optimizada (.webp) y vinculada en Supabase.' });
        } catch (error) {
            console.error('Error en procesamiento de foto:', error);
            return res.status(500).json({ success: false, error: 'Error en procesamiento de imagen.' });
        }
    });

    return router;
};
