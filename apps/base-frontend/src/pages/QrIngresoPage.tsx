import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Loader2, Moon, ShieldAlert, Sun } from 'lucide-react';
import { GerLogo } from '../components/common/GerLogo';
import { toast } from 'sonner';
import {
  actualizarProcesoQr,
  completarAsignacionProcesoQr,
  confirmarAltaCircuitoQr,
  confirmarEntregaPorDominioQr,
  confirmarLlegadaZonaQr,
  getCachedEncargadoZonaUser,
  loginEncargadoZona,
  logoutEncargadoZona,
  QrApiError,
  resolveDominioTractor,
  verifyEncargadoZonaSession,
  type EncargadoZonaSession,
  type QrResolveTractorResult,
} from '../services/qrApi';
import type { EstadoBox } from '../types/planeacion';
import { extractDominioTractorFromQr } from '../services/qrDecoder';
import {
  consumePendingAndroidNav,
  playAssignmentNotificationTone,
  syncAndroidPushWithRetry,
} from '../services/androidPushBridge';
import { useQrTheme } from '../hooks/useQrTheme';
import { useQrZoneBoard, type MobileNotificationCopy } from '../hooks/useQrZoneBoard';
import {
  useMyZoneInterventions,
  type MyTaskStage,
} from '../hooks/useMyZoneInterventions';
import { QrMobileShell, type FieldTab } from '../components/qr/QrMobileShell';
import { QrScannerPanel } from '../components/qr/QrScannerPanel';
import {
  QrPostScanView,
  type PostScanDoneFeedback,
} from '../components/qr/QrPostScanView';
import { QrPendientesReservadosTab } from '../components/qr/QrPendientesReservadosTab';
import { QrBoxesTab } from '../components/qr/QrBoxesTab';
import { QrTerminadosTab } from '../components/qr/QrTerminadosTab';
import {
  QrActionBottomSheet,
  type QrBottomSheetState,
} from '../components/qr/QrActionBottomSheet';
import { splitHourAndDate } from '../components/common/CardTimestamp';
import { toFriendlyErrorMessage } from '../utils/friendlyErrorCopy';

type ScanPhase = 'scan' | 'resolving' | 'post_scan';

const TAB_TITLES: Record<FieldTab, string> = {
  scanner: 'Escáner QR',
  pendientes: 'Pendientes',
  boxes: 'Boxes',
  terminados: 'Terminados',
};
void TAB_TITLES;

function formatShortTime(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  return parts ? `${parts.date} ${parts.hour}` : '';
}

