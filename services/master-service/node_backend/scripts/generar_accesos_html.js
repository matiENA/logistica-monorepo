#!/usr/bin/env node
/**
 * scripts/generar_accesos_html.js
 *
 * Consulta en vivo la vista `base.v_accesos_3_links` y la cobertura de encargados
 * por zona (`base.zones` + `base.usuarios_taller`), generando un HTML local
 * (`accesos_3_links.local.html`, excluido de Git) para realizar logins rápidos
 * en Coordinación, Taller y QR (tanto en Localhost como en Render).
 *
 * Uso:
 *   node scripts/generar_accesos_html.js [--out=ruta/archivo.html] [--only-test]
 */

const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const { pool } = require('../utils/db');

const args = process.argv.slice(2);
const onlyTestDefault = args.includes('--only-test');
const outArg = args.find((a) => a.startsWith('--out='));
const repoRoot = path.resolve(__dirname, '../../../..');
const defaultOutPath = path.join(repoRoot, 'accesos_3_links.local.html');
const outputPath = outArg ? path.resolve(process.cwd(), outArg.replace('--out=', '').trim()) : defaultOutPath;

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeJsonForScript(data) {
    return JSON.stringify(data)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026');
}

function buildHtml({ rows, zoneCoverage, generatedAtIso, onlyTestDefault: defaultTestOnly }) {
    const payloadJson = safeJsonForScript({
        rows,
        zoneCoverage,
        generatedAtIso,
        defaultTestOnly,
    });

    return `<!doctype html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Accesos Rápidos · base.v_accesos_3_links</title>
  <style>
    :root {
      --bg: #f1f5f9;
      --surface: #ffffff;
      --surface-alt: #f8fafc;
      --border: #cbd5e1;
      --text: #0f172a;
      --muted: #475569;
      --primary: #047857;
      --primary-hover: #065f46;
      --coord: #1d4ed8;
      --taller: #0f766e;
      --qr: #047857;
      --amber-bg: #fef3c7;
      --amber-text: #78350f;
      --amber-border: #d97706;
      --green-bg: #dcfce7;
      --green-text: #166534;
      --green-border: #15803d;
      --sky-bg: #e0f2fe;
      --sky-text: #075985;
      --sky-border: #0369a1;
      --danger-bg: #fee2e2;
      --danger-text: #991b1b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.4;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
    .container {
      max-width: 1360px;
      margin: 0 auto;
      padding: 20px 16px 88px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 16px;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
    }
    .header-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    h1 {
      margin: 0;
      font-size: 1.15rem;
      font-weight: 800;
      letter-spacing: -0.01em;
    }
    .subtitle {
      margin: 4px 0 0;
      font-size: 0.82rem;
      color: var(--muted);
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    .seg-group {
      display: inline-flex;
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      background: var(--surface-alt);
    }
    .seg-btn {
      border: 0;
      background: transparent;
      color: var(--muted);
      padding: 8px 12px;
      font-size: 0.82rem;
      font-weight: 700;
      cursor: pointer;
    }
    .seg-btn.active {
      background: var(--text);
      color: #ffffff;
    }
    .btn {
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      border-radius: 9px;
      padding: 7px 11px;
      font-size: 0.8rem;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      text-decoration: none;
      transition: transform 0.08s ease, background-color 0.12s ease;
    }
    .btn:hover { background: var(--surface-alt); }
    .btn:active { transform: scale(0.98); }
    .btn-primary {
      background: var(--primary);
      border-color: var(--primary);
      color: #ffffff;
    }
    .btn-primary:hover { background: var(--primary-hover); }
    .btn-coord { background: #eff6ff; border-color: #93c5fd; color: #1e40af; }
    .btn-coord:hover { background: #dbeafe; }
    .btn-taller { background: #f0fdfa; border-color: #5eead4; color: #115e59; }
    .btn-taller:hover { background: #ccfbf1; }
    .btn-qr { background: #ecfdf5; border-color: #6ee7b7; color: #065f46; }
    .btn-qr:hover { background: #d1fae5; }
    .btn-ghost { background: var(--surface-alt); border-color: var(--border); color: var(--muted); }
    .input {
      height: 38px;
      padding: 0 12px;
      border-radius: 9px;
      border: 1px solid #94a3b8;
      background: var(--surface);
      color: var(--text);
      font-size: 0.86rem;
    }
    .input:focus {
      outline: 2px solid #2563eb;
      outline-offset: 1px;
    }
    .filter-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .pill {
      border: 1px solid var(--border);
      background: var(--surface-alt);
      color: var(--text);
      border-radius: 999px;
      padding: 6px 12px;
      font-size: 0.78rem;
      font-weight: 700;
      cursor: pointer;
    }
    .pill.active {
      background: var(--primary);
      border-color: var(--primary);
      color: #ffffff;
    }
    .zone-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 10px;
    }
    .zone-chip {
      border-radius: 8px;
      padding: 5px 9px;
      font-size: 0.76rem;
      font-weight: 700;
      border: 1px solid var(--green-border);
      background: var(--green-bg);
      color: var(--green-text);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .zone-chip.missing {
      border-color: var(--amber-border);
      background: var(--amber-bg);
      color: var(--amber-text);
    }
    .zone-chip.selected {
      outline: 2px solid #2563eb;
      outline-offset: 1px;
    }
    .table-wrap {
      overflow-x: auto;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.84rem;
    }
    th {
      text-align: left;
      padding: 10px 12px;
      background: var(--surface-alt);
      border-bottom: 1px solid var(--border);
      font-size: 0.73rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
      white-space: nowrap;
    }
    td {
      padding: 10px 12px;
      border-bottom: 1px solid #e2e8f0;
      vertical-align: middle;
    }
    tr:last-child td { border-bottom: 0; }
    tr.row-test { background: #f0fdf4; }
    tr:hover td { background: #f8fafc; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.72rem;
      font-weight: 800;
      border: 1px solid transparent;
      white-space: nowrap;
    }
    .badge-coord { background: #dbeafe; color: #1e40af; border-color: #93c5fd; }
    .badge-j2 { background: #dcfce7; color: #166534; border-color: #86efac; }
    .badge-j3 { background: #f1f5f9; color: #334155; border-color: #cbd5e1; }
    .badge-test { background: var(--sky-bg); color: var(--sky-text); border-color: var(--sky-border); }
    .copy-chip {
      border: 1px dashed #94a3b8;
      background: var(--surface);
      color: var(--text);
      border-radius: 7px;
      padding: 4px 8px;
      font-size: 0.8rem;
      font-weight: 700;
      cursor: pointer;
    }
    .copy-chip:hover { border-style: solid; border-color: #2563eb; background: #eff6ff; }
    .actions-cell {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .toast {
      position: fixed;
      bottom: 18px;
      right: 18px;
      z-index: 50;
      max-width: 440px;
      background: #0f172a;
      color: #f8fafc;
      border: 1px solid #334155;
      border-radius: 12px;
      padding: 12px 14px;
      box-shadow: 0 10px 25px rgba(15, 23, 42, 0.25);
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-size: 0.82rem;
    }
    .toast.visible { display: flex; }
  </style>
</head>
<body>
  <div class="container">
    <header class="card">
      <div class="header-row">
        <div>
          <h1>Accesos Rápidos · <span class="mono">base.v_accesos_3_links</span></h1>
          <p class="subtitle">
            Generado: <span class="mono">${escapeHtml(generatedAtIso)}</span> ·
            Al pulsar <strong>Coord / Taller / QR</strong> se copia el <strong>usuario</strong> automáticamente y se abre la vista elegida.
          </p>
        </div>
        <div class="controls">
          <div class="seg-group" role="group" aria-label="Entorno destino">
            <button type="button" class="seg-btn active" id="env-local-btn">Local (:5173)</button>
            <button type="button" class="seg-btn" id="env-prod-btn">Producción (Render)</button>
          </div>
          <input
            type="text"
            id="local-origin-input"
            class="input mono"
            style="width: 190px;"
            value="http://localhost:5173"
            aria-label="URL base local"
            title="URL base local de apps/base-frontend"
          />
          <button type="button" class="btn" id="toggle-secrets-btn">Mostrar claves</button>
        </div>
      </div>

      <div class="zone-strip" id="zone-strip"></div>
    </header>

    <section class="card">
      <div class="filter-bar">
        <div class="pills" id="profile-pills">
          <button type="button" class="pill" data-filter="ALL">Todos</button>
          <button type="button" class="pill" data-filter="TEST">Solo prueba</button>
          <button type="button" class="pill" data-filter="encargado_zona">Encargados J2 (Taller + QR)</button>
          <button type="button" class="pill" data-filter="coordinacion">Coordinación J1</button>
          <button type="button" class="pill" data-filter="operario">Operarios J3 (Taller)</button>
        </div>
        <div class="controls">
          <input
            type="search"
            id="search-input"
            class="input"
            style="width: 260px;"
            placeholder="Buscar zona, usuario o box..."
            aria-label="Buscar zona, usuario o box"
          />
          <span class="mono" id="count-label" style="font-size: 0.78rem; color: var(--muted);"></span>
        </div>
      </div>
    </section>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Perfil</th>
            <th>Zona</th>
            <th>Box</th>
            <th>Usuario (clic copia)</th>
            <th>Clave (clic copia)</th>
            <th>Login rápido</th>
          </tr>
        </thead>
        <tbody id="access-tbody"></tbody>
      </table>
    </div>
  </div>

  <div class="toast" id="toast" role="status" aria-live="polite">
    <span id="toast-text"></span>
    <button type="button" class="btn btn-primary" id="toast-copy-pass-btn" style="display: none;">Copiar clave</button>
  </div>

  <script>
    const DATA = ${payloadJson};
    const TEST_USER_RE = /(prueba|test)/i;

    const state = {
      env: 'local',
      localOrigin: 'http://localhost:5173',
      profileFilter: DATA.defaultTestOnly ? 'TEST' : 'ALL',
      zoneFilter: '',
      search: '',
      showSecrets: false,
    };

    const tbody = document.getElementById('access-tbody');
    const zoneStrip = document.getElementById('zone-strip');
    const countLabel = document.getElementById('count-label');
    const searchInput = document.getElementById('search-input');
    const localOriginInput = document.getElementById('local-origin-input');
    const toggleSecretsBtn = document.getElementById('toggle-secrets-btn');
    const envLocalBtn = document.getElementById('env-local-btn');
    const envProdBtn = document.getElementById('env-prod-btn');
    const toast = document.getElementById('toast');
    const toastText = document.getElementById('toast-text');
    const toastCopyPassBtn = document.getElementById('toast-copy-pass-btn');
    let toastTimer = null;
    let lastOpenedSecret = '';

    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch {}
        document.body.removeChild(ta);
        return ok;
      }
    }

    function showToast(message, secretToCopy) {
      toastText.textContent = message;
      if (secretToCopy) {
        lastOpenedSecret = secretToCopy;
        toastCopyPassBtn.style.display = 'inline-flex';
      } else {
        lastOpenedSecret = '';
        toastCopyPassBtn.style.display = 'none';
      }
      toast.classList.add('visible');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toast.classList.remove('visible');
      }, 6500);
    }

    toastCopyPassBtn.addEventListener('click', async () => {
      if (!lastOpenedSecret) return;
      await copyText(lastOpenedSecret);
      showToast('Clave copiada al portapapeles.');
    });

    function getTargetUrl(row, appType) {
      if (state.env === 'local') {
        const base = (state.localOrigin || 'http://localhost:5173').replace(/\\/+$/, '');
        if (appType === 'coordinacion') return base + '/coordinacion';
        if (appType === 'taller') return base + '/taller';
        return base + '/qr';
      }
      if (appType === 'coordinacion') return row.url_coordinacion || 'https://coordinacion-06ce.onrender.com/coordinacion';
      if (appType === 'taller') return row.url_taller || 'https://taller-jdzi.onrender.com/taller';
      return row.url_qr || 'https://ingreso-qr.onrender.com/';
    }

    function buildAutoFillScript(row, appType) {
      const ids =
        appType === 'coordinacion'
          ? ['coord-wall-username', 'coord-wall-password']
          : appType === 'taller'
          ? ['taller-username', 'taller-password']
          : ['qr-user', 'qr-pass'];
      const u = JSON.stringify(row.usuario);
      const p = JSON.stringify(row.clave);
      const uId = JSON.stringify(ids[0]);
      const pId = JSON.stringify(ids[1]);
      return (
        '(() => {' +
        'const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;' +
        'const u = document.getElementById(' + uId + ');' +
        'const p = document.getElementById(' + pId + ');' +
        'if (!u || !p) { alert("Abrí la pantalla de login primero"); return; }' +
        's.call(u, ' + u + '); u.dispatchEvent(new Event("input", { bubbles: true }));' +
        's.call(p, ' + p + '); p.dispatchEvent(new Event("input", { bubbles: true }));' +
        'setTimeout(() => u.form && u.form.requestSubmit(), 60);' +
        '})();'
      );
    }

    function renderZoneStrip() {
      zoneStrip.innerHTML = '';
      for (const z of DATA.zoneCoverage) {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isMissing = Number(z.j2_count || 0) === 0;
        const isSelected = state.zoneFilter === z.zone_name;
        btn.className = 'zone-chip' + (isMissing ? ' missing' : '') + (isSelected ? ' selected' : '');
        btn.textContent = z.zone_name + ' (' + z.j2_count + ' J2)';
        btn.title = isMissing ? 'Sin encargado J2' : 'Clic para filtrar por ' + z.zone_name;
        btn.addEventListener('click', () => {
          state.zoneFilter = state.zoneFilter === z.zone_name ? '' : z.zone_name;
          renderZoneStrip();
          renderRows();
        });
        zoneStrip.appendChild(btn);
      }
    }

    function isTestRow(row) {
      return TEST_USER_RE.test(row.usuario || '');
    }

    function renderRows() {
      const q = state.search.trim().toLowerCase();
      const filtered = DATA.rows.filter((row) => {
        if (state.profileFilter === 'TEST' && !isTestRow(row)) return false;
        if (
          state.profileFilter !== 'ALL' &&
          state.profileFilter !== 'TEST' &&
          row.perfil !== state.profileFilter
        ) {
          return false;
        }
        if (state.zoneFilter && row.zona !== state.zoneFilter) return false;
        if (q) {
          const hay = [row.usuario, row.zona, row.box, row.perfil, row.grupo_acceso]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      countLabel.textContent = filtered.length + ' de ' + DATA.rows.length + ' accesos';
      tbody.innerHTML = '';

      if (filtered.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 6;
        td.style.textAlign = 'center';
        td.style.padding = '28px';
        td.style.color = 'var(--muted)';
        td.textContent = 'Sin coincidencias para el filtro actual.';
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }

      for (const row of filtered) {
        const tr = document.createElement('tr');
        if (isTestRow(row)) tr.className = 'row-test';

        // 1. Perfil
        const tdPerfil = document.createElement('td');
        const badge = document.createElement('span');
        badge.className =
          'badge ' +
          (row.perfil === 'coordinacion'
            ? 'badge-coord'
            : row.perfil === 'encargado_zona'
            ? 'badge-j2'
            : 'badge-j3');
        badge.textContent =
          row.perfil === 'coordinacion'
            ? 'COORD (J1)'
            : row.perfil === 'encargado_zona'
            ? 'ENCARGADO (J2)'
            : 'OPERARIO (J3)';
        tdPerfil.appendChild(badge);
        if (isTestRow(row)) {
          const bTest = document.createElement('span');
          bTest.className = 'badge badge-test';
          bTest.style.marginLeft = '6px';
          bTest.textContent = 'PRUEBA';
          tdPerfil.appendChild(bTest);
        }
        tr.appendChild(tdPerfil);

        // 2. Zona
        const tdZona = document.createElement('td');
        tdZona.style.fontWeight = '700';
        tdZona.textContent = row.zona || '—';
        tr.appendChild(tdZona);

        // 3. Box
        const tdBox = document.createElement('td');
        tdBox.className = 'mono';
        tdBox.textContent = row.box || '—';
        tr.appendChild(tdBox);

        // 4. Usuario
        const tdUser = document.createElement('td');
        const btnUser = document.createElement('button');
        btnUser.type = 'button';
        btnUser.className = 'copy-chip mono';
        btnUser.textContent = row.usuario;
        btnUser.title = 'Copiar usuario';
        btnUser.addEventListener('click', async () => {
          await copyText(row.usuario);
          showToast('Usuario copiado: ' + row.usuario, row.clave);
        });
        tdUser.appendChild(btnUser);
        tr.appendChild(tdUser);

        // 5. Clave
        const tdPass = document.createElement('td');
        const btnPass = document.createElement('button');
        btnPass.type = 'button';
        btnPass.className = 'copy-chip mono';
        const isVaultActive = row.estado_clave === 'ACTIVA_VAULT';
        btnPass.textContent = state.showSecrets
          ? row.clave
          : isVaultActive
          ? '•••• (' + row.clave.length + ')'
          : row.clave;
        btnPass.title = 'Copiar contraseña';
        btnPass.addEventListener('click', async () => {
          await copyText(row.clave);
          showToast('Clave copiada para ' + row.usuario);
        });
        tdPass.appendChild(btnPass);
        tr.appendChild(tdPass);

        // 6. Acciones
        const tdAct = document.createElement('td');
        const wrap = document.createElement('div');
        wrap.className = 'actions-cell';

        const makeOpenBtn = (label, appType, cls) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn ' + cls;
          b.textContent = label;
          b.addEventListener('click', async () => {
            await copyText(row.usuario);
            const url = getTargetUrl(row, appType);
            window.open(url, '_blank', 'noopener');
            showToast(
              'Usuario "' + row.usuario + '" copiado · Abriendo ' + label + ' (clave: ' + (state.showSecrets ? row.clave : 'listo para copiar') + ')',
              row.clave
            );
          });
          return b;
        };

        if (row.acceso_coordinacion === 'SI') {
          wrap.appendChild(makeOpenBtn('Abrir Coord', 'coordinacion', 'btn-coord'));
        }
        if (row.acceso_taller === 'SI') {
          wrap.appendChild(makeOpenBtn('Abrir Taller', 'taller', 'btn-taller'));
        }
        if (row.acceso_qr === 'SI') {
          wrap.appendChild(makeOpenBtn('Abrir QR', 'qr', 'btn-qr'));
        }

        const defaultApp =
          row.acceso_qr === 'SI'
            ? 'qr'
            : row.acceso_taller === 'SI'
            ? 'taller'
            : 'coordinacion';
        const btnSnippet = document.createElement('button');
        btnSnippet.type = 'button';
        btnSnippet.className = 'btn btn-ghost';
        btnSnippet.textContent = 'Script auto-login';
        btnSnippet.title = 'Copia snippet JS para autocompletar y enviar en la consola del navegador';
        btnSnippet.addEventListener('click', async () => {
          await copyText(buildAutoFillScript(row, defaultApp));
          showToast('Snippet auto-login copiado para ' + row.usuario + ' (' + defaultApp.toUpperCase() + ').');
        });
        wrap.appendChild(btnSnippet);

        tdAct.appendChild(wrap);
        tr.appendChild(tdAct);
        tbody.appendChild(tr);
      }
    }

    document.querySelectorAll('#profile-pills .pill').forEach((pill) => {
      if (pill.dataset.filter === state.profileFilter) pill.classList.add('active');
      pill.addEventListener('click', () => {
        state.profileFilter = pill.dataset.filter || 'ALL';
        document.querySelectorAll('#profile-pills .pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        renderRows();
      });
    });

    searchInput.addEventListener('input', (e) => {
      state.search = e.target.value || '';
      renderRows();
    });

    localOriginInput.addEventListener('input', (e) => {
      state.localOrigin = (e.target.value || '').trim() || 'http://localhost:5173';
    });

    envLocalBtn.addEventListener('click', () => {
      state.env = 'local';
      envLocalBtn.classList.add('active');
      envProdBtn.classList.remove('active');
      localOriginInput.disabled = false;
    });

    envProdBtn.addEventListener('click', () => {
      state.env = 'prod';
      envProdBtn.classList.add('active');
      envLocalBtn.classList.remove('active');
      localOriginInput.disabled = true;
    });

    toggleSecretsBtn.addEventListener('click', () => {
      state.showSecrets = !state.showSecrets;
      toggleSecretsBtn.textContent = state.showSecrets ? 'Ocultar claves' : 'Mostrar claves';
      renderRows();
    });

    renderZoneStrip();
    renderRows();
  </script>
</body>
</html>
`;
}

