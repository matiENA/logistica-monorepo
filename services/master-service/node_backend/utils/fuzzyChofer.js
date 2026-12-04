/**
 * utils/fuzzyChofer.js — Normalización Multi-Capa y Fuzzy Resolver Canónico (Partición 1)
 *
 * Consolida en 1 solo módulo la lógica antes duplicada en P7 (KM), P10 (Vencimientos),
 * P11 (Periódicos), P12 (Observaciones) y P15 (Humand).
 */

const STOP_WORDS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'Y', 'SAN', 'SANTA']);

const KNOWN_ALIASES = {
    'ACUNA SANTIAGO': 'ACUÑA RAFAEL SANTIAGO',
    'AGUERO ALEXIS': 'AGUERO ALEXIS DAMIAN',
    'ALANIZ CRISTIAN PAULO': 'ALANIZ CRISTIAN PAULO',
    'MENDOZA ERWIN GONZALO': 'MENDOZA REYES ERWIN GONZALO',
    'POO NARVAEZ JAIRO': 'POO NARVAEZ JAIRO BERNABE',
    'SANDOVAL DARIO': 'SANDOVAL REYES CRISTIAN EDUARDO',
    'LEONARDO ARIEL GUEVARA': 'GUEVARA LEONARDO A',
    'GUEVARA LEONARDO ARIEL': 'GUEVARA LEONARDO A',
    'RAMOS GONZALO DAVID': 'RAMOS DAVID GONZALO',
    'RAMOS DAVID GONZALO': 'RAMOS DAVID GONZALO'
};

function restoreEnie(str) {
    if (!str) return { restored: '', hadHashOrMojibake: false };
    const orig = String(str).trim();
    const hadHashOrMojibake = /#|Ã‘|Ã±|\uFFFD/.test(orig);
    const restored = orig
        .replace(/Ã‘|Ã±|\uFFFD/g, 'Ñ')
        .replace(/#/g, 'Ñ')
        .replace(/\s+/g, ' ')
        .trim();
    return { restored, hadHashOrMojibake };
}

function sanitizeNameAscii(str) {
    if (!str) return '';
    return restoreEnie(str).restored
        .replace(/[ñÑ]/g, 'N')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function getSignificantTokens(str) {
    return sanitizeNameAscii(str).split(' ').filter(t => t && !STOP_WORDS.has(t));
}

function sortedTokenKey(str) {
    return getSignificantTokens(str).slice().sort().join(' ');
}

function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
        curr[0] = i;
        const ca = a.charCodeAt(i - 1);
        for (let j = 1; j <= n; j++) {
            const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        }
        const tmp = prev; prev = curr; curr = tmp;
    }
    return prev[n];
}

function tokenSimilarity(t1, t2) {
    if (t1 === t2) return 1.0;
    const maxLen = Math.max(t1.length, t2.length);
    return maxLen === 0 ? 1.0 : 1.0 - levenshtein(t1, t2) / maxLen;
}

function cleanDigits(val) {
    if (!val) return '';
    return String(val).replace(/\D/g, '');
}

function cleanDni(val) {
    if (!val) return null;
    const digits = cleanDigits(val);
    if (digits.length === 11) return digits.substring(2, 10);
    if (digits.length >= 7 && digits.length <= 8) return digits;
    return digits || null;
}

function cleanCuil(val) {
    if (!val) return null;
    const digits = cleanDigits(val);
    if (digits.length === 11) {
        return `${digits.substring(0, 2)}-${digits.substring(2, 10)}-${digits.substring(10)}`;
    }
    return String(val).trim() || null;
}

function normText(s) {
    return String(s || '').trim().replace(/\r?\n|\r/g, ' ').replace(/\s+/g, ' ');
}

