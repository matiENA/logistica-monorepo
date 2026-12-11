import { supabase } from './supabaseClient';
import {
  getCurrentMesTab,
  parseMesTab,
  buildUpdatedTira,
  buildDiasMapFromArray,
  calcularContabilizador,
} from '@/utils/diagramaUtils';
import { getArgentinaTodayIso } from '@/utils/dateCycleUtils';

const IS_RENDER_HOST =
  typeof window !== 'undefined' &&
  window.location &&
  window.location.hostname.endsWith('.onrender.com');

function resolveApiUrl(url) {
  if (url && typeof url === 'string') {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean && !clean.includes('sheet-render') && !clean.includes('srv-dbdork') && !clean.includes('dash-backend')) {
      return clean;
    }
  }
  return IS_RENDER_HOST ? 'https://diaria-operativas.onrender.com' : '';
}

export const BASE_API_URL = resolveApiUrl(import.meta.env.VITE_API_URL);

/**
 * Cliente de transporte HTTP unificado.
 * Prioriza los endpoints optimizados de Node.js (/api/views/* y /api/movimientos/*)
 * con compresión Gzip nativa y Connection Pooling a PostgreSQL directo.
 * Si Supabase está excedido de cuota (HTTP 402), los fallbacks degradan limpiamente sin crashear la UI.
 */
class ApiClient {
  constructor() {
    this.backendWarm = false;
  }

  _handleSupabaseError(err, context, defaultValue, { rethrowNonQuota = false } = {}) {
    const msg = err?.message || String(err || '');
    const isQuotaError = msg.includes('quota') || msg.includes('restricted') || err?.status === 402;
    if (isQuotaError) {
      console.warn(`⚠️ [ApiClient] Supabase no disponible para ${context} (cuota excedida 402). Usando valor seguro.`);
      return defaultValue;
    }
    console.error(`❌ [ApiClient] Falla en fallback Supabase para ${context}:`, msg);
    if (rethrowNonQuota) {
      throw new Error(`No se pudieron cargar datos de ${context}: ${msg}`);
    }
    return defaultValue;
  }

  _getAuthHeader() {
    try {
      if (typeof localStorage === 'undefined') return {};
      const token = localStorage.getItem('eor_session_token');
      if (token && token.includes('.')) {
        return { Authorization: `Bearer ${token}` };
      }
    } catch (_) {}
    return {};
  }

