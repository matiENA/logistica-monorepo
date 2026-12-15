export type EstadoProceso = 'PREASIGNADO' | 'EN_ESPERA' | 'EN_PROCESO' | 'FINALIZADO';

export type EstadoBox = 'adentro' | 'afuera';

export type ProcesoAlcance = 'CONJUNTO' | 'TRACTOR' | 'SEMI';

export type CircuitoCierreMotivo = 'EGRESO' | 'NUEVO_ENGANCHE';

export type UbicacionActualEstado =
  | 'TRABAJANDO'
  | 'RESERVADO'
  | 'FINALIZADO'
  | 'INTERRUMPIDO'
  | 'ESTACIONADO';

export interface EstacionamientoOption {
  id: string;
  nombre: string;
  orden?: number;
}

export type IdleHierarchyTier =
  | 'SIN_ASIGNACION'
  | 'TERMINADO'
  | 'ESPERANDO_BOX'
  | 'PREASIGNADO';

export interface ProcesoNota {
  id?: string;
  usuario_id: string | null;
  usuario?: string | null;
  location?: string | null;
  alcance?: ProcesoAlcance;
  en_desunion?: boolean;
  texto: string;
  timestamp: string;
  edited_at?: string | null;
}

export interface UsuarioTallerSession {
  id: string;
  auth_user_id?: string;
  email?: string;
  nombre_usuario: string;
  box_id: string | null;
  box_name: string;
  zone_id: string | null;
  zone_name: string;
  rol?: 'operario' | 'encargado_zona' | 'taller' | 'coordinacion';
}

export interface UsuarioCoordinacionSession {
  id: string;
  auth_user_id?: string;
  email?: string;
  nombre_usuario: string;
  box_id: string | null;
  box_name: string;
  zone_id: string | null;
  zone_name: string;
  rol: 'coordinacion';
}

export interface SiguienteDestinoStep {
  proceso_id: string;
  zone_id: string;
  zone_name: string;
  orden: number | null;
}

export interface ZoneAsignacionItem {
  intervencion_id?: string;
  proceso_id: string;
  encargado_id: string | null;
  encargado_nombre: string | null;
  estado: 'PENDIENTE' | 'ACTIVO' | 'TERMINADO';
  es_titular_box: boolean;
  pendiente_at: string;
  empezo_at?: string | null;
  termino_at?: string | null;
  llegada_at: string | null;
  inicio_at: string | null;
  salida_at: string | null;
  encargado_confirmado_at: string | null;
}

export interface PlaneacionHold {
  hold_id: string;
  circuito_id?: string;
  alcance?: ProcesoAlcance;
  desenganchado?: boolean;
  desunion_at?: string | null;
  reenganche_at?: string | null;
  unidad_id: string | null;
  n_ute: string;
  tractor_id: string | null;
  tractor_plate: string;
  semi_id: string | null;
  semi_plate: string;
  tractor_n?: string | null;
  semi_n?: string | null;
  modalidad_tracking: 'EQUIPO_ACOPLADO' | 'SOLO_TRACTOR' | 'SOLO_SEMI' | 'UNIDAD';
  zone_id: string;
  zone_name: string;
  box_id: string | null;
  box_name: string;
  estado?: EstadoBox | null;
  orden: number;
  usuarios_ids: string[];
  usuarios_nombres: string[];
  encargado_id?: string | null;
  encargado_nombre?: string | null;
  encargado_at?: string | null;
  encargado_confirmado_at?: string | null;
  nota_planificacion: string | null;
  notes?: ProcesoNota[];
  notes_count?: number;
  proceso_origen_id?: string | null;
  created_at: string;
  updated_at: string;
  salida_previa_at?: string | null;
  salida_origen_box?: string | null;
  salida_origen_zone?: string | null;
  salida_origen_responsable?: string | null;
  ultima_tarea?: string | null;
  ultima_tarea_usuario?: string | null;
  ultima_tarea_at?: string | null;
  en_proceso_activo?: boolean;
  liberado_circuito?: boolean;
  ubicacion_actual_box?: string | null;
  ubicacion_actual_zone?: string | null;
  acercandose_zone_name?: string | null;
  ubicacion_actual_at?: string | null;
  ubicacion_actual_estado?: UbicacionActualEstado | null;
  ubicacion_responsable?: string | null;
  estacionamiento_id?: string | null;
  estacionamiento_nombre?: string | null;
  estacionado_at?: string | null;
  ubicacion_interrumpida?: boolean;
  cerrado_por_coordinacion?: boolean;
  entrega_en_camino?: boolean;
  entregado_at?: string | null;
  entregado_por_nombre?: string | null;
  entregado_desde_zone_name?: string | null;
  es_siguiente_en_timeline?: boolean;
  vista_pendiente_taller?: boolean;
  asignaciones_zona?: ZoneAsignacionItem[];
}