async function main() {
    try {
        const [viewRes, covRes] = await Promise.all([
            pool.query(`
                SELECT
                  perfil,
                  grupo_acceso,
                  usuario,
                  clave,
                  estado_clave,
                  zona,
                  box,
                  links_habilitados,
                  acceso_coordinacion,
                  acceso_taller,
                  acceso_qr,
                  url_coordinacion,
                  url_taller,
                  url_qr,
                  auth_sincronizado
                FROM base.v_accesos_3_links
            `),
            pool.query(`
                SELECT
                  z.zone_name,
                  COUNT(u.id) FILTER (WHERE u.rol = 'encargado_zona')::int AS j2_count
                FROM base.zones z
                LEFT JOIN base.usuarios_taller u ON u.zone_id = z.id
                GROUP BY z.zone_name
                ORDER BY z.zone_name
            `),
        ]);

        const html = buildHtml({
            rows: viewRes.rows,
            zoneCoverage: covRes.rows,
            generatedAtIso: new Date().toISOString(),
            onlyTestDefault,
        });

        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, html, 'utf8');

        console.log(
            `HTML local generado en ${outputPath} (${viewRes.rows.length} accesos, ${covRes.rows.length} zonas).`
        );
    } finally {
        await pool.end();
    }
}

main().catch((err) => {
    console.error('Error generando HTML de accesos:', err);
    process.exitCode = 1;
});
