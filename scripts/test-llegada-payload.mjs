import assert from 'node:assert/strict';
import { adminCheckinManualAnotada, recepcionLlegadaIniciar, recepcionReservaNueva } from '../src/checkin/checkinApi.js';

// RPC wrappers are exercised against a synthetic fetch. Never contact production or use guest data.
const llamadas = [];
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  llamadas.push({ url: String(url), body: JSON.parse(init.body) });
  return new Response(JSON.stringify({ ok: true, sintético: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
};

const reservaSintetica = {
  habitacion: 'TEST-106', monto: 0, moneda: 'ARS', medioPago: null,
  fecha: '2026-12-06', pagoHotel: 0, fechaSena: null, noches: 1,
  canal: 7, categoria: 2, huespedes: 2,
  llegadaReal: '2026-12-06T10:00:00-03:00'
};

try {
  await recepcionLlegadaIniciar('CLAVE-SINTETICA', 987654, reservaSintetica);
  const llegada = llamadas.at(-1);
  assert.match(llegada.url, /\/rpc\/recepcion_llegada_iniciar$/);
  assert.equal(llegada.body.p_id, 987654);
  assert.equal(llegada.body.p_monto, 0, 'la reserva sin cobro conserva monto cero');
  assert.equal(llegada.body.p_canal, 7);
  assert.equal(llegada.body.p_huespedes, 2);
  assert.equal(Object.hasOwn(llegada.body, 'p_llegada_real'), false,
    'el RPC de llegada anotada no recibe p_llegada_real');

  await recepcionReservaNueva('CLAVE-SINTETICA', reservaSintetica);
  const rapida = llamadas.at(-1);
  assert.match(rapida.url, /\/rpc\/recepcion_reserva_nueva$/);
  assert.equal(rapida.body.p_llegada_real, reservaSintetica.llegadaReal,
    'la reserva rápida mantiene el campo de llegada real que sí acepta su RPC');

  await adminCheckinManualAnotada('CLAVE-SINTETICA', 987654, [{ nombre: 'Huésped sintético' }], { forma: 'efectivo', medio: null });
  const manual = llamadas.at(-1);
  assert.match(manual.url, /\/rpc\/admin_checkin_manual_anotada$/);
  assert.deepEqual(Object.keys(manual.body).sort(), ['p_clave', 'p_anotada', 'p_huespedes', 'p_forma', 'p_medio_pago'].sort(),
    'el flujo manual usa su propia firma RPC');
  assert.equal(manual.body.p_anotada, 987654);
  console.log('OK: llegada anotada sin cobro, reserva rápida y flujo manual envían sus firmas RPC esperadas');
} finally {
  globalThis.fetch = fetchOriginal;
}