export interface PlaneacionCard {
  proceso_id: string;
  circuito_id?: string;
  alcance?: ProcesoAlcance;
  desenganchado?: boolean;
  desunion_at?: string | null;
  reenganche_at?: string | null;
  cierre_motivo?: CircuitoCierreMotivo | null;
  unidad_id: string | null;
  n_ute: string;
  tractor_id: string | null;
  tractor_plate: string;
  semi_id: string | null;
  semi_plate: string;
  tractor_n?: string | null;
  semi_n?: string | null;
  modalidad_tracking: 'EQUIPO_ACOPLADO' | 'SOLO_TRACTOR' | 'SOLO_SEMI' | 'UNIDAD';
  box_id: string;
  box_name: string;
  estado?: EstadoBox | null;
  zone_id: string;
  zone_name: string;
  estado_proceso: EstadoProceso;
  llegada_at: string;
  inicio_at: string | null;
  salida_at: string | null;
  vista_pendiente_taller?: boolean;
  created_at?: string | null;
  anulado_at?: string | null;
  anulado_origen?: 'coordinacion' | 'taller' | null;
  cerrado_por_coordinacion?: boolean;
  usuarios_ids: string[];
  usuarios_nombres: string[];
  encargado_id?: string | null;
  encargado_nombre?: string | null;
  encargado_at?: string | null;
  encargado_confirmado_at?: string | null;
  notes: ProcesoNota[];
  notes_count?: number;
  salida_previa_at?: string | null;
  salida_origen_box?: string | null;
  salida_origen_zone?: string | null;
  salida_origen_responsable?: string | null;
  ultima_tarea?: string | null;
  ultima_tarea_usuario?: string | null;
  ultima_tarea_at?: string | null;
  en_proceso_activo?: boolean;
  liberado_circuito?: boolean;
  ubicacion_actual_box?: string | null;
  ubicacion_actual_zone?: string | null;
  acercandose_zone_name?: string | null;
  ubicacion_actual_at?: string | null;
  ubicacion_actual_estado?: UbicacionActualEstado | null;
  ubicacion_responsable?: string | null;
  estacionamiento_id?: string | null;
  estacionamiento_nombre?: string | null;
  estacionado_at?: string | null;
  ubicacion_interrumpida?: boolean;
  entregado_at?: string | null;
  entregado_por_nombre?: string | null;
  entregado_destino_zone_id?: string | null;
  entregado_destino_zone_name?: string | null;
  siguiente_destino?: SiguienteDestinoStep | null;
  pendiente_handoff?: boolean;
  entrega_en_camino?: boolean;
  entregado_desde_zone_name?: string | null;
  es_siguiente_en_timeline?: boolean;
  etapa_ciclo?: 'HISTORICO_COLD' | 'ACTIVO_HOT' | 'PLANIFICADO_HOLD';
  hold_id?: string;
  orden?: number;
  asignaciones_zona?: ZoneAsignacionItem[];
}

export interface PlaneacionUnidadDetalle {
  n_ute: string;
  tractor: string;
  marca_tr: string;
  modelo_tr: string;
  vtv_tr: string | null;
  mas_tr: string | null;
  semi: string;
  marca_semi: string;
  cisternado: string;
  vtv_semi: string | null;
  mas_semi: string | null;
  esp_es: string;
  vi: string;
  ve: string;
  servicio: string;
  estado_operativo: string;
}

