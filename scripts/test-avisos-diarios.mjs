import assert from 'node:assert/strict';
import { avisoSalidasDiarias, payloadCopiaCorreo, copiarAvisoPorCorreo } from '../src/checkin/avisos-diarios.js';
import { crearManejadorSalidasDiarias } from '../api/salidas-diarias.js';

let fallas = 0;
const check = (condicion, nombre) => {
  try { assert.ok(condicion, nombre); console.log('OK    ' + nombre); }
  catch (e) { fallas += 1; console.log('FALLA ' + nombre + ': ' + e.message); }
};
const eventoHora = new Date('2026-12-04T13:00:00.000Z'); // 10:00 Buenos Aires

console.log('Aviso diario determinista y mínimo');
const aviso = avisoSalidasDiarias({ ahora: eventoHora, cantidad: 2 });
check(aviso.fecha === '2026-12-04' && aviso.tag === 'salidas-2026-12-04', 'usa la fecha del hotel para la clave diaria');
check(aviso.cantidad === undefined && aviso.url === '#/recepcion/salidas', 'incluye enlace directo a Salidas y no añade conteos ocultos');
check(aviso.cuerpo === 'Hoy hay 2 salidas previstas. Registrá los ingresos y las salidas.', 'resume el conteo y recuerda registrar ingresos y salidas');
check(avisoSalidasDiarias({ ahora: eventoHora, cantidad: 0 }) === null, 'cero salidas no genera aviso');
check(avisoSalidasDiarias({ ahora: new Date('2026-12-05T02:59:00.000Z'), cantidad: 1 }).fecha === '2026-12-04', 'respeta cambio de fecha UTC frente a Buenos Aires');
check(avisoSalidasDiarias({ ahora: new Date('2026-12-05T03:00:00.000Z'), cantidad: 1 }).fecha === '2026-12-05', 'cambia de día exactamente a medianoche de Buenos Aires');
assert.throws(() => avisoSalidasDiarias({ ahora: eventoHora, cantidad: -1 }), /cantidad_invalida/);

console.log('Copia de correo apagada y sin PII');
const correo = payloadCopiaCorreo({ tipo: 'checkin', fecha: '2026-12-04', nombre: 'Huésped Prueba', habitacion: '999', monto: 100 });
check(correo?.subject === 'Hotel Chipre · Se registró un ingreso', 'permite eventos conocidos');
check(!JSON.stringify(correo).includes('Huésped Prueba') && !JSON.stringify(correo).includes('999') && !JSON.stringify(correo).includes('100'), 'el payload descarta campos personales y financieros');
check(payloadCopiaCorreo({ tipo: 'desconocido', fecha: '2026-12-04' }) === null, 'rechaza tipos no permitidos');
let envios = 0;
let r = await copiarAvisoPorCorreo({ tipo: 'checkin', fecha: '2026-12-04' }, { transporte: async () => { envios += 1; } });
check(!r.enviado && r.motivo === 'desactivado' && envios === 0, 'por defecto no intenta enviar y no necesita destino');
r = await copiarAvisoPorCorreo({ tipo: 'checkin', fecha: '2026-12-04' }, { habilitado: true, destino: 'qa@example.invalid' });
check(!r.enviado && r.motivo === 'sin_transporte', 'sin adaptador real falla cerrado');
let simulado;
r = await copiarAvisoPorCorreo({ tipo: 'salida_diaria', fecha: '2026-12-04' }, {
  habilitado: true, destino: 'qa@example.invalid', transporte: async (payload) => { simulado = payload; }
});
check(r.enviado && simulado.to === 'qa@example.invalid' && simulado.subject.includes('salidas'), 'el transporte simulado recibe solo el payload mínimo');

console.log('Endpoint programado protegido y apagado');
const response = () => {
  const res = { statusCode: null, body: null, headers: {} };
  res.status = (n) => { res.statusCode = n; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
};
let llamadas = [];
const fakeFetch = async (url, init) => {
  llamadas.push({ url, init });
  return { ok: true, json: async () => ({ ok: true, fecha: '2026-12-04', cantidad: 2, motivo: 'encolado' }) };
};
const request = async (handler, { method = 'GET', auth, schedule, body } = {}) => {
  const res = response();
  const headers = {};
  if (auth) headers.authorization = auth;
  if (schedule) headers['x-vercel-cron-schedule'] = schedule;
  await handler({ method, headers, body }, res);
  return res;
};
const disabled = crearManejadorSalidasDiarias({ env: {}, fetcher: fakeFetch });
r = await request(disabled);
check(r.statusCode === 503 && llamadas.length === 0, 'sin secretos la ruta está desactivada');
const configuredButDisabled = crearManejadorSalidasDiarias({ env: { SALIDAS_CRON_SECRETO: 'cron-sintetico', PUSH_SECRETO: 'push-sintetico' }, fetcher: fakeFetch });
r = await request(configuredButDisabled);
check(r.statusCode === 503 && llamadas.length === 0, 'sin bandera de activación no corre aunque existan secretos');
const handler = crearManejadorSalidasDiarias({
  env: { SALIDAS_CRON_HABILITADO: 'true', SALIDAS_CRON_SECRETO: 'cron-sintetico', PUSH_SECRETO: 'push-sintetico' },
  fetcher: fakeFetch, supabaseUrl: 'https://db.example.invalid', supabaseKey: 'clave-publishable-sintetica'
});
r = await request(handler, { auth: 'Bearer cron-sintetico' });
check(r.statusCode === 403 && llamadas.length === 0, 'exige el encabezado de un disparador cron');
r = await request(handler, { auth: 'Bearer incorrecto', schedule: '0 13 * * *' });
check(r.statusCode === 401 && llamadas.length === 0, 'rechaza llamadas sin token de cron');
r = await request(handler, { auth: 'Bearer cron-sintetico', schedule: '0 13 * * *' });
check(r.statusCode === 200 && r.body.cantidad === 2, 'devuelve solo estado agregado');
const rpc = llamadas.at(-1);
check(rpc.url.endsWith('/rpc/push_salidas_diarias') && JSON.parse(rpc.init.body).p_secreto === 'push-sintetico', 'reutiliza el RPC protegido de Supabase');
check(!JSON.stringify(rpc.init).includes('nombre') && !JSON.stringify(rpc.init).includes('habitacion'), 'no envía PII al RPC');
r = await request(handler, { method: 'DELETE' });
check(r.statusCode === 405, 'acepta solo GET o POST');

if (fallas) process.exit(1);
console.log('Todo bien');
