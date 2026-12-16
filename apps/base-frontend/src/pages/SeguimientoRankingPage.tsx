import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Flame,
  Loader2,
  LogOut,
  MessageSquare,
  RefreshCw,
  Trophy,
  User,
  X,
} from 'lucide-react';
import { CoordinacionLoginWall } from '../components/kanban/CoordinacionLoginWall';
import { UnitLicensePlate } from '../components/common/UnitLicensePlate';
import { splitHourAndDate } from '../components/common/CardTimestamp';
import { toFriendlyErrorMessage } from '../utils/friendlyErrorCopy';
import {
  fetchSeguimientoOverview,
  fetchSeguimientoUsuarioHistorial,
  getSavedCoordinacionUser,
  logoutUsuarioCoordinacion,
  subscribePlaneacionSocket,
  verificarAccesoCoordinacion,
} from '../services/planeacionApi';
import type {
  SeguimientoCircuitoActivoItem,
  SeguimientoEstadoUbicacion,
  SeguimientoOverviewResponse,
  SeguimientoPeriodo,
  SeguimientoRankingUserItem,
  SeguimientoUsuarioHistorialResponse,
  UsuarioCoordinacionSession,
} from '../types/planeacion';

function formatElapsed(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return '—';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '—';
  const diffMin = Math.max(0, Math.floor((nowMs - ts) / 60000));
  if (diffMin < 60) return `${diffMin}m`;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  if (h < 24) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? `${d}d ${remH}h` : `${d}d`;
}

