'use strict';

const {
    pgTable,
    uuid,
    text,
    boolean,
    timestamp,
    date,
    integer,
    jsonb,
} = require('drizzle-orm/pg-core');
const { relations } = require('drizzle-orm');

const serviciosUnidades = pgTable('servicios_unidades', {
    id: uuid('id').primaryKey().defaultRandom(),
    denominacion: text('denominacion').notNull().unique(),
    descripcion: text('descripcion'),
    spreadsheetId: text('spreadsheet_id'),
    activo: boolean('activo').default(true),
    creadoEl: timestamp('creado_el', { withTimezone: true }).defaultNow(),
});

const serviciosChoferes = pgTable('servicios_choferes', {
    id: uuid('id').primaryKey().defaultRandom(),
    denominacion: text('denominacion').notNull().unique(),
    servicioUnidadId: uuid('servicio_unidad_id').references(() => serviciosUnidades.id, { onDelete: 'set null' }),
    descripcion: text('descripcion'),
    spreadsheetId: text('spreadsheet_id'),
    activo: boolean('activo').default(true),
    creadoEl: timestamp('creado_el', { withTimezone: true }).defaultNow(),
});

const tractores = pgTable('tractores', {
    id: uuid('id').primaryKey().defaultRandom(),
    servicioId: uuid('servicio_id').references(() => serviciosUnidades.id, { onDelete: 'set null' }),
    patente: text('patente').notNull().unique(),
    marca: text('marca'),
    modelo: text('modelo'),
    vtv: date('vtv'),
    mas: date('mas'),
    estado: text('estado').default('disponible'),
    actualizadoEl: timestamp('actualizado_el', { withTimezone: true }).defaultNow(),
});

const semis = pgTable('semis', {
    id: uuid('id').primaryKey().defaultRandom(),
    servicioId: uuid('servicio_id').references(() => serviciosUnidades.id, { onDelete: 'set null' }),
    patente: text('patente').notNull().unique(),
    marca: text('marca'),
    cisternado: text('cisternado'),
    espEs: text('esp_es'),
    vi: text('vi'),
    ve: text('ve'),
    vtv: date('vtv'),
    mas: date('mas'),
    estado: text('estado').default('disponible'),
    actualizadoEl: timestamp('actualizado_el', { withTimezone: true }).defaultNow(),
});

const unidades = pgTable('unidades', {
    id: uuid('id').primaryKey().defaultRandom(),
    nUte: text('n_ute'),
    estado: text('estado').default('disponible'),
    servicioId: uuid('servicio_id').references(() => serviciosUnidades.id, { onDelete: 'set null' }),
    tractorId: uuid('tractor_id').references(() => tractores.id, { onDelete: 'set null' }),
    semiId: uuid('semi_id').references(() => semis.id, { onDelete: 'set null' }),
    fechaAcople: timestamp('fecha_acople', { withTimezone: true }).defaultNow(),
});

const choferes = pgTable('choferes', {
    id: uuid('id').primaryKey().defaultRandom(),
    nombre: text('nombre').notNull(),
    legajo: text('legajo'),
    estado: text('estado').default('inactivo'),
    unidadId: uuid('unidad_id').references(() => unidades.id, { onDelete: 'set null' }),
    actualizadoEl: timestamp('actualizado_el', { withTimezone: true }).defaultNow(),
    foto: text('foto'),
    servicioId: uuid('servicio_id').references(() => serviciosChoferes.id, { onDelete: 'set null' }),
    actualizadoPor: text('actualizado_por'),
});

const movimientos = pgTable('movimientos', {
    id: uuid('id').primaryKey().defaultRandom(),
    idUnidad: uuid('id_unidad').notNull().references(() => unidades.id, { onDelete: 'cascade' }),
    idChofer: uuid('id_chofer').notNull().references(() => choferes.id, { onDelete: 'cascade' }),
    creadoEl: timestamp('creado_el', { withTimezone: true }).defaultNow(),
    actualizadoEl: timestamp('actualizado_el', { withTimezone: true }).defaultNow(),
});

const eorSyncQueue = pgTable('eor_sync_queue', {
    id: uuid('id').primaryKey().defaultRandom(),
    entidad: text('entidad').notNull(),
    destinoSheet: text('destino_sheet').notNull(),
    tipoOperacion: text('tipo_operacion').notNull(),
    choferId: uuid('chofer_id').references(() => choferes.id, { onDelete: 'set null' }),
    choferNombre: text('chofer_nombre'),
    dniCuil: text('dni_cuil'),
    unidadTractor: text('unidad_tractor'),
    datosNuevos: jsonb('datos_nuevos').notNull(),
    datosPrevios: jsonb('datos_previos'),
    estadoSync: text('estado_sync').notNull().default('PENDIENTE'),
    reintentos: integer('reintentos').default(0),
    errorDetalle: text('error_detalle'),
    fechaOperativa: date('fecha_operativa'),
    usuario: text('usuario'),
    creadoEl: timestamp('creado_el', { withTimezone: true }).defaultNow(),
    sincronizadoEl: timestamp('sincronizado_el', { withTimezone: true }),
});

const unidadesRelations = relations(unidades, ({ one }) => ({
    servicio: one(serviciosUnidades, {
        fields: [unidades.servicioId],
        references: [serviciosUnidades.id],
    }),
    tractor: one(tractores, {
        fields: [unidades.tractorId],
        references: [tractores.id],
    }),
    semi: one(semis, {
        fields: [unidades.semiId],
        references: [semis.id],
    }),
}));

const choferesRelations = relations(choferes, ({ one }) => ({
    servicio: one(serviciosChoferes, {
        fields: [choferes.servicioId],
        references: [serviciosChoferes.id],
    }),
    unidad: one(unidades, {
        fields: [choferes.unidadId],
        references: [unidades.id],
    }),
}));

const movimientosRelations = relations(movimientos, ({ one }) => ({
    unidad: one(unidades, {
        fields: [movimientos.idUnidad],
        references: [unidades.id],
    }),
    chofer: one(choferes, {
        fields: [movimientos.idChofer],
        references: [choferes.id],
    }),
}));

module.exports = {
    serviciosUnidades,
    serviciosChoferes,
    tractores,
    semis,
    unidades,
    choferes,
    movimientos,
    eorSyncQueue,
    unidadesRelations,
    choferesRelations,
    movimientosRelations,
};
