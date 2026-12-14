"use strict";

const { pool } = require("../db/index.js");
const {
    getGoogleJwtClient,
    resolveGoogleServiceAccountCredentials,
} = require("../../utils/shared");

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const ANDROID_CHANNEL_ID = "baseqr_asignaciones";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let warnedMissingCreds = false;

function sanitizeText(val, maxLen = 140) {
    if (val === null || val === undefined) return "";
    const clean = String(val).replace(/\s+/g, " ").trim();
    if (!clean) return "";
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function formatArShortDateTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    try {
        const parts = new Intl.DateTimeFormat("es-AR", {
            timeZone: "America/Argentina/Buenos_Aires",
            hour: "2-digit",
            minute: "2-digit",
            day: "2-digit",
            month: "2-digit",
            hour12: false,
        }).formatToParts(d);
        const get = (t) => parts.find((p) => p.type === t)?.value || "";
        const hh = get("hour");
        const mm = get("minute");
        const dd = get("day");
        const mo = get("month");
        if (hh && mm && dd && mo) return `${hh}:${mm} ${dd}/${mo}`;
    } catch (_) {
        // fallback manual UTC-3
    }
    const ar = new Date(d.getTime() - 3 * 3600000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(ar.getUTCHours())}:${pad(ar.getUTCMinutes())} ${pad(ar.getUTCDate())}/${pad(ar.getUTCMonth() + 1)}`;
}

/**
 * Construye título y cuerpo legibles para notificaciones de asignación J2 (0 UUIDs).
 */
function buildAssignmentNotificationMessage(ctx = {}) {
    const tractorPlate = sanitizeText(ctx.tractorPlate, 24);
    const semiPlate = sanitizeText(ctx.semiPlate, 24);
    const shortPlate = tractorPlate || semiPlate || sanitizeText(ctx.nUte, 24) || "Unidad";
    const plates = [tractorPlate, semiPlate].filter(Boolean).join(" / ")
        || sanitizeText(ctx.nUte, 24)
        || "Unidad asignada";

    const title = `Nueva asignación · ${plates}`;
    const bodyParts = [];
    let mobilePrimaryText = "Libre para traer";

    if (ctx.enProcesoActivo && ctx.ubicacionActualZone) {
        const currentLoc = [
            sanitizeText(ctx.ubicacionActualZone, 36),
            sanitizeText(ctx.ubicacionActualBox, 28),
        ].filter(Boolean).join(" / ");
        mobilePrimaryText = `En ${currentLoc}`;
        bodyParts.push(mobilePrimaryText);
    } else {
        bodyParts.push(mobilePrimaryText);
    }

    const lastZone = sanitizeText(ctx.salidaOrigenZone, 36);
    const lastBox = sanitizeText(ctx.salidaOrigenBox, 28);
    const lastTime = formatArShortDateTime(ctx.salidaPreviaAt);
    const lastResp = sanitizeText(ctx.salidaOrigenResponsable, 36);
    const mobileLines = [];
    if (lastZone || lastTime) {
        const lastLoc = [lastZone, lastBox].filter(Boolean).join(" / ");
        const lastSummary = [lastLoc, lastTime, lastResp].filter(Boolean).join(" · ");
        if (lastSummary) {
            bodyParts.push(`Últ.: ${lastSummary}`);
        }
        const mobileLastSummary = [lastLoc, lastTime].filter(Boolean).join(" · ");
        if (mobileLastSummary) {
            mobileLines.push(`Últ.: ${mobileLastSummary}`);
        }
    }

    const nota = sanitizeText(ctx.notaPlanificacion, 120);
    if (nota) {
        bodyParts.push(nota);
        mobileLines.push(`Nota: ${nota}`);
    }

    return {
        title,
        body: bodyParts.join(" | "),
        mobile: {
            title: sanitizeText(`${shortPlate} · Nueva asignación`, 40),
            text: mobilePrimaryText,
            lines: mobileLines,
        },
        holdId: ctx.holdId ? String(ctx.holdId) : "",
        circuitoId: ctx.circuitoId ? String(ctx.circuitoId) : "",
    };
}

/**
 * Construye título y cuerpo legibles para avisar a co-encargados con tarea pendiente al pasar a TERMINADO (0 UUIDs).
 */
function buildTerminadoPendingTaskMessage(ctx = {}) {
    const tractorPlate = sanitizeText(ctx.tractorPlate, 24);
    const semiPlate = sanitizeText(ctx.semiPlate, 24);
    const shortPlate = tractorPlate || semiPlate || sanitizeText(ctx.nUte, 24) || "Unidad";
    const plates = [tractorPlate, semiPlate].filter(Boolean).join(" / ")
        || sanitizeText(ctx.nUte, 24)
        || "Unidad";
    const zoneName = sanitizeText(ctx.zoneName, 36);
    const boxName = sanitizeText(ctx.boxName, 28);
    const actorNombre = sanitizeText(ctx.actorNombre, 36);

    const title = zoneName ? `Terminado en ${zoneName} · ${plates}` : `Terminado · ${plates}`;
    const bodyParts = [];
    const originParts = [actorNombre, boxName].filter(Boolean).join(" · ");
    if (originParts) {
        bodyParts.push(`Cerró ${originParts}`);
    }
    bodyParts.push("Tenés una tarea pendiente · Tocá para marcarla hecha");

    const mobileOrigin = actorNombre
        ? `cerró ${actorNombre}${boxName ? ` (${boxName})` : ""}`
        : boxName
            ? `(${boxName})`
            : "";
    const mobileDetail = [zoneName, mobileOrigin].filter(Boolean).join(" · ");

    return {
        title,
        body: bodyParts.join(" | "),
        mobile: {
            title: sanitizeText(`${shortPlate} · Terminado`, 40),
            text: "Tu tarea sigue pendiente · Tocá para marcarla",
            lines: mobileDetail ? [mobileDetail] : [],
        },
        procesoId: ctx.procesoId ? String(ctx.procesoId) : "",
        circuitoId: ctx.circuitoId ? String(ctx.circuitoId) : "",
        zoneName,
    };
}

/**
 * Construye título y cuerpo legibles para avisar a co-encargados cuando una unidad con su tarea pendiente
 * sale de PENDIENTE hacia EN ZONA o ingresa/cambia a un BOX (0 UUIDs, sin datos de otros usuarios).
 */
function buildCoEncargadoMovedMessage(ctx = {}) {
    const tractorPlate = sanitizeText(ctx.tractorPlate, 24);
    const semiPlate = sanitizeText(ctx.semiPlate, 24);
    const shortPlate = tractorPlate || semiPlate || sanitizeText(ctx.nUte, 24) || "Unidad";
    const plates = [tractorPlate, semiPlate].filter(Boolean).join(" / ")
        || sanitizeText(ctx.nUte, 24)
        || "Unidad";
    const zoneName = sanitizeText(ctx.zoneName, 36);
    const boxName = sanitizeText(ctx.boxName, 28);
    const boxId = ctx.boxId ? String(ctx.boxId) : "";
    const estado = ctx.estado === "afuera" ? "Afuera" : ctx.estado === "adentro" ? "Adentro" : "";
    const stage = ctx.stage === "INICIO" && boxName ? "INICIO" : "LLEGADA";

    if (stage === "INICIO") {
        const boxLoc = estado ? `${boxName} · ${estado}` : boxName;
        const boxLocShort = estado ? `${boxName} ${estado}` : boxName;
        const title = `${plates} · ${boxLoc}`;
        const body = zoneName
            ? `En ${boxLoc} (${zoneName}) · Tenés una tarea pendiente`
            : `En ${boxLoc} · Tenés una tarea pendiente`;
        return {
            title,
            body,
            mobile: {
                title: sanitizeText(`${shortPlate} · ${boxLocShort}`, 40),
                text: "Tu tarea sigue pendiente",
                lines: zoneName ? [`Zona: ${zoneName}`] : [],
            },
            procesoId: ctx.procesoId ? String(ctx.procesoId) : "",
            circuitoId: ctx.circuitoId ? String(ctx.circuitoId) : "",
            zoneName,
            boxId,
            boxName,
            stage,
        };
    }

    const title = `${plates} · En Zona`;
    const body = zoneName
        ? `En Zona (${zoneName}) · Tenés una tarea pendiente`
        : "En Zona · Tenés una tarea pendiente";
    return {
        title,
        body,
        mobile: {
            title: sanitizeText(`${shortPlate} · En Zona`, 40),
            text: "Tu tarea sigue pendiente",
            lines: zoneName ? [`Zona: ${zoneName}`] : [],
        },
        procesoId: ctx.procesoId ? String(ctx.procesoId) : "",
        circuitoId: ctx.circuitoId ? String(ctx.circuitoId) : "",
        zoneName,
        boxId: "",
        boxName: "",
        stage: "LLEGADA",
    };
}

async function registerPushToken(usuarioTallerId, fcmToken, options = {}) {
    const cleanToken = String(fcmToken || "").trim();
    if (!UUID_REGEX.test(String(usuarioTallerId || "")) || cleanToken.length < 10 || cleanToken.length > 512) {
        throw new Error("Token FCM o usuario inválido.");
    }
    const platform = sanitizeText(options.platform || "android", 24).toLowerCase() || "android";
    const appVersion = sanitizeText(options.appVersion, 48) || null;

    const res = await pool.query(
        `INSERT INTO base.push_tokens (usuario_taller_id, fcm_token, platform, app_version, updated_at)
         VALUES ($1::uuid, $2::text, $3::text, $4::text, now())
         ON CONFLICT (fcm_token)
         DO UPDATE SET
             usuario_taller_id = EXCLUDED.usuario_taller_id,
             platform = EXCLUDED.platform,
             app_version = COALESCE(EXCLUDED.app_version, base.push_tokens.app_version),
             updated_at = now()
         RETURNING id, usuario_taller_id, platform, app_version, updated_at`,
        [usuarioTallerId, cleanToken, platform, appVersion]
    );
    return res.rows[0] || null;
}

async function unregisterPushToken(fcmToken, usuarioTallerId = null) {
    const cleanToken = String(fcmToken || "").trim();
    if (!cleanToken) return { deleted: 0 };
    if (usuarioTallerId && UUID_REGEX.test(String(usuarioTallerId))) {
        const res = await pool.query(
            `DELETE FROM base.push_tokens WHERE fcm_token = $1::text AND usuario_taller_id = $2::uuid`,
            [cleanToken, usuarioTallerId]
        );
        return { deleted: res.rowCount || 0 };
    }
    const res = await pool.query(
        `DELETE FROM base.push_tokens WHERE fcm_token = $1::text`,
        [cleanToken]
    );
    return { deleted: res.rowCount || 0 };
}

function isInvalidFcmTokenError(err) {
    const status = err?.response?.status;
    if (status === 404) return true;
    const raw = JSON.stringify(err?.response?.data || err?.message || "");
    return raw.includes("UNREGISTERED") || raw.includes("registration-token-not-registered");
}

async function sendFcmNotificationToEncargados(encargadoIds, message, dataPayload) {
    const validIds = Array.from(
        new Set(
            (Array.isArray(encargadoIds) ? encargadoIds : [])
                .map((id) => String(id || "").trim())
                .filter((id) => UUID_REGEX.test(id))
        )
    );
    if (validIds.length === 0) {
        return { sent: 0, tokens: 0, skipped: true };
    }

    let tokenRows = [];
    try {
        const res = await pool.query(
            `SELECT fcm_token FROM base.push_tokens WHERE usuario_taller_id = ANY($1::uuid[])`,
            [validIds]
        );
        tokenRows = res.rows || [];
    } catch (err) {
        console.warn("⚠️ [Push FCM] Error consultando base.push_tokens:", err?.message || err);
        return { sent: 0, tokens: 0, error: err?.message || "DB_QUERY_FAILED" };
    }

    const tokens = Array.from(new Set(tokenRows.map((r) => String(r.fcm_token || "").trim()).filter(Boolean)));
    if (tokens.length === 0) {
        return { sent: 0, tokens: 0, message };
    }

    const authClient = getGoogleJwtClient([FCM_SCOPE], { optional: true });
    if (!authClient) {
        if (!warnedMissingCreds) {
            warnedMissingCreds = true;
            console.warn("⚠️ [Push FCM] Credenciales Google Service Account no configuradas; se omite envío push.");
        }
        return { sent: 0, tokens: tokens.length, error: "GOOGLE_AUTH_NOT_CONFIGURED", message };
    }

    const creds = resolveGoogleServiceAccountCredentials();
    const projectId = creds?.projectId || process.env.FIREBASE_PROJECT_ID || "ute-logistica";
    const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`;

    const mobile = message?.mobile || {
        title: message?.title || "Base QR",
        text: message?.body || "",
        lines: [],
    };
    const bodyLong = [mobile.text, ...(Array.isArray(mobile.lines) ? mobile.lines : [])]
        .filter(Boolean)
        .join("\n");
    const androidNotification = {
        channel_id: ANDROID_CHANNEL_ID,
        sound: "default",
        icon: "ic_stat_baseqr",
        color: "#047857",
        notification_priority: "PRIORITY_HIGH",
        visibility: "PUBLIC",
    };
    if (dataPayload?.holdId) {
        androidNotification.tag = String(dataPayload.holdId);
    }
    const fcmData = {
        ...dataPayload,
        title: mobile.title,
        body: mobile.text,
        bodyLong,
    };

    const deadTokens = [];
    let sent = 0;

    await Promise.allSettled(
        tokens.map(async (token) => {
            try {
                await authClient.request({
                    url: fcmUrl,
                    method: "POST",
                    data: {
                        message: {
                            token,
                            notification: {
                                title: mobile.title,
                                body: mobile.text,
                            },
                            android: {
                                priority: "HIGH",
                                notification: androidNotification,
                            },
                            data: fcmData,
                        },
                    },
                });
                sent++;
            } catch (err) {
                if (isInvalidFcmTokenError(err)) {
                    deadTokens.push(token);
                } else {
                    console.warn(
                        "⚠️ [Push FCM] Error enviando push a dispositivo:",
                        err?.response?.status || "",
                        err?.response?.data?.error?.message || err?.message || err
                    );
                }
            }
        })
    );

    if (deadTokens.length > 0) {
        try {
            await pool.query(
                `DELETE FROM base.push_tokens WHERE fcm_token = ANY($1::text[])`,
                [deadTokens]
            );
        } catch (cleanErr) {
            console.warn("⚠️ [Push FCM] Error purgando tokens inválidos:", cleanErr?.message || cleanErr);
        }
    }

    return { sent, tokens: tokens.length, purged: deadTokens.length, message };
}