export interface PlaneacionCatalog {
  zones: Array<{ id: string; zone_name: string }>;
  estacionamientos?: EstacionamientoOption[];
  boxes: Array<{
    id: string;
    box_name: string;
    zone_id: string;
    zone_name: string;
    permite_adentro?: boolean;
    permite_afuera?: boolean;
  }>;
  usuarios: Array<{
    id: string;
    nombre_usuario: string;
    rol?: 'operario' | 'encargado_zona' | 'coordinacion';
    box_id: string | null;
    box_ids?: string[];
    box_name: string | null;
    zone_id?: string | null;
  }>;
  unidades: Array<{
    unidad_id: string;
    n_ute: string;
    tractor_id: string | null;
    tractor_plate: string;
    semi_id: string | null;
    semi_plate: string;
  }>;
}

export interface TallerBoxOperario {
  id: string;
  nombre_usuario: string;
}

export interface TallerBoxSlot {
  box_id: string;
  box_name: string;
  permite_adentro?: boolean;
  permite_afuera?: boolean;
  max_por_estado?: number;
  adentro_ocupados?: number;
  afuera_ocupados?: number;
  adentro_disponible?: boolean;
  afuera_disponible?: boolean;
  operarios?: TallerBoxOperario[];
  adentro: PlaneacionCard[];
  afuera: PlaneacionCard[];
}

export interface TallerZoneRenderMap {
  zone_id: string;
  zone_name: string;
  etapa_labels?: {
    reservado: 'RESERVADO';
    trabajando: string;
    terminado: 'TERMINADO';
    pendiente: 'PENDIENTE';
  };
  boxes: TallerBoxSlot[];
  sin_box?: {
    operarios?: TallerBoxOperario[];
    adentro: PlaneacionCard[];
    afuera: PlaneacionCard[];
  };
}

export interface CircuitoAbierto {
  circuito_id: string;
  parent_circuito_id: string | null;
  unidad_id: string | null;
  n_ute: string;
  tractor_id: string | null;
  tractor_plate: string;
  semi_id: string | null;
  semi_plate: string;
  tractor_n: string | null;
  semi_n: string | null;
  modalidad_tracking: 'EQUIPO_ACOPLADO' | 'SOLO_TRACTOR' | 'SOLO_SEMI' | 'UNIDAD';
  desenganchado?: boolean;
  desunion_at?: string | null;
  reenganche_at?: string | null;
  pasos_conjunto_pausados?: number;
  es_desunido: boolean;
  patente_cruzada: string | null;
  grupo_render: string;
  ingreso_at: string;
  alta_coord_id: string | null;
  pasos_count: number;
  paso_activo_id: string | null;
  estacionamiento_id?: string | null;
  estacionamiento_nombre?: string | null;
  estacionado_at?: string | null;
  estacionado_por_nombre?: string | null;
  ubicacion_actual_estado?: UbicacionActualEstado | null;
  ultima_ubicacion_zone_id?: string | null;
  ultima_ubicacion_zone?: string | null;
  ultima_ubicacion_box?: string | null;
  ultima_ubicacion_responsable?: string | null;
  ultima_ubicacion_at?: string | null;
  ultimo_proceso_interrumpido?: boolean;
  cerrado_por_coordinacion?: boolean;
  notes: ProcesoNota[];
  notes_count: number;
}

export interface CircuitoTerminado {
  circuito_id: string;
  parent_circuito_id: string | null;
  unidad_id: string | null;
  n_ute: string;
  tractor_id: string | null;
  tractor_plate: string;
  semi_id: string | null;
  semi_plate: string;
  tractor_n?: string | null;
  semi_n?: string | null;
  modalidad_tracking: 'EQUIPO_ACOPLADO' | 'SOLO_TRACTOR' | 'SOLO_SEMI' | 'UNIDAD';
  desenganchado?: boolean;
  desunion_at?: string | null;
  reenganche_at?: string | null;
  cierre_motivo?: CircuitoCierreMotivo | null;
  es_desunido: boolean;
  patente_cruzada: string | null;
  ingreso_at: string;
  egreso_at: string;
  baja_coord_nombre: string | null;
}

