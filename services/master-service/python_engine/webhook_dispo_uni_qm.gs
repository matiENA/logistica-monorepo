/**
 * Trigger instalable en Google Sheets (Extensiones -> Apps Script).
 * Vincular `onChangeUniQM` a un trigger "De la hoja de cálculo" -> "Al editar" o "Al cambiar".
 */
const WEBHOOK_BASE_URL = 'https://diaria-operativas.onrender.com/sync/dispo';
const WEBHOOK_SECRET = ''; // Opcional: debe coincidir con DISPO_WEBHOOK_SECRET en Render

function onChangeUniQM(e) {
  const ss = e && e.source ? e.source : SpreadsheetApp.getActiveSpreadsheet();
  const sheet = (e && e.range ? e.range.getSheet() : ss.getActiveSheet());
  if (!sheet || !sheet.getName().toLowerCase().includes('uni qm')) return;

  // Debounce de 30s en Apps Script para no saturar ante pegados múltiples
  const cache = CacheService.getScriptCache();
  const key = 'dispo_hook_' + ss.getId();
  if (cache.get(key)) return;
  cache.put(key, '1', 30);

  const url = `${WEBHOOK_BASE_URL}?background=true&debounce_seconds=20&spreadsheet_id=${encodeURIComponent(ss.getId())}`;
  const headers = WEBHOOK_SECRET ? { 'X-Webhook-Secret': WEBHOOK_SECRET } : {};

  UrlFetchApp.fetch(url, {
    method: 'post',
    headers,
    muteHttpExceptions: true
  });
}
