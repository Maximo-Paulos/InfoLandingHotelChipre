import { strict as assert } from 'node:assert';
import { fechaHoraLocalARaISO, nocheOperativa, salidaPrevista } from '../src/checkin/noches-operativas.js';

// Llegadas reales próximas a la hora de corte en Buenos Aires.
assert.equal(nocheOperativa('2026-12-04T00:00:00-03:00'), '2026-12-03');
assert.equal(nocheOperativa('2026-12-04T04:59:00-03:00'), '2026-12-03');
assert.equal(nocheOperativa('2026-12-04T05:00:00-03:00'), '2026-12-04');
assert.equal(salidaPrevista('2026-12-04T00:00:00-03:00', 1), '2026-12-04');
assert.equal(salidaPrevista('2026-12-04T04:59:00-03:00', 1), '2026-12-04');
assert.equal(salidaPrevista('2026-12-04T05:00:00-03:00', 1), '2026-12-05');
assert.equal(salidaPrevista('2026-12-04T04:59:00-03:00', 3), '2026-12-06');
assert.equal(salidaPrevista('2026-12-04T04:59:00-03:00', 3, 2), '2026-12-08');

// Cambios de mes y año, y hora local independiente de la zona de la computadora.
assert.equal(nocheOperativa('2027-01-01T04:59:00-03:00'), '2026-12-31');
assert.equal(salidaPrevista('2026-03-01T00:30:00-03:00', 1), '2026-03-01');
assert.equal(fechaHoraLocalARaISO('2026-12-04T00:30'), '2026-12-04T03:30:00.000Z');
assert.equal(fechaHoraLocalARaISO('2026-02-30T00:30'), null);
assert.equal(fechaHoraLocalARaISO('2026-12-04T24:00'), null);
assert.equal(nocheOperativa('fecha-invalida'), null);
assert.equal(salidaPrevista('2026-12-04T00:30:00-03:00', 0), null);
console.log('Llegadas rápidas: pruebas sintéticas correctas.');