export interface IdleDockItem {
  key: string;
  tier: IdleHierarchyTier;
  targetId: string;
  circuito_id?: string;
  hold_id?: string;
  proceso_id?: string;
  unidad_id: string | null;
  n_ute: string;
  tractor_id: string | null;
  tractor_plate: string;
  semi_id: string | null;
  semi_plate: string;
  tractor_n?: string | null;
  semi_n?: string | null;
  modalidad_tracking: 'EQUIPO_ACOPLADO' | 'SOLO_TRACTOR' | 'SOLO_SEMI' | 'UNIDAD';
  zone_id: string | null;
  zone_name: string;
  box_id: string | null;
  box_name: string;
  preasignado_zones?: string[];
  holds_count?: number;
  en_proceso_activo?: boolean;
  liberado_circuito?: boolean;
  ubicacion_actual_box?: string | null;
  ubicacion_actual_zone?: string | null;
  acercandose_zone_name?: string | null;
  ubicacion_actual_at?: string | null;
  ubicacion_actual_estado?: UbicacionActualEstado | null;
  ubicacion_responsable?: string | null;
  estacionamiento_id?: string | null;
  estacionamiento_nombre?: string | null;
  estacionado_at?: string | null;
  encargado_nombre?: string | null;
  encargado_confirmado_at?: string | null;
  usuarios_nombres?: string[];
  ultimo_proceso_interrumpido?: boolean;
  cerrado_por_coordinacion?: boolean;
  salida_previa_at?: string | null;
  salida_origen_box?: string | null;
  salida_origen_zone?: string | null;
  salida_origen_responsable?: string | null;
  created_at?: string | null;
  timestamp: string | null;
  notes: ProcesoNota[];
  notes_count: number;
  ultima_tarea?: string | null;
  ultima_tarea_usuario?: string | null;
  ultima_tarea_at?: string | null;
  is_temp?: boolean;
}

export type ProcesoTimelineStatus =
  | 'TERMINADO'
  | 'INTERRUMPIDO'
  | 'EN_CURSO'
  | 'PREASIGNADO';

export interface CircuitoTimelineStep {
  proceso_id: string;
  alcance?: ProcesoAlcance;
  zone_id: string;
  zone_name: string;
  status: ProcesoTimelineStatus;
  orden: number | null;
  pendiente_at: string;
  box_name?: string | null;
  encargado_nombre?: string | null;
  cerrado_por_coordinacion?: boolean;
  anulado_at?: string | null;
}

export interface BoardResponse {
  success: boolean;
  activos: PlaneacionCard[];
  holds?: PlaneacionHold[];
  circuitos_abiertos?: CircuitoAbierto[];
  circuitos_terminados?: CircuitoTerminado[];
  circuitos_timelines?: Record<string, CircuitoTimelineStep[]>;
  catalog: PlaneacionCatalog;
  taller_zone_map?: TallerZoneRenderMap | null;
  zonas_destino?: Array<{ id: string; zone_name: string }>;
  updatedAt: number;
}

export interface TrayectoriaStep {
  etapa_ciclo: 'HISTORICO_COLD' | 'ACTIVO_HOT' | 'PLANIFICADO_HOLD';
  estado_proceso: EstadoProceso;
  box_name: string;
  zone_name: string;
  orden: number | null;
  llegada_at: string | null;
  inicio_at: string | null;
  salida_at: string | null;
  anulado_at?: string | null;
  duracion_espera_min: number | null;
  duracion_trabajo_min: number | null;
  duracion_total_min: number | null;
  usuarios_nombres: string[];
  encargado_nombre?: string | null;
  encargado_at?: string | null;
  nota_planificacion: string | null;
  notes_count: number;
  ultima_nota: string | null;
}

export interface ProcesoEvento {
  id: string;
  proceso_id: string | null;
  hold_id: string | null;
  box_name: string;
  zone_name: string;
  accion: string;
  etapa_origen: string;
  etapa_destino: string;
  llegada_at_snapshot: string | null;
  inicio_at_snapshot: string | null;
  salida_at_snapshot: string | null;
  actor_usuario_nombre: string | null;
  origen: string;
  metadata: Record<string, unknown>;
  evento_at: string;
}