export const QrIngresoPage: React.FC = () => {
  const { theme, setTheme, toggleTheme } = useQrTheme();

  const [authChecking, setAuthChecking] = useState(true);
  const [sessionUser, setSessionUser] = useState<EncargadoZonaSession | null>(() =>
    getCachedEncargadoZonaUser()
  );

  // Login form
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Navegación de 4 tabs (soporta ?tab=pendientes desde deep-link de notificación)
  const [activeTab, setActiveTab] = useState<FieldTab>(() => {
    if (typeof window !== 'undefined') {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t === 'pendientes' || t === 'boxes' || t === 'terminados' || t === 'scanner') {
        return t;
      }
    }
    return 'scanner';
  });
  const [focusHoldId, setFocusHoldId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const h = new URLSearchParams(window.location.search).get('focusHold');
      return h && h.trim() ? h.trim() : null;
    }
    return null;
  });

  // Estado del Tab Escáner QR
  const [scanPhase, setScanPhase] = useState<ScanPhase>('scan');
  const [scanError, setScanError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resolved, setResolved] = useState<QrResolveTractorResult | null>(null);
  const [doneFeedback, setDoneFeedback] = useState<PostScanDoneFeedback | null>(null);

  // Bottom sheet para Tabs Pendientes y Boxes
  const [sheet, setSheet] = useState<QrBottomSheetState>(null);
  const [busyAsignacionProcesoId, setBusyAsignacionProcesoId] = useState<string | null>(null);

  const handledQueryRawRef = useRef(false);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCompleteAsignacionRef = useRef<(procesoId: string) => Promise<void>>(async () => {});
  const handleLocateMyTaskRef = useRef<
    (target: { id: string; stage: MyTaskStage }) => void
  >(() => {});

  const handleUnauthorized = useCallback((message: string) => {
    setSessionUser(null);
    setLoginError(message);
    setActiveTab('scanner');
    setScanPhase('scan');
    setSheet(null);
  }, []);

  const handleAssignedNotification = useCallback(
    (notif: {
      title: string;
      body: string;
      mobile?: MobileNotificationCopy;
      holdId?: string;
    }) => {
      playAssignmentNotificationTone();
      toast.info(notif.mobile?.title ?? notif.title, {
        description: notif.mobile?.text ?? notif.body,
        duration: 7000,
        action: {
          label: 'Ver',
          onClick: () => {
            setFocusHoldId(notif.holdId || null);
            setActiveTab('pendientes');
          },
        },
      });
    },
    []
  );

  const handleTerminadoPendingTask = useCallback(
    (notif: {
      title: string;
      body: string;
      mobile?: MobileNotificationCopy;
      procesoId?: string;
      intervencionId: string;
    }) => {
      playAssignmentNotificationTone();
      toast.info(notif.mobile?.title ?? notif.title, {
        description: notif.mobile?.text ?? notif.body,
        duration: 12000,
        action: {
          label: 'Marcar tarea hecha',
          onClick: () => {
            if (notif.procesoId) setFocusHoldId(notif.procesoId);
            void handleCompleteAsignacionRef.current(notif.intervencionId);
          },
        },
      });
    },
    []
  );

  const handleLocateMyTask = useCallback((target: { id: string; stage: MyTaskStage }) => {
    if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    setFocusHoldId(target.id);

    const nextTab: FieldTab =
      target.stage === 'INICIO'
        ? 'boxes'
        : target.stage === 'SALIDA'
        ? 'terminados'
        : 'pendientes';
    setActiveTab(nextTab);

    const escapeAttr = (val: string) =>
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(val)
        : val.replace(/"/g, '\\"');

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(
          `[data-qr-card-id="${escapeAttr(target.id)}"]`
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    focusTimerRef.current = setTimeout(() => {
      setFocusHoldId((prev) => (prev === target.id ? null : prev));
    }, 3200);
  }, []);
  handleLocateMyTaskRef.current = handleLocateMyTask;

  useEffect(() => {
    return () => {
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    };
  }, []);

  const handleCoEncargadoMoved = useCallback(
    (notif: {
      title: string;
      body: string;
      mobile?: MobileNotificationCopy;
      procesoId?: string;
      boxId?: string;
      stage?: 'LLEGADA' | 'INICIO';
    }) => {
      playAssignmentNotificationTone();
      toast.info(notif.mobile?.title ?? notif.title, {
        description: notif.mobile?.text ?? notif.body,
        duration: 9000,
        ...(notif.procesoId
          ? {
              action: {
                label: 'Ver',
                onClick: () => {
                  handleLocateMyTaskRef.current({
                    id: notif.procesoId!,
                    stage: notif.stage === 'INICIO' ? 'INICIO' : 'LLEGADA',
                  });
                },
              },
            }
          : {}),
      });
    },
    []
  );

  const {
    board: qrBoard,
    boxes,
    reservados,
    pendientes,
    terminados,
    zonasDestino,
    estacionamientos,
    counts,
    loading: boardLoading,
    error: boardError,
    refresh: refreshBoard,
  } = useQrZoneBoard(
    sessionUser,
    handleUnauthorized,
    handleAssignedNotification,
    handleTerminadoPendingTask,
    handleCoEncargadoMoved
  );

  const { items: myZoneTasks } = useMyZoneInterventions({
    holds: qrBoard?.holds,
    activos: qrBoard?.activos,
    currentUserId: sessionUser?.id,
    currentZoneId: sessionUser?.zone_id,
  });

  useEffect(() => {
    if (!focusHoldId || activeTab === 'scanner') return;
    const escapeAttr = (val: string) =>
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(val)
        : val.replace(/"/g, '\\"');
    const raf1 = requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-qr-card-id="${escapeAttr(focusHoldId)}"]`
      );
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return () => cancelAnimationFrame(raf1);
  }, [focusHoldId, activeTab, boxes.length, reservados.length, pendientes.length, terminados.length]);

  // 1. Verificación inicial de sesión persistente (30 días)
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await verifyEncargadoZonaSession();
        if (!active) return;
        if (res.authorized && res.user) {
          setSessionUser(res.user);
          setLoginError(null);
        } else if (res.transientError) {
          // Mantener caché local ante 5xx / cold start transitorio
        } else {
          setSessionUser(null);
          if (res.error && res.error !== 'Sesión no iniciada') {
            setLoginError(res.error);
          }
        }
      } catch {
        // Mantener caché local ante error de red transitorio
      } finally {
        if (active) setAuthChecking(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const resetScannerFlow = useCallback(() => {
    setScanPhase('scan');
    setScanError(null);
    setConfirmError(null);
    setSubmitting(false);
    setResolved(null);
    setDoneFeedback(null);
  }, []);

  const handleSelectTab = useCallback(
    (next: FieldTab) => {
      setActiveTab(next);
      if (next !== 'scanner' && scanPhase === 'post_scan' && doneFeedback) {
        resetScannerFlow();
      }
    },
    [scanPhase, doneFeedback, resetScannerFlow]
  );

  // 2. Resolver dominioTractor contra Hot RAM C1
  const lookupDominio = useCallback(
    async (dominioNormalizado: string) => {
      setActiveTab('scanner');
      setScanError(null);
      setConfirmError(null);
      setResolved(null);
      setDoneFeedback(null);
      setScanPhase('resolving');

      try {
        const result = await resolveDominioTractor(dominioNormalizado);
        setResolved(result);
        setScanPhase('post_scan');
      } catch (err) {
        if (err instanceof QrApiError && (err.status === 401 || err.status === 403)) {
          handleUnauthorized(err.message);
          return;
        }
        const msg = toFriendlyErrorMessage(err, 'No pudimos consultar esa patente. Intentá de nuevo.');
        setScanError(msg);
        toast.error(msg);
        setScanPhase('scan');
      }
    },
    [handleUnauthorized]
  );

  // 3. Soporte opcional ?raw=..., ?tab=..., y eventos nativos Android (FCM + deep-link onNewIntent)
  useEffect(() => {
    if (!sessionUser) return;
    const unsubToken = syncAndroidPushWithRetry(sessionUser, (msg) => {
      toast.warning('Avisos en el teléfono', { description: msg, duration: 10000 });
    });
    const applyAndroidNavigation = (detail?: { tab?: string; holdId?: string } | null) => {
      if (!detail) return;
      const t = detail.tab;
      if (t === 'pendientes' || t === 'boxes' || t === 'terminados' || t === 'scanner') {
        setActiveTab(t);
      } else {
        setActiveTab('pendientes');
      }
      if (detail.holdId) {
        setFocusHoldId(detail.holdId);
      }
      void refreshBoard(true);
    };
    const pendingNav = consumePendingAndroidNav();
    if (pendingNav) {
      applyAndroidNavigation(pendingNav);
    }
    const onAndroidNavigate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: string; holdId?: string }>).detail;
      applyAndroidNavigation(detail);
    };
    window.addEventListener('android:navigate', onAndroidNavigate);
    return () => {
      unsubToken();
      window.removeEventListener('android:navigate', onAndroidNavigate);
    };
  }, [sessionUser, refreshBoard]);

  useEffect(() => {
    if (!sessionUser || handledQueryRawRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const rawParam = params.get('raw');
    const tabParam = params.get('tab');
    const focusParam = params.get('focusHold');
    if (rawParam && rawParam.trim()) {
      handledQueryRawRef.current = true;
      window.history.replaceState(null, '', window.location.pathname);
      const dom = extractDominioTractorFromQr(rawParam);
      if (dom) {
        void lookupDominio(dom);
      } else {
        setActiveTab('scanner');
        setScanError('Este código QR no corresponde a un tractor válido. Probá buscar la patente en "Manual".');
      }
      return;
    }
    if (tabParam || focusParam) {
      handledQueryRawRef.current = true;
      if (
        tabParam === 'pendientes' ||
        tabParam === 'boxes' ||
        tabParam === 'terminados' ||
        tabParam === 'scanner'
      ) {
        setActiveTab(tabParam);
      }
      if (focusParam && focusParam.trim()) {
        setFocusHoldId(focusParam.trim());
      }
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [sessionUser, lookupDominio]);

  const handleCompleteAsignacion = useCallback(
    async (procesoId: string) => {
      if (busyAsignacionProcesoId) return;
      setBusyAsignacionProcesoId(procesoId);
      try {
        const res = await completarAsignacionProcesoQr(procesoId);
        if (res.delegatedTo?.encargado_nombre) {
          toast.success(`Tarea finalizada · Box delegado a ${res.delegatedTo.encargado_nombre}`);
        } else {
          toast.success('Tu tarea en la zona fue marcada como terminada.');
        }
        await refreshBoard(true);
      } catch (err) {
        toast.error(toFriendlyErrorMessage(err, 'No pudimos marcar tu tarea como hecha. Intentá de nuevo.'));
      } finally {
        setBusyAsignacionProcesoId(null);
      }
    },
    [busyAsignacionProcesoId, refreshBoard]
  );
  handleCompleteAsignacionRef.current = handleCompleteAsignacion;

  // Handlers de Login / Logout
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    if (!username.trim() || !password) {
      setLoginError('Ingresá usuario y contraseña.');
      return;
    }
    setLoginBusy(true);
    try {
      const user = await loginEncargadoZona(username, password);
      setSessionUser(user);
      setPassword('');
      setActiveTab('scanner');
      resetScannerFlow();
      toast.success(`Sesión iniciada: ${user.nombre_usuario}`);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Error al iniciar sesión.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    await logoutEncargadoZona();
    setSessionUser(null);
    setActiveTab('scanner');
    resetScannerFlow();
    setSheet(null);
  };

  const liveZoneName =
    qrBoard?.taller_zone_map?.zone_name?.trim() || sessionUser?.zone_name?.trim() || '';
  const zoneLabel = liveZoneName || 'tu zona';

  const handleConfirmIngreso = async (options: {
    tractorN: string | null;
    semiN: string | null;
    registrarLlegadaZona: boolean;
    estacionamientoId?: string | null;
    estacionamientoNombre?: string | null;
  }) => {
    if (!resolved || !resolved.found) return;
    const dominioToSubmit = resolved.dominio_registrado || resolved.dominio_normalizado;

    setConfirmError(null);
    setSubmitting(true);
    try {
      const res = await confirmarAltaCircuitoQr(dominioToSubmit, {
        tractorN: options.tractorN,
        semiN: options.semiN,
        registrarLlegadaZona: options.registrarLlegadaZona,
        estacionamientoId: options.estacionamientoId ?? null,
      });

      await refreshBoard(true);
      const parkedName =
        res.estacionamiento?.estacionamiento_nombre || options.estacionamientoNombre || null;
      const parkedAt = res.estacionamiento?.llegada_at || res.ingreso_at;
      setDoneFeedback({
        title: parkedName
          ? `Ingreso a Base · Estacionado en ${parkedName}`
          : options.registrarLlegadaZona
          ? `Ingreso a Base + Llegada a ${res.llegada_zona?.zone_name || zoneLabel}`
          : 'Ingreso a Base registrado',
        subtitle: parkedName
          ? `Estacionado en ${parkedName} · ${formatShortTime(parkedAt)}`
          : options.registrarLlegadaZona
          ? `Unidad en zona en ${res.llegada_zona?.zone_name || zoneLabel} · ${formatShortTime(res.ingreso_at)}`
          : `Ya figura dentro de Base · ${formatShortTime(res.ingreso_at)}`,
        dominio: dominioToSubmit,
        semiDominio: resolved.semi_dominio,
        tractorN: res.tractor_n ?? options.tractorN,
        semiN: res.semi_n ?? options.semiN,
        nextTabHint: options.registrarLlegadaZona ? 'pendientes' : null,
      });
      toast.success(
        parkedName
          ? `Ingreso + Estacionado en ${parkedName}: ${dominioToSubmit}`
          : options.registrarLlegadaZona
          ? `Ingreso + Llegada registrados: ${dominioToSubmit}`
          : `Ingreso a Base registrado: ${dominioToSubmit}`
      );
    } catch (err) {
      if (err instanceof QrApiError && (err.status === 401 || err.status === 403)) {
        handleUnauthorized(err.message);
        return;
      }
      const msg = toFriendlyErrorMessage(err, 'No pudimos registrar el ingreso. Intentá de nuevo.');
      setConfirmError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmLlegada = async () => {
    if (!resolved || !resolved.found) return;
    const dominioToSubmit = resolved.dominio_registrado || resolved.dominio_normalizado;

    setConfirmError(null);
    setSubmitting(true);
    try {
      const res = await confirmarLlegadaZonaQr(dominioToSubmit);
      await refreshBoard(true);
      setDoneFeedback({
        title: 'Llegada a Zona registrada',
        subtitle:
          res.mode === 'PROMOTED_HOLD'
            ? `Preasignación recibida en ${res.zone_name || zoneLabel}`
            : `Unidad en zona en ${res.zone_name || zoneLabel}`,
        dominio: dominioToSubmit,
        semiDominio: resolved.semi_dominio,
        tractorN: resolved.tractor_n,
        semiN: resolved.semi_n,
        nextTabHint: 'pendientes',
      });
      toast.success(`Llegada registrada en ${res.zone_name || zoneLabel}`);
    } catch (err) {
      if (err instanceof QrApiError && (err.status === 401 || err.status === 403)) {
        handleUnauthorized(err.message);
        return;
      }
      const msg = toFriendlyErrorMessage(err, 'No pudimos registrar la llegada. Intentá de nuevo.');
      setConfirmError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSacarDeZona = async (options: {
    procesoId: string;
    estacionamientoId: string;
    estacionamientoNombre: string;
    completarMiTarea?: boolean;
  }) => {
    if (!resolved || !resolved.found) return;
    const dominioToSubmit = resolved.dominio_registrado || resolved.dominio_normalizado;

    setConfirmError(null);
    setSubmitting(true);
    try {
      const res = await actualizarProcesoQr(options.procesoId, {
        action: 'FINALIZAR',
        estacionamientoId: options.estacionamientoId,
        ...(options.completarMiTarea ? { completarMiTarea: true } : {}),
      });
      await refreshBoard(true);
      const parkedName =
        res.estacionamiento?.estacionamiento_nombre || options.estacionamientoNombre;
      const parkedAt =
        res.estacionamiento?.llegada_at || res.salida_at || new Date().toISOString();
      setDoneFeedback({
        title: res.mi_tarea_completada
          ? `Estacionado en ${parkedName} · Tarea hecha`
          : `Estacionado en ${parkedName}`,
        subtitle: `Sacado de ${resolved.mi_zona?.zone_name || zoneLabel} · ${formatShortTime(parkedAt)}`,
        dominio: dominioToSubmit,
        semiDominio: resolved.semi_dominio,
        tractorN: resolved.tractor_n,
        semiN: resolved.semi_n,
        nextTabHint: 'terminados',
      });
      toast.success(
        res.mi_tarea_completada
          ? `Estacionado en ${parkedName} y tarea completada: ${dominioToSubmit}`
          : `Estacionado en ${parkedName}: ${dominioToSubmit}`
      );
    } catch (err) {
      if (err instanceof QrApiError && (err.status === 401 || err.status === 403)) {
        handleUnauthorized(err.message);
        return;
      }
      const msg = toFriendlyErrorMessage(
        err,
        'No pudimos sacar la unidad a estacionamiento. Intentá de nuevo.'
      );
      setConfirmError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleMoverEnTaller = async (options: {
    procesoId: string;
    isTrabajando: boolean;
    currentBoxId?: string | null;
    targetBoxId: string;
    targetBoxName: string;
    nextEstado: EstadoBox;
  }) => {
    if (!resolved || !resolved.found) return;
    const dominioToSubmit = resolved.dominio_registrado || resolved.dominio_normalizado;

    setConfirmError(null);
    setSubmitting(true);
    try {
      const isSameBoxToggle =
        options.isTrabajando && options.currentBoxId === options.targetBoxId;
      await actualizarProcesoQr(options.procesoId, {
        ...(options.isTrabajando ? {} : { action: 'INICIAR' }),
        ...(isSameBoxToggle ? {} : { boxId: options.targetBoxId }),
        estado: options.nextEstado,
      });
      await refreshBoard(true);
      setDoneFeedback({
        title: `Ubicado en ${options.targetBoxName} (${options.nextEstado.toUpperCase()})`,
        subtitle: `Movimiento aplicado en ${resolved.mi_zona?.zone_name || zoneLabel}`,
        dominio: dominioToSubmit,
        semiDominio: resolved.semi_dominio,
        tractorN: resolved.tractor_n,
        semiN: resolved.semi_n,
        nextTabHint: 'boxes',
      });
      toast.success(`Unidad en ${options.targetBoxName} (${options.nextEstado})`);
    } catch (err) {
      if (err instanceof QrApiError && (err.status === 401 || err.status === 403)) {
        handleUnauthorized(err.message);
        return;
      }
      const msg = toFriendlyErrorMessage(
        err,
        'No pudimos mover la unidad en taller. Intentá de nuevo.'
      );
      setConfirmError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmEntrega = async (destinoZoneId?: string | null) => {
    if (!resolved || !resolved.found) return;
    const dominioToSubmit = resolved.dominio_registrado || resolved.dominio_normalizado;

    setConfirmError(null);
    setSubmitting(true);
    try {
      const res = await confirmarEntregaPorDominioQr(dominioToSubmit, destinoZoneId);
      await refreshBoard(true);
      setDoneFeedback({
        title: `Entrega confirmada a ${res.destino_zone_name}`,
        subtitle: `Entregado desde ${res.zone_name || zoneLabel} · ${formatShortTime(res.entregado_at)}`,
        dominio: dominioToSubmit,
        semiDominio: resolved.semi_dominio,
        tractorN: resolved.tractor_n,
        semiN: resolved.semi_n,
        nextTabHint: 'terminados',
      });
      toast.success(`Entrega confirmada hacia ${res.destino_zone_name}`);
    } catch (err) {
      if (err instanceof QrApiError && (err.status === 401 || err.status === 403)) {
        handleUnauthorized(err.message);
        return;
      }
      const msg = toFriendlyErrorMessage(err, 'No pudimos confirmar la entrega. Intentá de nuevo.');
      setConfirmError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  // Pantalla de verificación inicial
  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#070A0F] text-slate-900 dark:text-[#F8FAFC] flex flex-col items-center justify-center p-6">
        <Loader2
          className="w-8 h-8 animate-spin text-emerald-700 dark:text-emerald-400 mb-3"
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
        />
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Verificando sesión de Encargado de Zona...
        </p>
      </div>
    );
  }

  // Pantalla Login (Light Default + Toggle + WCAG 2.2 · inputs 16px)
  if (!sessionUser) {
    return (
      <div className="min-h-[100dvh] bg-[#F8FAFC] dark:bg-[#070A0F] text-slate-900 dark:text-[#F8FAFC] flex flex-col justify-center px-5 py-8 pt-[calc(2rem+env(safe-area-inset-top))] pb-[calc(2rem+env(safe-area-inset-bottom))]">
        <div className="w-full max-w-sm mx-auto bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 shadow-sm">
          <div className="flex items-center justify-between gap-3 mb-5">
            <div
              className="w-11 h-11 rounded-xl bg-slate-900 text-white dark:bg-emerald-500/15 dark:border dark:border-emerald-500/40 dark:text-emerald-400 flex items-center justify-center shrink-0"
              role="img"
              aria-label="Flowsite Campo"
            >
              <GerLogo className="w-8 h-8" />
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'light' ? 'Activar modo oscuro' : 'Activar modo claro'}
              className="w-11 h-11 rounded-xl border border-slate-500 dark:border-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
            >
              {theme === 'light' ? (
                <Moon className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
              ) : (
                <Sun className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
              )}
            </button>
          </div>

          {loginError && (
            <div
              role="alert"
              className="mb-4 rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 px-3.5 py-3 text-sm text-red-900 dark:text-red-100 flex items-start gap-2.5"
            >
              <ShieldAlert
                className="w-5 h-5 shrink-0 mt-0.5 text-red-600 dark:text-red-400"
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
              />
              <span>{loginError}</span>
            </div>
          )}

          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="qr-user"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200 mb-1.5"
              >
                Usuario
              </label>
              <input
                id="qr-user"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={loginBusy}
                placeholder="nombreusuario"
                className="w-full h-12 rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-500 dark:border-slate-500 px-3.5 text-base text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
              />
            </div>

            <div>
              <label
                htmlFor="qr-pass"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200 mb-1.5"
              >
                Contraseña
              </label>
              <div className="relative">
                <input
                  id="qr-pass"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={loginBusy}
                  placeholder="••••••••"
                  className="w-full h-12 rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-500 dark:border-slate-500 pl-3.5 pr-14 text-base text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  disabled={loginBusy}
                  aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  className="w-11 h-11 rounded-xl absolute right-0.5 top-1/2 -translate-y-1/2 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
                >
                  {showPassword ? (
                    <EyeOff className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                  ) : (
                    <Eye className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loginBusy}
              className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] disabled:opacity-50 border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
              {loginBusy ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Ingresando...</span>
                </>
              ) : (
                'Iniciar sesión'
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <QrMobileShell
      activeTab={activeTab}
      user={sessionUser}
      theme={theme}
      pendientesCount={counts.pendientesReservados}
      boxesOcupados={counts.boxesOcupados}
      totalBoxes={counts.totalBoxes}
      terminadosCount={counts.terminados}
      myTaskItems={myZoneTasks}
      onSelectMyTask={handleLocateMyTask}
      onSelectTab={handleSelectTab}
      onSelectTheme={setTheme}
      onLogout={handleLogout}
    >
      {/* TAB 1: ESCÁNER QR (pantalla inicial por defecto) */}
      {activeTab === 'scanner' && (
        <>
          {scanPhase === 'scan' && (
            <QrScannerPanel
              active={activeTab === 'scanner' && scanPhase === 'scan'}
              externalError={scanError}
              onDominioDetected={(dom) => void lookupDominio(dom)}
            />
          )}

          {scanPhase === 'resolving' && (
            <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-8 flex flex-col items-center justify-center text-center gap-3 shadow-xs">
              <Loader2
                className="w-8 h-8 animate-spin text-emerald-700 dark:text-emerald-400"
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
              />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                Consultando estado de la unidad...
              </p>
            </div>
          )}

          {scanPhase === 'post_scan' && resolved && (
            <QrPostScanView
              resolved={resolved}
              zoneLabel={zoneLabel}
              boxes={boxes}
              currentUserId={sessionUser.id}
              submitting={submitting}
              confirmError={confirmError}
              doneFeedback={doneFeedback}
              onConfirmIngreso={handleConfirmIngreso}
              onConfirmLlegada={handleConfirmLlegada}
              onSacarDeZona={handleSacarDeZona}
              onMoverEnTaller={handleMoverEnTaller}
              onConfirmEntrega={handleConfirmEntrega}
              onResetScan={resetScannerFlow}
              onNavigateTab={handleSelectTab}
            />
          )}
        </>
      )}

      {/* TAB 2: PENDIENTES Y RESERVADOS */}
      {activeTab === 'pendientes' && (
        <div className="space-y-3">
          {boardError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 px-3.5 py-2.5 text-xs text-red-900 dark:text-red-100"
            >
              {boardError}
            </div>
          )}
          {boardLoading && reservados.length === 0 && pendientes.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-600 dark:text-slate-300">
              <Loader2 className="w-6 h-6 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
              <span className="text-sm">Cargando pendientes...</span>
            </div>
          ) : (
            <QrPendientesReservadosTab
              pendientes={pendientes}
              currentUserId={sessionUser.id}
              zoneName={liveZoneName}
              focusHoldId={focusHoldId}
              busyAsignacionProcesoId={busyAsignacionProcesoId}
              loading={boardLoading}
              onCompleteAsignacion={handleCompleteAsignacion}
              onOpenPendienteActions={(hold) => setSheet({ kind: 'unit_hold', hold })}
              onAssignHoldToBox={(hold) =>
                setSheet({
                  kind: 'assign_box',
                  presetHold: hold,
                  presetEstado: 'adentro',
                })
              }
              onGoToScanner={() => {
                resetScannerFlow();
                setActiveTab('scanner');
              }}
            />
          )}
        </div>
      )}

      {/* TAB 3: BOXES */}
      {activeTab === 'boxes' && (
        <div className="space-y-3">
          {boardError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 px-3.5 py-2.5 text-xs text-red-900 dark:text-red-100"
            >
              {boardError}
            </div>
          )}
          {boardLoading && boxes.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-600 dark:text-slate-300">
              <Loader2 className="w-6 h-6 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
              <span className="text-sm">Cargando boxes...</span>
            </div>
          ) : (
            <QrBoxesTab
              boxes={boxes}
              currentUserId={sessionUser.id}
              focusProcesoId={focusHoldId}
              busyAsignacionProcesoId={busyAsignacionProcesoId}
              loading={boardLoading}
              onCompleteAsignacion={handleCompleteAsignacion}
              onSelectOccupiedUnit={(card, _box, estado) =>
                setSheet({ kind: 'unit_card', card, estadoActual: estado })
              }
              onSelectBoxToAssignUnit={(box) =>
                setSheet({
                  kind: 'assign_box',
                  presetBoxId: box.box_id,
                  presetEstado: 'adentro',
                })
              }
            />
          )}
        </div>
      )}

      {/* TAB 4: TERMINADOS */}
      {activeTab === 'terminados' && (
        <div className="space-y-3">
          {boardError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 px-3.5 py-2.5 text-xs text-red-900 dark:text-red-100"
            >
              {boardError}
            </div>
          )}
          {boardLoading && terminados.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-600 dark:text-slate-300">
              <Loader2 className="w-6 h-6 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
              <span className="text-sm">Cargando terminados...</span>
            </div>
          ) : (
            <QrTerminadosTab
              terminados={terminados}
              currentUserId={sessionUser.id}
              currentZoneId={sessionUser.zone_id}
              focusProcesoId={focusHoldId}
              busyAsignacionProcesoId={busyAsignacionProcesoId}
              loading={boardLoading}
              onCompleteAsignacion={handleCompleteAsignacion}
              onSelectTerminado={(card) => setSheet({ kind: 'unit_terminado', card })}
            />
          )}
        </div>
      )}

      {/* Bottom Sheet unificado de acciones, swipe a terminados, asignación y Notas C2 */}
      <QrActionBottomSheet
        sheet={sheet}
        user={sessionUser}
        boxes={boxes}
        reservados={reservados}
        pendientes={pendientes}
        zonasDestino={zonasDestino}
        estacionamientos={estacionamientos}
        onClose={() => setSheet(null)}
        onMutationSuccess={async () => {
          await refreshBoard(true);
        }}
        onGoToScanner={() => {
          resetScannerFlow();
          setActiveTab('scanner');
        }}
      />
    </QrMobileShell>
  );
};

export default QrIngresoPage;
