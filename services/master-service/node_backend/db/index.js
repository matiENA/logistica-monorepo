'use strict';

const { drizzle } = require('drizzle-orm/node-postgres');
const sharedDb = require('../utils/db');
const publicSchema = require('./schema/public');
const baseSchema = require('../planeacion/db/schema');

const unifiedSchema = {
    ...publicSchema,
    ...baseSchema,
};

const pool = sharedDb.pool;
const db = pool ? drizzle(pool, { schema: unifiedSchema }) : null;

async function checkDbHealth() {
    return await sharedDb.checkHealth();
}

module.exports = {
    pool,
    db,
    publicSchema,
    baseSchema,
    schema: unifiedSchema,
    checkDbHealth,
    isConfigured: () => Boolean(db),
};