function formatDurationMin(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return '—';
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatShortTimestamp(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  if (!parts) return '—';
  return parts.isToday ? parts.hour : `${parts.hour} · ${parts.date}`;
}

function formatEstadoLabel(estado: SeguimientoEstadoUbicacion): string {
  switch (estado) {
    case 'ADENTRO':
      return 'Adentro';
    case 'AFUERA':
      return 'Afuera';
    case 'EN_ZONA':
      return 'En Zona';
    case 'TERMINADO_SIN_ENTREGA':
      return 'Terminado (sin entrega)';
    case 'ENTREGADO':
      return 'Entregado';
    default:
      return 'Sin ubicación';
  }
}

function formatRolLabel(rol: string | null | undefined): string {
  if (rol === 'encargado_zona') return 'Encargado';
  if (rol === 'operario') return 'Operario';
  if (rol === 'coordinacion') return 'Coordinación';
  return '—';
}

function formatAlcanceLabel(alcance: string | null | undefined): string {
  if (!alcance) return '—';
  switch (alcance) {
    case 'EQUIPO_ACOPLADO':
      return 'Tractor + Semi';
    case 'SOLO_TRACTOR':
      return 'Solo tractor';
    case 'SOLO_SEMI':
      return 'Solo semi';
    default:
      return alcance.replace(/_/g, ' ').toLowerCase();
  }
}

const PERIODOS: Array<{ id: SeguimientoPeriodo; label: string }> = [
  { id: 'dia', label: 'Hoy' },
  { id: 'semana', label: '7 Días' },
  { id: 'mes', label: '30 Días' },
];

export const SeguimientoRankingPage: React.FC = () => {
  const [authUser, setAuthUser] = useState<UsuarioCoordinacionSession | null>(() =>
    getSavedCoordinacionUser()
  );
  const [authChecking, setAuthChecking] = useState(true);
  const [periodo, setPeriodo] = useState<SeguimientoPeriodo>('semana');
  const [selectedZoneId, setSelectedZoneId] = useState<string>('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'encargado_zona' | 'operario'>('all');
  const [data, setData] = useState<SeguimientoOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedCircuitoId, setExpandedCircuitoId] = useState<string | null>(null);

  // Drawer C2 On-Demand de historial por user uuid
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [historialLoading, setHistorialLoading] = useState(false);
  const [historialError, setHistorialError] = useState<string | null>(null);
  const [historialData, setHistorialData] = useState<SeguimientoUsuarioHistorialResponse | null>(
    null
  );

  useEffect(() => {
    let active = true;
    const verify = async () => {
      try {
        const res = await verificarAccesoCoordinacion();
        if (!active) return;
        if (res.authorized && res.user) {
          setAuthUser(res.user);
        } else if (!res.transientError) {
          setAuthUser(null);
        }
      } finally {
        if (active) setAuthChecking(false);
      }
    };
    void verify();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!authUser) return;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await fetchSeguimientoOverview({
          periodo,
          zoneId: selectedZoneId || null,
        });
        setData(res);
      } catch (err) {
        setError(toFriendlyErrorMessage(err, 'No pudimos cargar los datos de seguimiento.'));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [authUser, periodo, selectedZoneId]
  );

  useEffect(() => {
    if (!authUser) return;
    void loadOverview(false);
  }, [authUser, loadOverview]);

  useEffect(() => {
    if (!authUser) return;
    const unsubscribe = subscribePlaneacionSocket(() => {
      void loadOverview(true);
    });
    return unsubscribe;
  }, [authUser, loadOverview]);

  useEffect(() => {
    if (!authUser || !selectedUserId) {
      setHistorialData(null);
      setHistorialError(null);
      return;
    }
    let active = true;
    setHistorialLoading(true);
    setHistorialError(null);
    fetchSeguimientoUsuarioHistorial(selectedUserId, { periodo, limit: 60, offset: 0 })
      .then((res) => {
        if (active) setHistorialData(res);
      })
      .catch((err) => {
        if (active) {
          setHistorialError(toFriendlyErrorMessage(err, 'No pudimos cargar el historial de tareas.'));
        }
      })
      .finally(() => {
        if (active) setHistorialLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authUser, selectedUserId, periodo]);

  const filteredRanking = useMemo<SeguimientoRankingUserItem[]>(() => {
    const list = data?.ranking || [];
    if (roleFilter === 'all') return list;
    return list.filter((u) => u.rol === roleFilter);
  }, [data?.ranking, roleFilter]);

  const podium = useMemo(
    () => filteredRanking.filter((u) => u.completadas > 0).slice(0, 3),
    [filteredRanking]
  );

  const circuitosActivos = data?.circuitos_activos || [];

  const handleLogout = async () => {
    await logoutUsuarioCoordinacion();
    setAuthUser(null);
    setData(null);
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#070A0F] text-slate-200 flex items-center justify-center gap-2 text-sm">
        <Loader2
          className="w-4 h-4 animate-spin text-emerald-400"
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
        />
        <span>Verificando sesión...</span>
      </div>
    );
  }

  if (!authUser) {
    return <CoordinacionLoginWall theme="dark" onAuthenticated={(u) => setAuthUser(u)} />;
  }

  return (
    <div className="min-h-screen bg-[#070A0F] text-[#F8FAFC] flex flex-col">
      {/* Navbar minimalista (100% lectura, cero links cruzados) */}
      <header className="sticky top-0 z-20 bg-[#0A0E15]/95 backdrop-blur border-b border-slate-700/80 px-4 lg:px-6 h-14 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <Activity
            className="w-4 h-4 text-emerald-400 shrink-0"
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
          />
          <h1 className="text-sm font-bold tracking-wider uppercase text-white truncate">
            Seguimiento &amp; Cumplimientos
          </h1>
          <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-mono text-slate-300">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>Solo lectura</span>
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadOverview(false)}
            disabled={loading}
            aria-label="Actualizar seguimiento"
            className="h-9 sm:h-8 px-3 rounded-lg border border-slate-500 hover:bg-slate-800/80 active:scale-[0.98] text-slate-200 hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F]"
          >
            <RefreshCw
              className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
            />
            <span className="hidden sm:inline">Actualizar</span>
          </button>

          <span className="text-xs font-mono font-semibold text-slate-200 select-none">
            {authUser.nombre_usuario}
          </span>

          <button
            type="button"
            onClick={() => void handleLogout()}
            aria-label="Cerrar sesión"
            title="Cerrar sesión"
            className="w-11 h-11 sm:w-8 sm:h-8 rounded-lg border border-transparent hover:border-red-400/50 text-slate-300 hover:text-red-300 hover:bg-red-950/40 active:scale-[0.98] inline-flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F]"
          >
            <LogOut className="w-4 h-4" strokeWidth={2} aria-hidden="true" focusable="false" />
          </button>
        </div>
      </header>

      {/* Barra de filtros */}
      <div className="border-b border-slate-700/80 bg-[#0A0E15]/60 px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2" role="group" aria-label="Período del ranking">
          {PERIODOS.map((p) => {
            const active = periodo === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriodo(p.id)}
                className={`h-9 sm:h-8 px-3 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F] ${
                  active
                    ? 'border border-transparent bg-emerald-700 hover:bg-emerald-800 text-white'
                    : 'border border-slate-500 text-slate-200 hover:bg-slate-800/80'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filtrar por zona"
            value={selectedZoneId}
            onChange={(e) => setSelectedZoneId(e.target.value)}
            className="h-9 sm:h-8 px-2.5 rounded-lg bg-[#0E131E] border border-slate-500 text-xs text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F]"
          >
            <option value="">Todas las zonas</option>
            {(data?.zones || []).map((z) => (
              <option key={z.id} value={z.id}>
                {z.zone_name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar ranking por rol"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as 'all' | 'encargado_zona' | 'operario')}
            className="h-9 sm:h-8 px-2.5 rounded-lg bg-[#0E131E] border border-slate-500 text-xs text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F]"
          >
            <option value="all">Todos los roles</option>
            <option value="encargado_zona">Encargados de zona</option>
            <option value="operario">Operarios</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="mx-4 lg:mx-6 mt-4 rounded-xl border border-red-500/50 bg-red-950/40 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      <main className="flex-1 px-4 lg:px-6 py-5 grid grid-cols-1 xl:grid-cols-12 gap-5 max-w-[1680px] w-full mx-auto">
        {/* BLOQUE 1: CIRCUITOS ACTIVOS ("Colgados": circuito activo + zona + box + tiempo + último user) */}
        <section
          aria-label="Circuitos activos en planta"
          className="xl:col-span-7 rounded-2xl bg-[#0A0E15] border border-slate-700/80 flex flex-col overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-slate-700/80 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock
                className="w-4 h-4 text-amber-400 shrink-0"
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
              />
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-100">
                Circuitos Activos ({circuitosActivos.length})
              </h2>
            </div>
            <span className="text-xs font-mono text-slate-300">
              Ordenados por mayor tiempo sin movimiento
            </span>
          </div>

          <div className="overflow-x-auto">
            {loading && !data ? (
              <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-300">
                <Loader2
                  className="w-4 h-4 animate-spin"
                  strokeWidth={2}
                  aria-hidden="true"
                  focusable="false"
                />
                <span>Cargando circuitos activos...</span>
              </div>
            ) : circuitosActivos.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-300">
                No hay circuitos activos para el filtro seleccionado.
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-700/80 text-[11.5px] font-mono uppercase tracking-wider text-slate-300">
                    <th className="py-2.5 pl-4 pr-2">Circuito Activo</th>
                    <th className="py-2.5 px-2">Zona / Box</th>
                    <th className="py-2.5 px-2">Tiempo</th>
                    <th className="py-2.5 pl-2 pr-4">Último usuario</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-xs">
                  {circuitosActivos.map((item: SeguimientoCircuitoActivoItem) => {
                    const rowKey = `${item.circuito_id}:${item.proceso_id}`;
                    const isExpanded = expandedCircuitoId === rowKey;
                    const elapsedMs = Math.max(
                      0,
                      nowMs - new Date(item.ultima_interaccion_at).getTime()
                    );
                    const isStaleHigh = elapsedMs >= 8 * 60 * 60 * 1000;
                    const isStaleMid = !isStaleHigh && elapsedMs >= 3 * 60 * 60 * 1000;

                    return (
                      <React.Fragment key={rowKey}>
                        <tr
                          tabIndex={0}
                          onClick={() => setExpandedCircuitoId(isExpanded ? null : rowKey)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setExpandedCircuitoId(isExpanded ? null : rowKey);
                            }
                          }}
                          className="hover:bg-slate-800/45 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400"
                        >
                          <td className="py-2.5 pl-4 pr-2 align-middle">
                            <div className="flex items-center gap-2">
                              {item.notes_count > 0 ? (
                                isExpanded ? (
                                  <ChevronDown
                                    className="w-4 h-4 text-slate-300 shrink-0"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                    focusable="false"
                                  />
                                ) : (
                                  <ChevronRight
                                    className="w-4 h-4 text-slate-400 shrink-0"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                    focusable="false"
                                  />
                                )
                              ) : (
                                <span className="w-4 shrink-0" />
                              )}
                              <div className="flex flex-wrap items-center gap-1.5">
                                {item.tractor_plate && (
                                  <UnitLicensePlate
                                    plate={item.tractor_plate}
                                    label="Tractor"
                                    size="xs"
                                    numberValue={item.tractor_n}
                                  />
                                )}
                                {item.semi_plate && (
                                  <UnitLicensePlate
                                    plate={item.semi_plate}
                                    label="Semi"
                                    size="xs"
                                    numberValue={item.semi_n}
                                  />
                                )}
                              </div>
                            </div>
                          </td>

                          <td className="py-2.5 px-2 align-middle">
                            <div className="flex flex-col leading-tight">
                              <span className="font-semibold text-slate-100">
                                {item.zone_name}
                                {item.box_name ? ` · ${item.box_name}` : ''}
                              </span>
                              <span className="text-[11.5px] font-mono uppercase tracking-wider text-slate-400 mt-0.5">
                                {formatEstadoLabel(item.estado_ubicacion)}
                              </span>
                            </div>
                          </td>

                          <td className="py-2.5 px-2 align-middle">
                            <div className="flex flex-col font-numeric tabular-nums leading-tight">
                              <span
                                className={`font-bold ${
                                  isStaleHigh
                                    ? 'text-red-300'
                                    : isStaleMid
                                    ? 'text-amber-300'
                                    : 'text-emerald-300'
                                }`}
                              >
                                {formatElapsed(item.desde_at, nowMs)}
                              </span>
                              <span className="text-[11.5px] text-slate-400">
                                desde {formatShortTimestamp(item.desde_at)}
                              </span>
                            </div>
                          </td>

                          <td className="py-2.5 pl-2 pr-4 align-middle">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex flex-col leading-tight min-w-0">
                                <span className="font-semibold text-slate-100 truncate">
                                  {item.ultimo_usuario_nombre}
                                </span>
                                <span className="text-[11.5px] font-mono text-slate-400">
                                  {formatRolLabel(item.ultimo_usuario_rol)} ·{' '}
                                  {formatShortTimestamp(item.ultima_interaccion_at)}
                                </span>
                              </div>
                              {item.notes_count > 0 && (
                                <span
                                  title={`${item.notes_count} nota(s) en el circuito`}
                                  className="inline-flex items-center gap-1 text-[11.5px] font-numeric text-slate-300 shrink-0"
                                >
                                  <MessageSquare
                                    className="w-3.5 h-3.5 shrink-0"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                    focusable="false"
                                  />
                                  <span>{item.notes_count}</span>
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-[#0E131E]">
                            <td colSpan={4} className="px-6 py-3 border-t border-slate-800">
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-center gap-4 text-xs font-mono text-slate-300">
                                  <span>
                                    Ingreso a planta: {formatShortTimestamp(item.ingreso_circuito_at)}{' '}
                                    ({formatElapsed(item.ingreso_circuito_at, nowMs)})
                                  </span>
                                  <span>Equipo: {formatAlcanceLabel(item.alcance)}</span>
                                </div>
                                {item.notes.length === 0 ? (
                                  <p className="text-xs italic text-slate-400">
                                    Sin notas registradas en el circuito.
                                  </p>
                                ) : (
                                  <div className="space-y-1.5 pt-1">
                                    {item.notes.map((n) => (
                                      <div
                                        key={n.id}
                                        className="rounded-lg bg-[#0A0E15] border border-slate-700/80 px-3 py-2 text-xs"
                                      >
                                        <div className="flex items-center justify-between gap-2 text-[11.5px] mb-0.5">
                                          <span className="font-bold text-amber-300">
                                            {n.location || 'Coordinación'}
                                            {n.usuario ? (
                                              <span className="font-normal text-slate-200 ml-1.5">
                                                {n.usuario}
                                              </span>
                                            ) : null}
                                          </span>
                                          <span className="font-numeric text-slate-400">
                                            {formatShortTimestamp(n.timestamp)}
                                          </span>
                                        </div>
                                        <p className="text-slate-100 leading-relaxed">{n.texto}</p>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {/* BLOQUE 2: GAMIFICATION & RANKING DE CUMPLIMIENTOS (Sin porcentajes · clic -> historial por UUID) */}
        <section
          aria-label="Ranking de asignaciones y cumplimientos por usuario"
          className="xl:col-span-5 rounded-2xl bg-[#0A0E15] border border-slate-700/80 flex flex-col overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-slate-700/80 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Trophy
                className="w-4 h-4 text-emerald-400 shrink-0"
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
              />
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-100">
                Ranking de Cumplimientos ({filteredRanking.length})
              </h2>
            </div>
            <span className="text-xs font-mono text-slate-300">Clic en usuario → Historial</span>
          </div>

          {/* Podio sobrio Top 3 */}
          {podium.length > 0 && (
            <div className="p-3.5 border-b border-slate-700/80 grid grid-cols-3 gap-2">
              {podium.map((u, idx) => (
                <button
                  key={u.user_id}
                  type="button"
                  onClick={() => setSelectedUserId(u.user_id)}
                  className={`rounded-xl border p-2.5 text-left transition-all active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F] ${
                    idx === 0
                      ? 'border-amber-400/60 bg-amber-500/10 hover:bg-amber-500/15'
                      : 'border-slate-500 bg-[#0E131E] hover:border-slate-400'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <span className="font-mono text-[11.5px] font-bold text-slate-300">
                      #{idx + 1}
                    </span>
                    {idx === 0 ? (
                      <Trophy
                        className="w-4 h-4 text-amber-400 shrink-0"
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                      />
                    ) : (
                      <Award
                        className="w-4 h-4 text-slate-300 shrink-0"
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                      />
                    )}
                  </div>
                  <p className="text-xs font-bold text-white truncate">{u.nombre_usuario}</p>
                  <p className="text-[11.5px] text-slate-400 truncate">
                    {u.zone_name || formatRolLabel(u.rol)}
                  </p>
                  <div className="mt-2 flex items-baseline justify-between font-numeric tabular-nums">
                    <span className="text-base font-black text-emerald-300">{u.completadas}</span>
                    {u.racha_dias > 0 && (
                      <span className="inline-flex items-center gap-0.5 text-[11.5px] text-amber-300">
                        <Flame
                          className="w-3.5 h-3.5 shrink-0"
                          strokeWidth={2}
                          aria-hidden="true"
                          focusable="false"
                        />
                        <span>{u.racha_dias}d</span>
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* Tabla completa por user UUID */}
          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-700/80 text-[11.5px] font-mono uppercase tracking-wider text-slate-300">
                  <th className="py-2.5 pl-4 pr-2">#</th>
                  <th className="py-2.5 px-2">Usuario</th>
                  <th className="py-2.5 px-2 text-right">Cumplidas</th>
                  <th className="py-2.5 px-2 text-right">Activas</th>
                  <th className="py-2.5 pl-2 pr-4 text-right">T. Medio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-xs">
                {filteredRanking.map((u, idx) => {
                  const isSelected = selectedUserId === u.user_id;
                  return (
                    <tr
                      key={u.user_id}
                      tabIndex={0}
                      onClick={() => setSelectedUserId(u.user_id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedUserId(u.user_id);
                        }
                      }}
                      className={`cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400 ${
                        isSelected ? 'bg-emerald-500/15' : 'hover:bg-slate-800/45'
                      }`}
                    >
                      <td className="py-2.5 pl-4 pr-2 font-mono text-xs text-slate-400 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex flex-col leading-tight min-w-0">
                          <span className="font-semibold text-slate-100 truncate">
                            {u.nombre_usuario}
                          </span>
                          <span className="text-[11.5px] font-mono text-slate-400 truncate">
                            {formatRolLabel(u.rol)}
                            {u.zone_name ? ` · ${u.zone_name}` : ''}
                            {u.box_name ? ` · ${u.box_name}` : ''}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-numeric tabular-nums font-bold text-emerald-300">
                        {u.completadas}
                      </td>
                      <td className="py-2.5 px-2 text-right font-numeric tabular-nums text-slate-200">
                        {u.asignadas_activas}
                      </td>
                      <td className="py-2.5 pl-2 pr-4 text-right font-numeric tabular-nums text-slate-300">
                        {formatDurationMin(u.tiempo_medio_min)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {/* BLOQUE 3: DRAWER PROGRESIVO DE HISTORIAL POR USER UUID (C2 On-Demand · Solo Lectura) */}
      {selectedUserId && (
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px] flex justify-end"
          onClick={() => setSelectedUserId(null)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Historial de procesos por usuario"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg h-full bg-[#0A0E15] border-l border-slate-600 flex flex-col shadow-2xl"
          >
            <div className="px-5 py-4 border-b border-slate-700/80 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-[#0E131E] border border-slate-500 flex items-center justify-center text-emerald-300 shrink-0">
                  <User className="w-4 h-4" strokeWidth={2} aria-hidden="true" focusable="false" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-white truncate">
                    {historialData?.usuario.nombre_usuario || 'Historial de usuario'}
                  </h3>
                  <p className="text-xs font-mono text-slate-300 truncate">
                    {historialData
                      ? `${formatRolLabel(historialData.usuario.rol)}${
                          historialData.usuario.zone_name
                            ? ` · ${historialData.usuario.zone_name}`
                            : ''
                        }${
                          historialData.usuario.box_name ? ` · ${historialData.usuario.box_name}` : ''
                        }`
                      : 'Cargando datos...'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUserId(null)}
                aria-label="Cerrar historial"
                className="w-11 h-11 sm:w-8 sm:h-8 rounded-lg border border-transparent hover:border-slate-500 text-slate-300 hover:text-white hover:bg-slate-800/80 active:scale-[0.98] flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F]"
              >
                <X className="w-4 h-4" strokeWidth={2} aria-hidden="true" focusable="false" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {historialLoading ? (
                <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-300">
                  <Loader2
                    className="w-4 h-4 animate-spin text-emerald-400"
                    strokeWidth={2}
                    aria-hidden="true"
                    focusable="false"
                  />
                  <span>Cargando historial de tareas...</span>
                </div>
              ) : historialError ? (
                <div className="rounded-xl border border-red-500/50 bg-red-950/40 p-3 text-xs text-red-200">
                  {historialError}
                </div>
              ) : !historialData || historialData.items.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-300">
                  No tiene tareas registradas en este período.
                </div>
              ) : (
                historialData.items.map((row) => (
                  <div
                    key={`${row.tipo}:${row.item_id}`}
                    className="rounded-xl bg-[#0E131E] border border-slate-700/80 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {row.tractor_plate && (
                          <UnitLicensePlate
                            plate={row.tractor_plate}
                            label="Tractor"
                            size="xs"
                            numberValue={row.tractor_n}
                          />
                        )}
                        {row.semi_plate && (
                          <UnitLicensePlate
                            plate={row.semi_plate}
                            label="Semi"
                            size="xs"
                            numberValue={row.semi_n}
                          />
                        )}
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 font-mono text-[11.5px] font-bold uppercase tracking-wider ${
                          row.estado_cumplimiento === 'CUMPLIDO'
                            ? 'text-emerald-300'
                            : 'text-amber-300'
                        }`}
                      >
                        {row.estado_cumplimiento === 'CUMPLIDO' ? (
                          <CheckCircle2
                            className="w-3.5 h-3.5 shrink-0"
                            strokeWidth={2}
                            aria-hidden="true"
                            focusable="false"
                          />
                        ) : (
                          <Clock
                            className="w-3.5 h-3.5 shrink-0"
                            strokeWidth={2}
                            aria-hidden="true"
                            focusable="false"
                          />
                        )}
                        <span>{row.estado_cumplimiento === 'CUMPLIDO' ? 'Cumplido' : 'En curso'}</span>
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-xs text-slate-200">
                      <span className="truncate">
                        {row.zone_name}
                        {row.box_name ? ` · ${row.box_name}` : ''}
                        {row.box_estado ? ` (${row.box_estado})` : ''}
                      </span>
                      <span className="font-numeric tabular-nums text-slate-300 shrink-0">
                        {row.duracion_min !== null ? formatDurationMin(row.duracion_min) : 'Activo'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[11.5px] font-mono text-slate-400">
                      <span>Inicio: {formatShortTimestamp(row.inicio_at)}</span>
                      <span>Fin: {row.fin_at ? formatShortTimestamp(row.fin_at) : '—'}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};

export default SeguimientoRankingPage;
