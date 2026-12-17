"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pushTokensRelations = exports.circuitosIntervencionesRelations = exports.procesosNotasRelations = exports.ubicacionRelations = exports.circuitosRelations = exports.unidadesRelations = exports.usuariosTallerRelations = exports.boxesRelations = exports.estacionamientosRelations = exports.zonesRelations = exports.circuitosCold = exports.pushTokens = exports.circuitosIntervenciones = exports.procesosNotas = exports.ubicacion = exports.circuitos = exports.unidades = exports.semis = exports.tractores = exports.userCoordinacion = exports.usuariosTaller = exports.boxes = exports.estacionamientos = exports.zones = exports.baseSchema = void 0;
const pg_core_1 = require("drizzle-orm/pg-core");
const drizzle_orm_1 = require("drizzle-orm");
exports.baseSchema = (0, pg_core_1.pgSchema)('base');
exports.zones = exports.baseSchema.table('zones', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    zoneName: (0, pg_core_1.text)('zone_name').notNull().unique(),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.estacionamientos = exports.baseSchema.table('estacionamientos', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    nombre: (0, pg_core_1.text)('nombre').notNull().unique(),
    orden: (0, pg_core_1.smallint)('orden').notNull().default(100),
    activo: (0, pg_core_1.boolean)('activo').notNull().default(true),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.boxes = exports.baseSchema.table('boxes', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    zoneId: (0, pg_core_1.uuid)('zone_id')
        .notNull()
        .references(() => exports.zones.id, { onDelete: 'restrict' }),
    boxName: (0, pg_core_1.text)('box_name').notNull().unique(),
    permiteAdentro: (0, pg_core_1.boolean)('permite_adentro').notNull().default(true),
    permiteAfuera: (0, pg_core_1.boolean)('permite_afuera').notNull().default(true),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.usuariosTaller = exports.baseSchema.table('usuarios_taller', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    nombreUsuario: (0, pg_core_1.text)('nombre_usuario').notNull().unique(),
    password: (0, pg_core_1.text)('password').notNull(),
    rol: (0, pg_core_1.text)('rol').notNull().default('operario'),
    zoneId: (0, pg_core_1.uuid)('zone_id').references(() => exports.zones.id, { onDelete: 'set null' }),
    boxId: (0, pg_core_1.uuid)('box_id').references(() => exports.boxes.id, { onDelete: 'set null' }),
    boxIds: (0, pg_core_1.uuid)('box_ids').array().notNull().default([]),
    authUserId: (0, pg_core_1.uuid)('auth_user_id'),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.userCoordinacion = exports.baseSchema.table('user_coordinacion', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    nombreUsuario: (0, pg_core_1.text)('nombre_usuario').notNull().unique(),
    password: (0, pg_core_1.text)('password').notNull(),
    zoneId: (0, pg_core_1.uuid)('zone_id').references(() => exports.zones.id, { onDelete: 'set null' }),
    boxId: (0, pg_core_1.uuid)('box_id').references(() => exports.boxes.id, { onDelete: 'set null' }),
    authUserId: (0, pg_core_1.uuid)('auth_user_id'),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.tractores = exports.baseSchema.table('tractores', {
    id: (0, pg_core_1.uuid)('id').primaryKey(),
    dominio: (0, pg_core_1.text)('dominio').notNull().unique(),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.semis = exports.baseSchema.table('semis', {
    id: (0, pg_core_1.uuid)('id').primaryKey(),
    dominio: (0, pg_core_1.text)('dominio').unique(),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// Índice virtual de acople Tractor + Semi (n_ute). No se almacena como FK en base.procesos.
exports.unidades = exports.baseSchema.table('unidades', {
    id: (0, pg_core_1.uuid)('id').primaryKey(),
    nUte: (0, pg_core_1.text)('n_ute'),
    tractorId: (0, pg_core_1.uuid)('tractor_id').references(() => exports.tractores.id, { onDelete: 'set null' }),
    semiId: (0, pg_core_1.uuid)('semi_id').references(() => exports.semis.id, { onDelete: 'set null' }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// Tabla Maestra de Circuitos V3 (base.circuitos):
// Cabecera del ciclo Alta (ingreso_at) -> Recorridos -> Baja (egreso_at) y Desunión en 2 circuitos hijos.
exports.circuitos = exports.baseSchema.table('circuitos', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    parentCircuitoId: (0, pg_core_1.uuid)('parent_circuito_id').references(() => exports.circuitos.id, {
        onDelete: 'restrict',
    }),
    tractorId: (0, pg_core_1.uuid)('tractor_id').references(() => exports.tractores.id, { onDelete: 'set null' }),
    semiId: (0, pg_core_1.uuid)('semi_id').references(() => exports.semis.id, { onDelete: 'set null' }),
    tractorN: (0, pg_core_1.text)('tractor_n'),
    semiN: (0, pg_core_1.text)('semi_n'),
    ingresoAt: (0, pg_core_1.timestamp)('ingreso_at', { withTimezone: true }).notNull().defaultNow(),
    desenganchado: (0, pg_core_1.boolean)('desenganchado').notNull().default(false),
    desunionAt: (0, pg_core_1.timestamp)('desunion_at', { withTimezone: true }),
    reengancheAt: (0, pg_core_1.timestamp)('reenganche_at', { withTimezone: true }),
    egresoAt: (0, pg_core_1.timestamp)('egreso_at', { withTimezone: true }),
    cierreMotivo: (0, pg_core_1.text)('cierre_motivo').$type(),
    altaCoordId: (0, pg_core_1.uuid)('alta_coord_id').references(() => exports.userCoordinacion.id, { onDelete: 'set null' }),
    altaEncargadoId: (0, pg_core_1.uuid)('alta_encargado_id').references(() => exports.usuariosTaller.id, { onDelete: 'set null' }),
    bajaCoordId: (0, pg_core_1.uuid)('baja_coord_id').references(() => exports.userCoordinacion.id, { onDelete: 'set null' }),
    archivedAt: (0, pg_core_1.timestamp)('archived_at', { withTimezone: true }),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// Tabla Física de Ubicación Operativa V4 (base.ubicacion):
// Registra estadías reales cuando usuarios j2/zona toman y ubican la unidad en Zona/Box/Terminado.
exports.ubicacion = exports.baseSchema.table('ubicacion', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    circuitoId: (0, pg_core_1.uuid)('circuito_id')
        .notNull()
        .references(() => exports.circuitos.id, { onDelete: 'restrict' }),
    alcance: (0, pg_core_1.text)('alcance').$type().notNull().default('CONJUNTO'),
    zoneId: (0, pg_core_1.uuid)('zone_id')
        .references(() => exports.zones.id, { onDelete: 'restrict' }),
    estacionamientoId: (0, pg_core_1.uuid)('estacionamiento_id')
        .references(() => exports.estacionamientos.id, { onDelete: 'restrict' }),
    llegadaZonaAt: (0, pg_core_1.timestamp)('llegada_zona_at', { withTimezone: true }).notNull().defaultNow(),
    llegadaPorId: (0, pg_core_1.uuid)('llegada_por_id').references(() => exports.usuariosTaller.id, { onDelete: 'set null' }),
    boxId: (0, pg_core_1.uuid)('box_id').references(() => exports.boxes.id, { onDelete: 'restrict' }),
    estado: (0, pg_core_1.text)('estado').$type(),
    ingresoBoxAt: (0, pg_core_1.timestamp)('ingreso_box_at', { withTimezone: true }),
    ingresoBoxPorId: (0, pg_core_1.uuid)('ingreso_box_por_id').references(() => exports.usuariosTaller.id, { onDelete: 'set null' }),
    usuariosIds: (0, pg_core_1.uuid)('usuarios_ids').array().notNull().default([]),
    salidaAt: (0, pg_core_1.timestamp)('salida_at', { withTimezone: true }),
    salidaPorId: (0, pg_core_1.uuid)('salida_por_id').references(() => exports.usuariosTaller.id, { onDelete: 'set null' }),
    vistaPendienteTaller: (0, pg_core_1.boolean)('vista_pendiente_taller').notNull().default(false),
    entregadoAt: (0, pg_core_1.timestamp)('entregado_at', { withTimezone: true }),
    entregadoPorId: (0, pg_core_1.uuid)('entregado_por_id').references(() => exports.usuariosTaller.id, { onDelete: 'set null' }),
    entregadoDestinoZoneId: (0, pg_core_1.uuid)('entregado_destino_zone_id').references(() => exports.zones.id, { onDelete: 'set null' }),
    anuladoAt: (0, pg_core_1.timestamp)('anulado_at', { withTimezone: true }),
    anuladoOrigen: (0, pg_core_1.text)('anulado_origen').$type(),
    anuladoPorId: (0, pg_core_1.uuid)('anulado_por_id'),
    ultimoUsuarioId: (0, pg_core_1.uuid)('ultimo_usuario_id'),
    ultimoUsuarioOrigen: (0, pg_core_1.text)('ultimo_usuario_origen').$type(),
    ultimaInteraccionAt: (0, pg_core_1.timestamp)('ultima_interaccion_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// Notas Normalizadas por Circuito (base.procesos_notas - Opción C):
// Compartidas automáticamente en Doble Carta y heredadas por hijos tras desunión.
exports.procesosNotas = exports.baseSchema.table('procesos_notas', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    circuitoId: (0, pg_core_1.uuid)('circuito_id')
        .notNull()
        .references(() => exports.circuitos.id, { onDelete: 'cascade' }),
    procesoId: (0, pg_core_1.uuid)('proceso_id').references(() => exports.ubicacion.id, { onDelete: 'set null' }),
    alcance: (0, pg_core_1.text)('alcance').$type().notNull().default('CONJUNTO'),
    enDesunion: (0, pg_core_1.boolean)('en_desunion').notNull().default(false),
    usuarioId: (0, pg_core_1.uuid)('usuario_id'),
    location: (0, pg_core_1.text)('location').notNull().default('Coordinación'),
    texto: (0, pg_core_1.text)('texto').notNull(),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    editedAt: (0, pg_core_1.timestamp)('edited_at', { withTimezone: true }),
});
// Tabla Relacional de Intervenciones / Preasignaciones / Checkboxes (base.circuitos_intervenciones):
// Índice de Coordinación y Checkboxes de Encargados desacoplados de la ubicación física (encargado_id nullable).
exports.circuitosIntervenciones = exports.baseSchema.table('circuitos_intervenciones', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    circuitoId: (0, pg_core_1.uuid)('circuito_id')
        .notNull()
        .references(() => exports.circuitos.id, { onDelete: 'cascade' }),
    alcance: (0, pg_core_1.text)('alcance').$type().notNull().default('CONJUNTO'),
    zoneId: (0, pg_core_1.uuid)('zone_id')
        .notNull()
        .references(() => exports.zones.id, { onDelete: 'restrict' }),
    encargadoId: (0, pg_core_1.uuid)('encargado_id').references(() => exports.usuariosTaller.id, { onDelete: 'restrict' }),
    orden: (0, pg_core_1.smallint)('orden'),
    empezoAt: (0, pg_core_1.timestamp)('empezo_at', { withTimezone: true }),
    terminoAt: (0, pg_core_1.timestamp)('termino_at', { withTimezone: true }),
    completadoPorId: (0, pg_core_1.uuid)('completado_por_id').references(() => exports.usuariosTaller.id, { onDelete: 'set null' }),
    anuladoAt: (0, pg_core_1.timestamp)('anulado_at', { withTimezone: true }),
    asignadoAt: (0, pg_core_1.timestamp)('asignado_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// Registro de tokens FCM por dispositivo para notificaciones push a Jerarquía 2 (encargado_zona)
// Capa C2 On-Demand (1:N por usuario, fcm_token único por dispositivo)
exports.pushTokens = exports.baseSchema.table('push_tokens', {
    id: (0, pg_core_1.uuid)('id').primaryKey().defaultRandom(),
    usuarioTallerId: (0, pg_core_1.uuid)('usuario_taller_id')
        .notNull()
        .references(() => exports.usuariosTaller.id, { onDelete: 'cascade' }),
    fcmToken: (0, pg_core_1.text)('fcm_token').notNull().unique(),
    platform: (0, pg_core_1.text)('platform').notNull().default('android'),
    appVersion: (0, pg_core_1.text)('app_version'),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// Cold Storage de Terminados (base.circuitos_cold — Capa C2/G4):
// 1 fila autosuficiente por circuito cerrado y archivado, sin FKs hacia tablas calientes.
exports.circuitosCold = exports.baseSchema.table('circuitos_cold', {
    id: (0, pg_core_1.uuid)('id').primaryKey(),
    parentCircuitoId: (0, pg_core_1.uuid)('parent_circuito_id'),
    unidadId: (0, pg_core_1.uuid)('unidad_id'),
    nUte: (0, pg_core_1.text)('n_ute').notNull().default(''),
    tractorId: (0, pg_core_1.uuid)('tractor_id'),
    tractorPatente: (0, pg_core_1.text)('tractor_patente').notNull().default(''),
    tractorN: (0, pg_core_1.text)('tractor_n'),
    semiId: (0, pg_core_1.uuid)('semi_id'),
    semiPatente: (0, pg_core_1.text)('semi_patente').notNull().default(''),
    semiN: (0, pg_core_1.text)('semi_n'),
    modalidadTracking: (0, pg_core_1.text)('modalidad_tracking').notNull().default('CONJUNTO'),
    desenganchado: (0, pg_core_1.boolean)('desenganchado').notNull().default(false),
    ingresoAt: (0, pg_core_1.timestamp)('ingreso_at', { withTimezone: true }).notNull(),
    desunionAt: (0, pg_core_1.timestamp)('desunion_at', { withTimezone: true }),
    reengancheAt: (0, pg_core_1.timestamp)('reenganche_at', { withTimezone: true }),
    egresoAt: (0, pg_core_1.timestamp)('egreso_at', { withTimezone: true }).notNull(),
    salidaTerminadosAt: (0, pg_core_1.timestamp)('salida_terminados_at', { withTimezone: true }),
    cierreMotivo: (0, pg_core_1.text)('cierre_motivo'),
    altaActorNombre: (0, pg_core_1.text)('alta_actor_nombre').notNull().default(''),
    bajaCoordNombre: (0, pg_core_1.text)('baja_coord_nombre').notNull().default(''),
    ubicacionesSnapshot: (0, pg_core_1.jsonb)('ubicaciones_snapshot').notNull().default([]),
    intervencionesSnapshot: (0, pg_core_1.jsonb)('intervenciones_snapshot').notNull().default([]),
    notasSnapshot: (0, pg_core_1.jsonb)('notas_snapshot').notNull().default([]),
    periodoMes: (0, pg_core_1.text)('periodo_mes').notNull(),
    coldArchivedAt: (0, pg_core_1.timestamp)('cold_archived_at', { withTimezone: true }).notNull().defaultNow(),
});
// Relaciones Drizzle
exports.zonesRelations = (0, drizzle_orm_1.relations)(exports.zones, ({ many }) => ({
    boxes: many(exports.boxes),
    ubicaciones: many(exports.ubicacion),
    intervenciones: many(exports.circuitosIntervenciones),
}));
exports.estacionamientosRelations = (0, drizzle_orm_1.relations)(exports.estacionamientos, ({ many }) => ({
    ubicaciones: many(exports.ubicacion),
}));
exports.boxesRelations = (0, drizzle_orm_1.relations)(exports.boxes, ({ one, many }) => ({
    zone: one(exports.zones, {
        fields: [exports.boxes.zoneId],
        references: [exports.zones.id],
    }),
    usuarios: many(exports.usuariosTaller),
    ubicaciones: many(exports.ubicacion),
}));
exports.usuariosTallerRelations = (0, drizzle_orm_1.relations)(exports.usuariosTaller, ({ one }) => ({
    defaultBox: one(exports.boxes, {
        fields: [exports.usuariosTaller.boxId],
        references: [exports.boxes.id],
    }),
    zone: one(exports.zones, {
        fields: [exports.usuariosTaller.zoneId],
        references: [exports.zones.id],
    }),
}));
exports.unidadesRelations = (0, drizzle_orm_1.relations)(exports.unidades, ({ one }) => ({
    tractor: one(exports.tractores, {
        fields: [exports.unidades.tractorId],
        references: [exports.tractores.id],
    }),
    semi: one(exports.semis, {
        fields: [exports.unidades.semiId],
        references: [exports.semis.id],
    }),
}));
exports.circuitosRelations = (0, drizzle_orm_1.relations)(exports.circuitos, ({ one, many }) => ({
    parent: one(exports.circuitos, {
        fields: [exports.circuitos.parentCircuitoId],
        references: [exports.circuitos.id],
        relationName: 'circuito_parent',
    }),
    children: many(exports.circuitos, { relationName: 'circuito_parent' }),
    tractor: one(exports.tractores, {
        fields: [exports.circuitos.tractorId],
        references: [exports.tractores.id],
    }),
    semi: one(exports.semis, {
        fields: [exports.circuitos.semiId],
        references: [exports.semis.id],
    }),
    altaCoord: one(exports.userCoordinacion, {
        fields: [exports.circuitos.altaCoordId],
        references: [exports.userCoordinacion.id],
    }),
    altaEncargado: one(exports.usuariosTaller, {
        fields: [exports.circuitos.altaEncargadoId],
        references: [exports.usuariosTaller.id],
    }),
    bajaCoord: one(exports.userCoordinacion, {
        fields: [exports.circuitos.bajaCoordId],
        references: [exports.userCoordinacion.id],
    }),
    ubicaciones: many(exports.ubicacion),
    notas: many(exports.procesosNotas),
    intervenciones: many(exports.circuitosIntervenciones),
}));
exports.ubicacionRelations = (0, drizzle_orm_1.relations)(exports.ubicacion, ({ one, many }) => ({
    circuito: one(exports.circuitos, {
        fields: [exports.ubicacion.circuitoId],
        references: [exports.circuitos.id],
    }),
    zone: one(exports.zones, {
        fields: [exports.ubicacion.zoneId],
        references: [exports.zones.id],
    }),
    estacionamiento: one(exports.estacionamientos, {
        fields: [exports.ubicacion.estacionamientoId],
        references: [exports.estacionamientos.id],
    }),
    box: one(exports.boxes, {
        fields: [exports.ubicacion.boxId],
        references: [exports.boxes.id],
    }),
    notas: many(exports.procesosNotas),
}));
exports.procesosNotasRelations = (0, drizzle_orm_1.relations)(exports.procesosNotas, ({ one }) => ({
    circuito: one(exports.circuitos, {
        fields: [exports.procesosNotas.circuitoId],
        references: [exports.circuitos.id],
    }),
    ubicacion: one(exports.ubicacion, {
        fields: [exports.procesosNotas.procesoId],
        references: [exports.ubicacion.id],
    }),
}));
exports.circuitosIntervencionesRelations = (0, drizzle_orm_1.relations)(exports.circuitosIntervenciones, ({ one }) => ({
    circuito: one(exports.circuitos, {
        fields: [exports.circuitosIntervenciones.circuitoId],
        references: [exports.circuitos.id],
    }),
    zone: one(exports.zones, {
        fields: [exports.circuitosIntervenciones.zoneId],
        references: [exports.zones.id],
    }),
    encargado: one(exports.usuariosTaller, {
        fields: [exports.circuitosIntervenciones.encargadoId],
        references: [exports.usuariosTaller.id],
    }),
}));
exports.pushTokensRelations = (0, drizzle_orm_1.relations)(exports.pushTokens, ({ one }) => ({
    usuario: one(exports.usuariosTaller, {
        fields: [exports.pushTokens.usuarioTallerId],
        references: [exports.usuariosTaller.id],
    }),
}));
