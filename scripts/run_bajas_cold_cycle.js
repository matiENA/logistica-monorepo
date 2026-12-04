#!/usr/bin/env node
/**
 * scripts/run_bajas_cold_cycle.js
 *
 * CLI para automatización mensual de bajas EOR:
 *   1) --detect: compara tab anterior vs tab actual en Google Sheets (presencia/ausencia + UUID)
 *   2) --export-wipe: empaqueta choferes_cold + diagramas_cold en JSON, sube a Google Drive y ejecuta wipe
 *
 * Ejemplos:
 *   node scripts/run_bajas_cold_cycle.js --detect --dry-run --prev=Nov-26 --curr=Dic-26
 *   node scripts/run_bajas_cold_cycle.js --detect --apply
 *   node scripts/run_bajas_cold_cycle.js --export-wipe --periodo=2026-11 --dry-run
 *   node scripts/run_bajas_cold_cycle.js --export-wipe --periodo=2026-11 --apply --skip-wipe --driver=auto
 */

const path = require('path');
const nodeBackendDir = path.resolve(__dirname, '../services/master-service/node_backend');
require('dotenv').config({ path: path.join(nodeBackendDir, '.env') });

const db = require(path.join(nodeBackendDir, 'utils/db'));
const {
    archivarBajasDetectadas,
    exportarYWipeColdADrive
} = require(path.join(nodeBackendDir, 'services/bajasColdAutomation'));

function parseArgs(argv) {
    const args = { _: [] };
    for (const raw of argv) {
        if (!raw.startsWith('--')) {
            args._.push(raw);
            continue;
        }
        const eq = raw.indexOf('=');
        if (eq === -1) {
            args[raw.slice(2)] = true;
        } else {
            args[raw.slice(2, eq)] = raw.slice(eq + 1);
        }
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const apply = Boolean(args.apply);
    const dryRun = !apply;

    if (!args.detect && !args['export-wipe']) {
        console.log('Uso: node scripts/run_bajas_cold_cycle.js [--detect | --export-wipe] [--dry-run | --apply] [--prev=Nov-26] [--curr=Dic-26] [--periodo=2026-11] [--retention=30] [--skip-wipe] [--driver=auto|sa|gdrive]');
        process.exit(0);
    }

    try {
        if (args.detect) {
            const res = await archivarBajasDetectadas({
                dryRun,
                prevTab: args.prev || null,
                currTab: args.curr || null,
                periodoBaja: args.periodo || null
            });
            console.log('=== DETECCIÓN BAJAS (DIFF TABS) ===');
            console.log(JSON.stringify(res, null, 2));
        }

        if (args['export-wipe']) {
            const periodoBaja = args.periodo || null;
            const res = await exportarYWipeColdADrive({
                periodoBaja,
                retentionDays: Number(args.retention || 30),
                ignoreRetention: Boolean(args['ignore-retention'] || periodoBaja),
                dryRun,
                skipWipe: Boolean(args['skip-wipe']),
                driver: args.driver || 'auto'
            });
            console.log('=== EXPORTACIÓN DRIVE & WIPE COLD ===');
            console.log(JSON.stringify(res, null, 2));
        }
    } finally {
        if (db.pool && typeof db.pool.end === 'function') {
            await db.pool.end().catch(() => {});
        }
    }
}

main().catch(err => {
    console.error('❌ Error en run_bajas_cold_cycle:', err);
    process.exit(1);
});