  async fetchJson(endpoint, options = {}) {
    const url = `${BASE_API_URL}${endpoint}`;
    const {
      headers: customHeaders,
      timeoutMs: customTimeoutMs,
      signal: customSignal,
      cache: customCache,
      ...restOptions
    } = options;

    // Poka-Yoke Cold Start en Render (45s en primer arranque frío, 10s en caliente)
    const defaultTimeout = this.backendWarm ? 10000 : (IS_RENDER_HOST ? 45000 : 10000);
    const timeoutMs = customTimeoutMs || defaultTimeout;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const hasBody = restOptions.body !== undefined && restOptions.body !== null;
    const mergedHeaders = {
      Accept: 'application/json',
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...this._getAuthHeader(),
      ...customHeaders,
    };

    try {
      const res = await fetch(url, {
        ...restOptions,
        cache: customCache || 'no-cache',
        headers: mergedHeaders,
        signal: customSignal || controller.signal,
      });

      clearTimeout(timeoutId);

      if (res.status === 401 && !endpoint.startsWith('/api/auth/')) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('eor:unauthorized'));
        }
        throw new Error('HTTP error 401: Sesión requerida o expirada');
      }

      if (!res.ok) {
        throw new Error(`HTTP error ${res.status}: ${res.statusText}`);
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error(`Unexpected content-type: ${contentType || 'none'}`);
      }

      const json = await res.json();
      this.backendWarm = true;
      return json;
    } catch (err) {
      clearTimeout(timeoutId);
      throw err;
    }
  }

  // 1. Vista Diaria Operativa (con paginación y filtros)
  async getDiaria({ limit = 16, offset = 0, servicio, alerta, search } = {}) {
    try {
      const params = new URLSearchParams();
      params.set('limit', String(limit));
      params.set('offset', String(offset));
      if (servicio && servicio !== 'TODOS') params.set('servicio', servicio);
      if (alerta && alerta !== 'TODAS') params.set('alerta', alerta);
      if (search && search.trim()) params.set('search', search.trim());

      const res = await this.fetchJson(`/api/views/diaria?${params.toString()}`);
      if (res && res.success) {
        return {
          drivers: res.datos || [],
          totalCount: res.paginacion?.total || 0,
          hayMas: res.paginacion?.hay_mas ?? false,
        };
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para view_diaria_operativa:', err.message);
    }

    // Fallback Supabase protegido con Column Pruning estricto
    try {
      let query = supabase.from('view_diaria_operativa').select(
        'chofer_id, nombre, dni, telefono, telef_corp, servicio, estado_chofer, foto, unidad_id, n_ute, tractor, semi, vtv_tr, mas_tr, vtv_semi, mas_semi, venc_periodico, venc_licencia_nacional, venc_cargas_peligrosas, apto_medico_venc, apto_medico_estado, alerta_docs_chofer, alerta_docs_unidad, dia_codigo, dia_fecha, diagrama_tipo, actualizado_el',
        { count: 'exact' }
      );
      if (servicio && servicio !== 'TODOS') query = query.eq('servicio', servicio);
      if (alerta === 'DOCS_VENCIDOS') query = query.eq('alerta_docs_chofer', 'VENCIDO');
      else if (alerta === 'DOCS_POR_VENCER') query = query.eq('alerta_docs_chofer', 'POR_VENCER');
      else if (alerta === 'UNIDAD_VENCIDA') query = query.eq('alerta_docs_unidad', 'VENCIDO');
      else if (alerta === 'UNIDAD_POR_VENCER') query = query.eq('alerta_docs_unidad', 'POR_VENCER');
      else if (alerta === 'CUALQUIER_ALERTA') {
        query = query.or('alerta_docs_chofer.eq.VENCIDO,alerta_docs_unidad.eq.VENCIDO,alerta_docs_chofer.eq.POR_VENCER,alerta_docs_unidad.eq.POR_VENCER');
      }
      if (search && search.trim()) {
        const t = search.trim();
        query = query.or(`nombre.ilike.%${t}%,dni.ilike.%${t}%,tractor.ilike.%${t}%,semi.ilike.%${t}%,n_ute.ilike.%${t}%`);
      }

      const from = offset;
      const to = offset + limit - 1;
      const { data, count, error } = await query.order('nombre', { ascending: true }).range(from, to);
      if (error) throw error;

      return {
        drivers: data || [],
        totalCount: count || 0,
        hayMas: (data && data.length === limit),
      };
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'view_diaria_operativa', { drivers: [], totalCount: 0, hayMas: false });
    }
  }

  // 1.5. Kilómetros diarios para Vista Diaria (TZ Argentina UTC-3)
  async getDiariaKm(fecha) {
    const fIso = (fecha || getArgentinaTodayIso()).split('T')[0];
    try {
      const res = await this.fetchJson(`/api/views/diaria-km?fecha=${encodeURIComponent(fIso)}`);
      if (res && res.success && Array.isArray(res.data)) {
        return res.data;
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a RPC fn_km_por_fecha en Supabase:', err.message);
    }

    try {
      const { data, error } = await supabase.rpc('fn_km_por_fecha', { p_fecha: fIso });
      if (error) throw error;
      return data || [];
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'fn_km_por_fecha', []);
    }
  }

  // 2. Personal que Retorna (solo a partir del día actual: desdeHoy=1)
  async getPersonalRetorno(fechaTarget) {
    const isFromTodayOnwards = (r) => {
      if (!r) return false;
      const cuando = String(r.retorna_cuando || '').trim().toUpperCase();
      if (cuando === 'AYER') return false;
      if (r.dias_para_retorno !== undefined && r.dias_para_retorno !== null && Number(r.dias_para_retorno) < 0) {
        return false;
      }
      if (fechaTarget && r.fecha_retorno && String(r.fecha_retorno).substring(0, 10) < fechaTarget) {
        return false;
      }
      return true;
    };

    try {
      const res = await this.fetchJson(`/api/views/retorno?fecha=${encodeURIComponent(fechaTarget)}&desdeHoy=1`);
      if (res && res.success) {
        return (res.datos || []).filter(isFromTodayOnwards);
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a RPC Supabase para fn_personal_retorno:', err.message);
    }

    try {
      const { data, error } = await supabase.rpc('fn_personal_retorno', { p_fecha: fechaTarget });
      if (error) throw error;
      return (data || []).filter(isFromTodayOnwards);
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'fn_personal_retorno', []);
    }
  }

  // 3. Catálogo de Flota Operativa y Vencimientos
  async getFlota(search = '') {
    try {
      const param = search ? `?search=${encodeURIComponent(search.trim())}` : '';
      const res = await this.fetchJson(`/api/views/flota${param}`);
      if (res && res.success) {
        return res.datos || [];
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para view_flota_operativa:', err.message);
    }

    try {
      let query = supabase.from('view_flota_operativa').select(
        'unidad_id, n_ute, tractor, semi, chofer_id, chofer_nombre, dia_diagrama, vtv_tr, mas_tr, vtv_semi, mas_semi, servicio, tractor_id, marca_tr, modelo_tr, semi_id, marca_semi, cisternado, esp_es, vi, ve, estado_unidad, ot_activa, estado_chofer, foto'
      );
      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'view_flota_operativa', []);
    }
  }

  // 4. Catálogo Ligero de Choferes (para selector lateral)
  async getCatalogoChoferesLite() {
    try {
      const res = await this.fetchJson('/api/views/catalogo-choferes');
      if (res && res.success) {
        return res.datos || [];
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para catalogo-choferes:', err.message);
    }

    try {
      const { data, error } = await supabase
        .from('view_individual_chofer')
        .select('chofer_id, nombre, dni, servicio, foto, telefono, telef_corp, estado_chofer')
        .order('nombre');

      if (error) throw error;
      return (data || []).map((c) => ({
        ...c,
        id: c.chofer_id,
        c_servicio: c.servicio,
        estado: c.estado_chofer,
      }));
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'catalogo-choferes', []);
    }
  }

  // 5. Ficha Individual de Chofer (unificada con Unidad + Vencimientos + Avalados)
  async getIndividualChofer(choferId) {
    if (!choferId) return null;
    try {
      const res = await this.fetchJson(`/api/views/individual/${encodeURIComponent(choferId)}`);
      if (res && res.success && res.dato) {
        return res.dato;
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para view_individual_chofer:', err.message);
    }

    try {
      const { data, error } = await supabase
        .from('view_individual_chofer')
        .select(
          'chofer_id, nombre, legajo, dni, cuil, telefono, telef_corp, email, domicilio, localidad, telefono_emergencia, empresa, foto, servicio, estado_chofer, doc_id, venc_licencia_nacional, venc_psicofisico, venc_cargas_peligrosas, venc_periodico, venc_curso_shell, venc_manejo_def, apto_medico_venc, apto_medico_estado, avalado_contratos, obs_documentacion, unidad_id, n_ute, estado_unidad, tractor, marca_tr, modelo_tr, vtv_tr, mas_tr, semi, marca_semi, cisternado, esp_es, vi, ve, vtv_semi, mas_semi, actualizado_el'
        )
        .eq('chofer_id', choferId)
        .maybeSingle();

      if (error) throw error;
      return data;
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'view_individual_chofer', null);
    }
  }

  // 6. Calendario Diagrama + KMs
  async getCalendarioDiagramaKm(choferId, zoom = 3, targetTabs = [], anio = null, fresh = false) {
    if (!choferId) return [];
    try {
      const tabsParam = targetTabs.length ? `&tabs=${encodeURIComponent(targetTabs.join(','))}` : '';
      const anioParam = anio ? `&anio=${encodeURIComponent(anio)}` : '';
      const freshParam = fresh ? '&fresh=1' : '';
      const res = await this.fetchJson(`/api/views/calendario/${encodeURIComponent(choferId)}?zoom=${zoom}${tabsParam}${anioParam}${freshParam}`);
      if (res && res.success) {
        return res.datos || [];
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para view_calendario_diagrama_km:', err.message);
    }

    try {
      let query = supabase
        .from('view_calendario_diagrama_km')
        .select('diagrama_id, chofer_id, mes_tab, anio, mes_numero, tira_dias, contabilizador, km_mes_total, cant_viajes_mes, dias_km, icm, isp, cant_infracciones, tiempo_conduccion_horas')
        .eq('chofer_id', choferId);

      if (targetTabs.length > 0) {
        query = query.in('mes_tab', targetTabs);
      } else if (anio) {
        query = query.eq('anio', parseInt(anio, 10));
      }

      const { data, error } = await query.order('anio', { ascending: true }).order('mes_numero', { ascending: true });
      if (error) throw error;
      return (data || []).map(r => ({
        ...r,
        icm: r.icm !== null && r.icm !== undefined ? Number(r.icm) : null,
        isp: r.isp !== null && r.isp !== undefined ? Number(r.isp) : null,
        cant_infracciones: r.cant_infracciones ? Number(r.cant_infracciones) : 0,
        tiempo_conduccion_horas: r.tiempo_conduccion_horas ? Number(r.tiempo_conduccion_horas) : 0
      }));
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'view_calendario_diagrama_km', [], { rethrowNonQuota: true });
    }
  }

  // 6.5 Upsert Atómico de Diagramas (BFF Node.js -> PostgreSQL ON CONFLICT -> eor_sync_queue)
  async upsertDiagramaRange({ choferId, updatesPorMes, monthsMap = {}, usuario = 'OPERADOR' }) {
    if (!choferId) throw new Error('choferId requerido para upsert de diagrama');
    try {
      const res = await this.fetchJson('/api/diagramas/upsert', {
        method: 'POST',
        body: JSON.stringify({ choferId, updatesPorMes, usuario }),
      });
      if (res && res.success) {
        return res;
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase upsert para diagramas:', err.message);
    }

    // Fallback directo a Supabase con UPSERT real: consulta primero tira_dias existente en BD
    // si monthsMap aún no estaba hidratado en memoria para jamás pisar días previos con '-'.
    const dbTiraByTab = {};
    const requestedTabs = Object.keys(updatesPorMes || {});
    const needsDbHydration = requestedTabs.some((t) => !monthsMap[t]?.tira_dias);
    if (needsDbHydration && requestedTabs.length > 0) {
      const { data: existingRows, error: readErr } = await supabase
        .from('diagramas')
        .select('mes_tab, tira_dias')
        .eq('chofer_id', choferId)
        .in('mes_tab', requestedTabs);
      if (readErr) throw readErr;
      (existingRows || []).forEach((r) => {
        if (r.mes_tab && r.tira_dias) dbTiraByTab[r.mes_tab] = r.tira_dias;
      });
    }

    const rowsToUpsert = [];
    for (const [tabKey, dayUpdates] of Object.entries(updatesPorMes || {})) {
      const parsed = parseMesTab(tabKey);
      if (!parsed || !Array.isArray(dayUpdates) || dayUpdates.length === 0) continue;

      const baseTira = dbTiraByTab[tabKey] || monthsMap[tabKey]?.tira_dias || '';
      const arr = buildUpdatedTira(baseTira, dayUpdates, parsed.daysInMonth);
      rowsToUpsert.push({
        chofer_id: choferId,
        mes_tab: parsed.mesTab,
        anio: parsed.anio,
        mes_numero: parsed.mesNumero,
        dias: buildDiasMapFromArray(arr, parsed.anio, parsed.mesNumero),
        tira_dias: arr.join(','),
        contabilizador: calcularContabilizador(arr),
        actualizado_el: new Date().toISOString(),
        actualizado_por: usuario,
      });
    }

    if (rowsToUpsert.length > 0) {
      const { error } = await supabase
        .from('diagramas')
        .upsert(rowsToUpsert, { onConflict: 'chofer_id,anio,mes_numero' });
      if (error) throw error;
    }

    return { success: true, fuente: 'SUPABASE_UPSERT_FALLBACK' };
  }

  async notifyPhotoUpdated({ dni, chofer_id, fotoUrl }) {
    try {
      return await this.fetchJson('/api/subir-foto', {
        method: 'POST',
        body: JSON.stringify({ dni, chofer_id, fotoUrl }),
      });
    } catch (err) {
      console.warn('⚠️ [ApiClient] No se pudo notificar actualización de foto al backend:', err.message);
      return null;
    }
  }

  // 7. Cards Diarias / Novedades
  async getCards({ limit = 12, offset = 0, estado, servicio, tipo, search } = {}) {
    try {
      const params = new URLSearchParams();
      params.set('limit', String(limit));
      params.set('offset', String(offset));
      if (estado) params.set('estado', estado);
      if (servicio && servicio !== 'TODOS') params.set('servicio', servicio);
      if (tipo && tipo !== 'TODOS') params.set('tipo', tipo);
      if (search && search.trim()) params.set('search', search.trim());

      const res = await this.fetchJson(`/api/views/cards?${params.toString()}`);
      if (res && res.success) {
        return {
          cards: res.datos || [],
          totalCount: res.paginacion?.total || 0,
          hayMas: res.paginacion?.hay_mas ?? false,
        };
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para view_cards_diarias:', err.message);
    }

    try {
      let query = supabase.from('view_cards_diarias').select(
        'id, card_id, tipo_novedad, tipo, tipo_novedad_id, tipo_novedad_titulo, tipo_bg_color, tipo_text_color, requiere_fecha_objetivo, imprime_nota_movimientos, fecha_objetivo, fecha, fecha_resolucion, detalle, resuelto, prioridad, creado_el, timestamp, creado_por_id, creador, usuario, chofer_id, nom, chofer_nombre, chofer_estado, chofer_telefono, foto, unidad_id, tractor, semi, cisternado, n_ute, srv, servicio, servicio_chofer_id, vtv_tr, mas_tr, vtv_semi, mas_semi, esp_es, vi, ve, terminal, terminal_id, terminal_nombre, menciones',
        { count: 'exact' }
      );
      if (estado === 'pendientes') query = query.eq('resuelto', false);
      else if (estado === 'resueltas') query = query.eq('resuelto', true);
      if (servicio && servicio !== 'TODOS') query = query.eq('servicio', servicio);
      if (tipo && tipo !== 'TODOS') query = query.eq('tipo', tipo);
      if (search && search.trim()) {
        const term = search.trim();
        query = query.or(`chofer_nombre.ilike.%${term}%,tractor.ilike.%${term}%,n_ute.ilike.%${term}%`);
      }

      const from = offset;
      const to = offset + limit - 1;
      const { data, error, count } = await query
        .order('fecha', { ascending: false, nullsFirst: false })
        .order('creado_el', { ascending: false })
        .range(from, to);

      if (error) throw error;
      return {
        cards: data || [],
        totalCount: count || 0,
        hayMas: (data && data.length === limit),
      };
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'view_cards_diarias', { cards: [], totalCount: 0, hayMas: false });
    }
  }

  // 8. Grilla Operativa Mensual de Diagrama
  async getDiagramaMensual(mesTab = getCurrentMesTab(), servicio = 'TODOS', search = '') {
    try {
      const params = new URLSearchParams();
      params.set('mesTab', mesTab);
      if (servicio && servicio !== 'TODOS') params.set('servicio', servicio);
      if (search && search.trim()) params.set('search', search.trim());

      const res = await this.fetchJson(`/api/views/diagrama?${params.toString()}`);
      if (res && res.success) {
        return res.datos || [];
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para view_diagrama_mensual:', err.message);
    }

    try {
      let query = supabase.from('view_diagrama_mensual').select(
        'diagrama_id, chofer_id, chofer_nombre, legajo, mes_tab, anio, mes_numero, servicio, tira_dias, dias, contabilizador, km_mes_total, cant_viajes_mes, actualizado_el'
      ).eq('mes_tab', mesTab);
      if (servicio && servicio !== 'TODOS') query = query.eq('servicio', servicio);
      const { data, error } = await query.order('chofer_nombre');
      if (error) throw error;
      return data || [];
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'view_diagrama_mensual', []);
    }
  }

  // 9. Movimientos Activos (Unidad + Chofer Actual)
  async getMovimientos({ limit = 100, offset = 0, servicio = 'TODOS', estado = 'TODOS', search = '' } = {}) {
    try {
      const params = new URLSearchParams();
      params.set('limit', String(limit));
      params.set('offset', String(offset));
      if (servicio && servicio !== 'TODOS') params.set('servicio', servicio);
      if (estado && estado !== 'TODOS') params.set('estado', estado);
      if (search && search.trim()) params.set('search', search.trim());

      const res = await this.fetchJson(`/api/views/movimientos?${params.toString()}`);
      if (res && res.success) {
        return {
          datos: res.datos || [],
          total: res.paginacion?.total || 0,
          hayMas: res.paginacion?.hay_mas ?? false,
        };
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para view_movimientos:', err.message);
    }

    try {
      let query = supabase.from('view_movimientos').select(
        'movimiento_id, unidad_id, n_ute, unidad_estado, fecha_acople, servicio_unidad, tractor_id, tractor, marca_tr, modelo_tr, vtv_tr, mas_tr, semi_id, semi, marca_semi, cisternado, esp_es, vi, ve, vtv_semi, mas_semi, chofer_id, chofer_nombre, chofer_dni, chofer_cuil, chofer_telefono, chofer_foto, chofer_estado, chofer_servicio, dia_diagrama, alerta_vencimientos_unidad, actualizado_el',
        { count: 'exact' }
      );
      if (servicio && servicio !== 'TODOS') {
        query = query.or(`servicio_unidad.eq.${servicio},chofer_servicio.eq.${servicio}`);
      }
      if (estado && estado !== 'TODOS') {
        query = query.or(`unidad_estado.eq.${estado},chofer_estado.eq.${estado}`);
      }
      if (search && search.trim()) {
        const t = search.trim();
        query = query.or(`chofer_nombre.ilike.%${t}%,chofer_dni.ilike.%${t}%,tractor.ilike.%${t}%,semi.ilike.%${t}%,n_ute.ilike.%${t}%`);
      }

      const from = offset;
      const to = offset + limit - 1;
      const { data, count, error } = await query
        .order('n_ute', { ascending: true, nullsFirst: false })
        .order('tractor', { ascending: true, nullsFirst: false })
        .range(from, to);

      if (error) throw error;
      return {
        datos: data || [],
        total: count || 0,
        hayMas: data && data.length === limit,
      };
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'view_movimientos', { datos: [], total: 0, hayMas: false });
    }
  }

  // 10. Badge de Novedades Pendientes
  async getBadgePendientes() {
    try {
      const res = await this.fetchJson('/api/views/badge');
      if (res && res.success) {
        return { novedades_pendientes: res.novedades_pendientes || 0 };
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para badge novedades:', err.message);
    }

    try {
      const { count, error } = await supabase
        .from('novedades')
        .select('id', { count: 'exact', head: true })
        .eq('resuelto', false);
      if (error) return { novedades_pendientes: 0 };
      return { novedades_pendientes: count || 0 };
    } catch (_) {
      return { novedades_pendientes: 0 };
    }
  }

  // 11. Documentación de Chofer
  async getChoferDocs(choferId, fresh = false) {
    if (!choferId) return null;
    try {
      const qs = fresh ? '?fresh=1' : '';
      const res = await this.fetchJson(`/api/views/chofer-docs/${encodeURIComponent(choferId)}${qs}`);
      if (res && res.success) {
        return res.dato || null;
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para chofer_documentacion:', err.message);
    }

    try {
      const { data, error } = await supabase
        .from('chofer_documentacion')
        .select('*')
        .eq('chofer_id', choferId)
        .maybeSingle();

      if (error) throw error;
      return data;
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'chofer_documentacion', null);
    }
  }

  // 11.5 Guardar Documentación de Chofer (vía backend PostgreSQL directo)
  async updateChoferDocs({ choferId, docId, fields, usuario }) {
    const usuarioActivo = usuario || (typeof localStorage !== 'undefined' ? localStorage.getItem('usuarioActivo') : null) || 'OPERADOR';
    return await this.fetchJson('/api/views/chofer-docs', {
      method: 'POST',
      body: JSON.stringify({ choferId, docId, fields, usuario: usuarioActivo }),
    });
  }

  // 12. Observaciones de Chofer
  async getChoferObservaciones(choferId, fresh = false) {
    if (!choferId) return [];
    try {
      const qs = fresh ? '?fresh=1' : '';
      const res = await this.fetchJson(`/api/views/chofer-observaciones/${encodeURIComponent(choferId)}${qs}`);
      if (res && res.success) {
        return res.datos || [];
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a Supabase para chofer_observaciones:', err.message);
    }

    try {
      const { data, error } = await supabase
        .from('chofer_observaciones')
        .select('*')
        .eq('chofer_id', choferId)
        .order('fecha', { ascending: false });

      if (error) throw error;
      return data || [];
    } catch (sbErr) {
      return this._handleSupabaseError(sbErr, 'chofer_observaciones', []);
    }
  }

  // 12.5 Agregar Observación de Chofer (vía backend PostgreSQL directo)
  async addChoferObservacion(payload) {
    return await this.fetchJson('/api/views/chofer-observaciones', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  // 13. Asignación Atómica de Unidad (Node Backend Hot RAM + ACID Supabase RPC fallback)
  async asignarUnidad({ choferId, unidadId, usuario = 'OPERADOR', tractor = null, semi = null, n_ute = null, choferNombre = null }) {
    try {
      const res = await this.fetchJson('/api/movimientos/asignar', {
        method: 'POST',
        body: JSON.stringify({
          choferId,
          unidadId,
          usuario,
          tractor,
          semi,
          n_ute,
          choferNombre
        })
      });
      if (res && res.success) {
        return res;
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a RPC fn_asignar_unidad_chofer en Supabase:', err.message);
    }

    // Fallback RPC directo a Supabase
    try {
      const { data, error } = await supabase.rpc('fn_asignar_unidad_chofer', {
        p_chofer_id: choferId,
        p_unidad_id: unidadId,
        p_usuario: usuario,
      });
      if (error) throw error;
      return { success: true, message: 'Unidad asignada exitosamente', data };
    } catch (sbErr) {
      throw new Error(this._handleSupabaseError(sbErr, 'fn_asignar_unidad_chofer', 'Error al asignar unidad'));
    }
  }

  // 14. Desunión Atómica de Unidad (Node Backend Hot RAM + ACID Supabase RPC fallback)
  async desunirUnidad({ choferId, usuario = 'OPERADOR' }) {
    try {
      const res = await this.fetchJson('/api/movimientos/desunir', {
        method: 'POST',
        body: JSON.stringify({
          choferId,
          usuario
        })
      });
      if (res && res.success) {
        return res;
      }
    } catch (err) {
      console.warn('⚠️ [ApiClient] Fallback a RPC fn_desunir_unidad_chofer en Supabase:', err.message);
    }

    // Fallback RPC directo a Supabase
    try {
      const { data, error } = await supabase.rpc('fn_desunir_unidad_chofer', {
        p_chofer_id: choferId,
        p_usuario: usuario,
      });
      if (error) throw error;
      return { success: true, message: 'Unidad desasignada exitosamente', data };
    } catch (sbErr) {
      throw new Error(this._handleSupabaseError(sbErr, 'fn_desunir_unidad_chofer', 'Error al desunir unidad'));
    }
  }
}

export const apiClient = new ApiClient();