function parseFechaFlexible(str) {
    if (!str) return null;
    const s = String(str).trim();
    if (!s || s === '-' || s.toLowerCase() === 'ok' || s.startsWith('#')) return null;

    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.substring(0, 10);

    const slashParts = s.split(/[\/\-]/);
    if (slashParts.length === 3 && !isNaN(slashParts[0]) && !isNaN(slashParts[1])) {
        const d = parseInt(slashParts[0], 10);
        const m = parseInt(slashParts[1], 10);
        let y = parseInt(slashParts[2], 10);
        if (y < 100) y += 2000;
        if (d > 0 && d <= 31 && m > 0 && m <= 12 && y > 1900 && y < 2100) {
            return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
    }

    const textParts = s.split(/\s+/);
    if (textParts.length === 3) {
        const d = parseInt(textParts[0], 10);
        const mStr = textParts[1].toLowerCase().slice(0, 3);
        let y = parseInt(textParts[2], 10);
        if (y < 100) y += 2000;
        const monthMap = {
            ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4,
            may: 5, jun: 6, jul: 7, ago: 8, aug: 8, sep: 9, set: 9,
            oct: 10, nov: 11, dic: 12, dec: 12
        };
        const m = monthMap[mStr];
        if (d > 0 && d <= 31 && m && y > 1900 && y < 2100) {
            return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
    }

    return null;
}

/**
 * Construye un resolver O(1) + Fuzzy sobre el catálogo de public.choferes (Partición 1).
 * Opcionalmente acepta preexistentes de chofer_documentacion para resolver por CUIL/DNI.
 */
function buildChoferResolver(dbChoferes, preexistentesDoc = []) {
    const bySanitized = new Map();
    const bySortedTokens = new Map();
    const byTokensList = [];
    const byCuilDigits = new Map();
    const byDniDigits = new Map();

    const docByChoferId = new Map();
    for (const p of (preexistentesDoc || [])) {
        if (p && p.chofer_id) docByChoferId.set(p.chofer_id, p);
    }

    for (const c of (dbChoferes || [])) {
        if (!c || !c.nombre) continue;
        const doc = docByChoferId.get(c.id);
        if (doc) {
            if (doc.cuil) {
                const cd = cleanDigits(doc.cuil);
                if (cd.length === 11) byCuilDigits.set(cd, c);
            }
            if (doc.dni) {
                const dd = cleanDni(doc.dni);
                if (dd && dd.length >= 7) byDniDigits.set(dd, c);
            }
        }
        const san = sanitizeNameAscii(c.nombre);
        const sKey = sortedTokenKey(c.nombre);
        const tokens = getSignificantTokens(c.nombre);
        bySanitized.set(san, c);
        bySortedTokens.set(sKey, c);
        byTokensList.push({ chofer: c, tokens, tokenSet: new Set(tokens), mainSurname: tokens[0] });
    }

    function resolveByName(rawName) {
        if (!rawName) return null;
        const { restored } = restoreEnie(rawName);
        const san = sanitizeNameAscii(restored);
        if (!san || san.length < 3 || san.startsWith('NO IDENTIFICADO') || san.startsWith('TOTAL') || san === 'CHOFER' || san.startsWith('PERSONAL')) {
            return null;
        }

        if (bySanitized.has(san)) return bySanitized.get(san);
        if (KNOWN_ALIASES[san]) {
            const aliasT = sanitizeNameAscii(KNOWN_ALIASES[san]);
            if (bySanitized.has(aliasT)) return bySanitized.get(aliasT);
        }
        const sKey = sortedTokenKey(restored);
        if (bySortedTokens.has(sKey)) return bySortedTokens.get(sKey);

        const kTokens = getSignificantTokens(restored);
        const kSet = new Set(kTokens);
        if (kTokens.length >= 2) {
            const cands = byTokensList.filter(it => {
                const surnameMatch = it.mainSurname === kTokens[0] || tokenSimilarity(it.mainSurname, kTokens[0]) >= 0.85;
                if (!surnameMatch) return false;
                const kInIt = kTokens.every(t => it.tokenSet.has(t) || Array.from(it.tokenSet).some(itT => tokenSimilarity(t, itT) >= 0.85));
                const itInK = it.tokens.every(t => kSet.has(t) || Array.from(kSet).some(kt => tokenSimilarity(t, kt) >= 0.85));
                return kInIt || itInK;
            });
            if (cands.length === 1) return cands[0].chofer;
        }

        let bestCand = null;
        let bestSim = 0;
        for (const item of byTokensList) {
            if (!kTokens.length) continue;
            const surnameSim = Math.max(...kTokens.map(kt => tokenSimilarity(item.mainSurname, kt)));
            if (surnameSim < 0.72) continue;
            const shorter = kTokens.length <= item.tokens.length ? kTokens : item.tokens;
            const longer = kTokens.length <= item.tokens.length ? item.tokens : kTokens;
            if (shorter.length === 0) continue;
            let sumSim = 0;
            for (const st of shorter) {
                let maxS = 0;
                for (let i = 0; i < longer.length; i++) {
                    const s = tokenSimilarity(st, longer[i]);
                    if (s > maxS) maxS = s;
                }
                sumSim += maxS;
            }
            const score = sumSim / shorter.length;
            if (score > bestSim) {
                bestSim = score;
                bestCand = item.chofer;
            }
        }
        return (bestSim >= 0.80 && bestCand) ? bestCand : null;
    }

    function resolveByCuitOrName(rawCuit, rawName) {
        const cuitDigits = cleanDigits(rawCuit);
        const dniDigits = cleanDni(rawCuit);
        if (cuitDigits.length === 11 && byCuilDigits.has(cuitDigits)) {
            return { chofer: byCuilDigits.get(cuitDigits), method: 'cuit' };
        }
        if (dniDigits && dniDigits.length >= 7 && byDniDigits.has(dniDigits)) {
            return { chofer: byDniDigits.get(dniDigits), method: 'dni' };
        }
        const byName = resolveByName(rawName);
        if (byName) return { chofer: byName, method: 'name' };
        return { chofer: null, method: null };
    }

    return { resolveByName, resolveByCuitOrName };
}

/**
 * Convierte una matriz 2D (fetchRango) donde la fila `headerIdx` son cabeceras
 * en un array de objetos { [header]: val, [index]: val, col_N: val }.
 */
function matrixToObjects(rawRows, headerIdx = 0) {
    if (!Array.isArray(rawRows) || rawRows.length <= headerIdx + 1) return [];
    const headers = rawRows[headerIdx] || [];
    const out = [];
    for (let i = headerIdx + 1; i < rawRows.length; i++) {
        const row = rawRows[i] || [];
        const obj = {};
        const maxCols = Math.max(headers.length, row.length);
        for (let c = 0; c < maxCols; c++) {
            const val = row[c] !== undefined ? row[c] : '';
            const h = headers[c] !== undefined ? String(headers[c]).trim() : '';
            if (h && obj[h] === undefined) obj[h] = val;
            obj[String(c)] = val;
            obj[`col_${c + 1}`] = val;
        }
        out.push(obj);
    }
    return out;
}

module.exports = {
    KNOWN_ALIASES,
    restoreEnie,
    sanitizeNameAscii,
    getSignificantTokens,
    sortedTokenKey,
    levenshtein,
    tokenSimilarity,
    cleanDigits,
    cleanDni,
    cleanCuil,
    normText,
    parseFechaFlexible,
    buildChoferResolver,
    matrixToObjects
};