export interface TrayectoriaIntervencion {
  circuito_ingreso_at: string | null;
  alcance: ProcesoAlcance;
  zone_name: string;
  encargado_nombre: string;
  created_at: string;
  empezo_at: string | null;
  termino_at: string | null;
  anulado_at: string | null;
}

export interface TrayectoriaResponse {
  success: boolean;
  historial: PlaneacionCard[];
  ubicacion_actual: PlaneacionCard[];
  recorrido_programado: PlaneacionHold[];
  timeline: TrayectoriaStep[];
  intervenciones?: TrayectoriaIntervencion[];
  eventos?: ProcesoEvento[];
  queryMs: number;
}

export interface ReasignarOperarioBoxResponse {
  success: boolean;
  changed: boolean;
  previousBoxId: string | null;
  assignedProcesosIds?: string[];
  operario: {
    id: string;
    nombre_usuario: string;
    rol: 'operario';
    zone_id: string;
    box_id: string | null;
    box_name: string | null;
  };
}

export interface QuitarOperarioProcesoResponse {
  success: boolean;
  changed: boolean;
  procesoId: string;
  operarioId: string;
  zoneId: string;
  usuarios_ids: string[];
  usuarios_nombres: string[];
}

export type SeguimientoPeriodo = 'dia' | 'semana' | 'mes';

export type SeguimientoEstadoUbicacion =
  | 'ADENTRO'
  | 'AFUERA'
  | 'EN_ZONA'
  | 'TERMINADO_SIN_ENTREGA'
  | 'ENTREGADO'
  | 'SIN_UBICACION';

export interface SeguimientoCircuitoActivoItem {
  circuito_id: string;
  proceso_id: string;
  alcance: 'CONJUNTO' | 'TRACTOR' | 'SEMI';
  tractor_plate: string;
  semi_plate: string;
  tractor_n: string | null;
  semi_n: string | null;
  zone_id: string | null;
  zone_name: string;
  box_id: string | null;
  box_name: string | null;
  estado_ubicacion: SeguimientoEstadoUbicacion;
  desde_at: string;
  ingreso_circuito_at: string;
  ultima_interaccion_at: string;
  ultimo_usuario_id: string | null;
  ultimo_usuario_nombre: string;
  ultimo_usuario_rol: 'coordinacion' | 'encargado_zona' | 'operario' | null;
  notes: ProcesoNota[];
  notes_count: number;
}

export interface SeguimientoRankingUserItem {
  user_id: string;
  nombre_usuario: string;
  rol: 'encargado_zona' | 'operario';
  zone_id: string | null;
  zone_name: string;
  box_id: string | null;
  box_name: string | null;
  completadas: number;
  asignadas_activas: number;
  entregas_confirmadas: number;
  racha_dias: number;
  tiempo_medio_min: number | null;
}

export interface SeguimientoOverviewResponse {
  success: boolean;
  periodo: SeguimientoPeriodo;
  desde_at: string;
  generated_at: string;
  zones: Array<{ id: string; zone_name: string }>;
  circuitos_activos: SeguimientoCircuitoActivoItem[];
  ranking: SeguimientoRankingUserItem[];
}

export interface SeguimientoHistorialItem {
  item_id: string;
  circuito_id: string;
  tipo: 'UBICACION' | 'INTERVENCION';
  tractor_plate: string;
  semi_plate: string;
  tractor_n: string | null;
  semi_n: string | null;
  zone_name: string;
  box_name: string | null;
  box_estado: string | null;
  inicio_at: string | null;
  fin_at: string | null;
  duracion_min: number | null;
  estado_cumplimiento: 'CUMPLIDO' | 'EN_CURSO';
}

export interface SeguimientoUsuarioHistorialResponse {
  success: boolean;
  periodo: SeguimientoPeriodo;
  usuario: {
    user_id: string;
    nombre_usuario: string;
    rol: 'encargado_zona' | 'operario';
    zone_id: string | null;
    zone_name: string;
    box_id: string | null;
    box_name: string | null;
  };
  items: SeguimientoHistorialItem[];
  limit: number;
  offset: number;
}
