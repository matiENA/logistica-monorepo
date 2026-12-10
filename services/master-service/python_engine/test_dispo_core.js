'use strict';

const assert = require('assert');
const {
  parseFecha,
  colToA1,
  sameColor,
  construirOperacionesDiff,
  DEFAULTS
} = require('./core');

// 1. parseFecha: serial numérico de Sheets sin desfase de 1 día en UTC-3
const dSerial = parseFecha(46366); // 2026-12-10
assert(dSerial instanceof Date, 'Debe parsear serial numérico');
assert.strictEqual(dSerial.getFullYear(), 2026);
assert.strictEqual(dSerial.getMonth(), 11); // Diciembre (0-based)
assert.strictEqual(dSerial.getDate(), 10, 'No debe correrse al día 9 en UTC-3');

const dTexto = parseFecha('10/12/2026');
assert.strictEqual(dTexto.getTime(), dSerial.getTime(), 'DD/MM/YYYY debe coincidir con serial');

const dEs = parseFecha('10 diciembre 2026');
assert.strictEqual(dEs.getTime(), dSerial.getTime(), 'Texto español debe coincidir con serial');

// 2. colToA1
assert.strictEqual(colToA1(1), 'A');
assert.strictEqual(colToA1(26), 'Z');
assert.strictEqual(colToA1(27), 'AA');
assert.strictEqual(colToA1(29), 'AC');
assert.strictEqual(colToA1(428), 'PL');

// 3. sameColor
assert.strictEqual(sameColor({ red: 1, green: 0.30196, blue: 0.30196 }, DEFAULTS.colores.rojo), true);
assert.strictEqual(sameColor(null, DEFAULTS.colores.normal), false, 'Celda vacía/blanca no es #F5F7FA');
assert.strictEqual(sameColor({ red: 0.961, green: 0.969, blue: 0.980 }, DEFAULTS.colores.normal), true);

// 4. construirOperacionesDiff: 0 cambios -> 0 ops; 1 cambio -> solo esa celda, cabeceras intactas
const fb = new Date(2026, 11, 1);
const rowsMov = [
  ['LIVIANO', '', '', '', '', ''],
  ['', '', '', '', 'AB123CD', '']
];
const esDivision = [true, false];
const trIds = ['', 'AB123CD'];
const seIds = ['', ''];
const mapaVenc = { AB123CD: [new Date(2026, 11, 5).getTime()] }; // vence 05/12 -> col 0 (01/12) es Azul (diff=4d), col 1 (11/12) es Rojo (diff=-6d)
const colsDispo = [29, 42]; // col 29 = día 1 (01/12), col 42 = día 2 (02/12 -> Azul diff=3d)

// Caso A: colores actuales ya coinciden -> 0 ops
const yaPintado = [
  [DEFAULTS.colores.rojo, DEFAULTS.colores.azul],   // col 0: fila 0 (cabecera), fila 1 (Azul)
  [DEFAULTS.colores.rojo, DEFAULTS.colores.azul]    // col 1: fila 0 (cabecera), fila 1 (Azul)
];
const resSinCambios = construirOperacionesDiff({
  rowsMov, esDivision, trIds, seIds, mapaVenc, colsDispo, fb, movSheetId: 0, coloresActuales: yaPintado
});
assert.strictEqual(resSinCambios.requests.length, 0, 'Sin cambios no debe generar batchUpdate');

// Caso B: col 1 tiene Rojo en lugar de Azul -> 1 sola op en fila 1 col 42, cabecera intacta
const conCambio = [
  [DEFAULTS.colores.rojo, DEFAULTS.colores.azul],
  [DEFAULTS.colores.rojo, DEFAULTS.colores.rojo]
];
const resConCambio = construirOperacionesDiff({
  rowsMov, esDivision, trIds, seIds, mapaVenc, colsDispo, fb, movSheetId: 0, coloresActuales: conCambio
});
assert.strictEqual(resConCambio.requests.length, 1, 'Debe generar exactamente 1 operación');
assert.strictEqual(resConCambio.requests[0].repeatCell.range.startRowIndex, 3); // filaInicioDatos(3)-1 + r(1) = 3
assert.strictEqual(resConCambio.requests[0].repeatCell.range.endRowIndex, 4);
assert.strictEqual(resConCambio.requests[0].repeatCell.range.startColumnIndex, 41); // col 42 - 1

console.log('✅ Todos los tests unitarios de disponibilidad pasaron.');
