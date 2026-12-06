import assert from 'node:assert/strict';
import {
  adminCheckinManual, adminCheckinManualAnotada, adminHuespedEstadia,
  recepcionLlegadaIniciar, recepcionReservaNueva
} from '../src/checkin/checkinApi.js';

// RPC wrappers are exercised against a synthetic fetch. Never contact production or use guest data.
const llamadas = [];
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  llamadas.push({ url: String(url), body: JSON.parse(init.body) });
  return new Response(JSON.stringify({ ok: true, sintético: true }), {
    status: 200, headers: { 'Content-Type': 'application/json' }
  });
};

const reservaSinCobro = {
  habitacion: 'TEST-106', monto: 0, moneda: 'ARS', medioPago: null,
  fecha: '2026-12-06', pagoHotel: 0, fechaSena: null, noches: 1,
  canal: 7, categoria: 2, huespedes: 2,
  llegadaReal: '2026-12-06T10:00:00-03:00'
};
const reservaConCobro = {
  ...reservaSinCobro, monto: 18000, medioPago: 3, pagoHotel: 18000, canal: 1
};

const ultima = () => llamadas.at(-1);
const sinLlegadaReal = (llamada) => assert.equal(Object.hasOwn(llamada.body, 'p_llegada_real'), false,
  'este RPC no recibe p_llegada_real');

try {
  // Inicio de check-in con código de una anotada: ambos regímenes de cobro.
  await recepcionLlegadaIniciar('CLAVE-SINTETICA', 987654, reservaSinCobro);
  assert.match(ultima().url, /\/rpc\/recepcion_llegada_iniciar$/);
  assert.equal(ultima().body.p_id, 987654);
  assert.equal(ultima().body.p_monto, 0, 'el canal sin cobro conserva el monto cero');
  assert.equal(ultima().body.p_canal, 7);
  assert.equal(ultima().body.p_huespedes, 2);
  sinLlegadaReal(ultima());

  await recepcionLlegadaIniciar('CLAVE-SINTETICA', 987655, reservaConCobro);
  assert.match(ultima().url, /\/rpc\/recepcion_llegada_iniciar$/);
  assert.equal(ultima().body.p_monto, 18000);
  assert.equal(ultima().body.p_medio_pago, 3);
  sinLlegadaReal(ultima());

  // El alta rápida sí usa la llegada real y debe conservar el parámetro de su propia firma RPC.
  await recepcionReservaNueva('CLAVE-SINTETICA', reservaSinCobro);
  assert.match(ultima().url, /\/rpc\/recepcion_reserva_nueva$/);
  assert.equal(ultima().body.p_llegada_real, reservaSinCobro.llegadaReal);

  // Carga manual de huéspedes en una reserva anotada: cobro aparte y cobro con medio.
  await adminCheckinManualAnotada('CLAVE-SINTETICA', 987654, [{ nombre: 'Huésped sintético 1' }]);
  assert.match(ultima().url, /\/rpc\/admin_checkin_manual_anotada$/);
  assert.equal(ultima().body.p_forma, 'efectivo');
  assert.equal(ultima().body.p_medio_pago, null);
  assert.equal(ultima().body.p_anotada, 987654);

  await adminCheckinManualAnotada('CLAVE-SINTETICA', 987655, [{ nombre: 'Huésped sintético 2' }], { forma: 'transferencia', medio: 3 });
  assert.match(ultima().url, /\/rpc\/admin_checkin_manual_anotada$/);
  assert.equal(ultima().body.p_forma, 'transferencia');
  assert.equal(ultima().body.p_medio_pago, 3);

  // Agregar a mano a una estadía ya armada y asociar un check-in existente son RPC separados.
  await adminCheckinManual('CLAVE-SINTETICA', 987655, [{ nombre: 'Huésped sintético 3' }]);
  assert.match(ultima().url, /\/rpc\/admin_checkin_manual$/);
  assert.deepEqual(Object.keys(ultima().body).sort(), ['p_clave', 'p_estadia', 'p_huespedes'].sort());

  await adminHuespedEstadia('CLAVE-SINTETICA', 456789, 987655);
  assert.match(ultima().url, /\/rpc\/admin_huesped_estadia$/);
  assert.deepEqual(ultima().body, { p_clave: 'CLAVE-SINTETICA', p_id: 456789, p_estadia: 987655 });
  console.log('OK: inicio de anotada sin/con cobro; alta rápida; carga manual de anotada sin/con cobro; check-in manual y asociación usan sus firmas RPC esperadas');
} finally {
  globalThis.fetch = fetchOriginal;
}