async function notifyAssignedEncargados(encargadoIds, ctx = {}) {
    const message = buildAssignmentNotificationMessage(ctx);
    return sendFcmNotificationToEncargados(encargadoIds, message, {
        tab: "pendientes",
        holdId: message.holdId,
        circuitoId: message.circuitoId,
        title: message.title,
        body: message.body,
    });
}

async function notifyTerminadoPendingEncargados(encargadoIds, ctx = {}) {
    const message = buildTerminadoPendingTaskMessage(ctx);
    // holdId transporta procesoId para deep-link compatible con MainActivity.kt (tab=terminados&focusHold=<procesoId>)
    return sendFcmNotificationToEncargados(encargadoIds, message, {
        tab: "terminados",
        holdId: message.procesoId,
        procesoId: message.procesoId,
        circuitoId: message.circuitoId,
        title: message.title,
        body: message.body,
    });
}

async function notifyCoEncargadosUnitMoved(encargadoIds, ctx = {}) {
    const message = buildCoEncargadoMovedMessage(ctx);
    // holdId transporta procesoId para deep-link compatible con MainActivity.kt (tab=boxes|pendientes&focusHold=<procesoId>)
    return sendFcmNotificationToEncargados(encargadoIds, message, {
        tab: message.stage === "INICIO" ? "boxes" : "pendientes",
        holdId: message.procesoId,
        procesoId: message.procesoId,
        circuitoId: message.circuitoId,
        boxId: message.boxId,
        stage: message.stage,
        title: message.title,
        body: message.body,
    });
}

module.exports = {
    ANDROID_CHANNEL_ID,
    buildAssignmentNotificationMessage,
    buildTerminadoPendingTaskMessage,
    buildCoEncargadoMovedMessage,
    registerPushToken,
    unregisterPushToken,
    notifyAssignedEncargados,
    notifyTerminadoPendingEncargados,
    notifyCoEncargadosUnitMoved,
};
