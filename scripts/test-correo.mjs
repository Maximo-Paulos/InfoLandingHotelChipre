import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { crearManejadorCorreoPrueba, crearTransporteGmail, enviarCorreoOperativo, payloadEventoOperativo, payloadPruebaCorreo } from '../api/correo-prueba.js';

const check = (valor, mensaje) => assert.ok(valor, mensaje);
const backend = await iniciarBackend({ puerto: 54485, estadias: true });
try {
  await backend.exec(fs.readFileSync(new URL('../supabase/correo_avisos.sql', import.meta.url), 'utf8'));
  await backend.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await backend.sql("update private.push_config set secreto = 'secreto-push-sintetico' where id = 1");
  const owner = (await backend.llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
  const reception = (await backend.llamar('sesion_entrar', { p_clave: CLAVE_RECEPCION })).token;
  const transportEnv = {
    HOTEL_CORREO_HABILITADO: 'true',
    HOTEL_CORREO_DESTINO: 'destino@example.invalid',
    HOTEL_GMAIL_REMITENTE: 'origen@example.invalid',
    HOTEL_GMAIL_CLIENT_ID: 'id-sintetico',
    HOTEL_GMAIL_CLIENT_SECRET: 'secreto-sintetico',
    HOTEL_GMAIL_REFRESH_TOKEN: 'refresh-sintetico',
    PUSH_SECRETO: 'secreto-push-sintetico'
  };
  const rpcCalls = [];
  const rpcFetch = async (url, init) => {
    const nombre = url.split('/').pop();
    const argumentos = JSON.parse(init.body);
    rpcCalls.push(nombre);
    const r = await backend.llamar(nombre, argumentos);
    return { ok: true, json: async () => r };
  };
  const request = async (handler, body, method = 'POST') => {
    const res = { statusCode: null, body: null, status(n) { this.statusCode = n; return this; }, json(b) { this.body = b; return this; }, setHeader() {} };
    await handler({ method, body }, res);
    return res;
  };

  console.log('Prueba de correo: autorización, texto aprobado y envío único');
  const sinConfig = crearManejadorCorreoPrueba({ env: {}, fetcher: rpcFetch, transporte: async () => { throw new Error('no debe llamarse'); } });
  let r = await request(sinConfig, { token: owner });
  check(r.statusCode === 503 && r.body.estado === 'correo_no_configurado', 'falla cerrada antes de reservar si el transporte está apagado');
  check(rpcCalls.length === 0, 'sin configuración no consume la autorización de prueba');
  const enviados = [];
  const handler = crearManejadorCorreoPrueba({ env: transportEnv, fetcher: rpcFetch, supabaseUrl: 'https://db.example.invalid', supabaseKey: 'anon-sintetica', transporte: async (payload) => enviados.push(payload) });
  r = await request(handler, { token: 'incorrecto' });
  check(r.statusCode === 401 && enviados.length === 0, 'rechaza tokens inválidos');
  r = await request(handler, { token: reception });
  check(r.statusCode === 403 && r.body.estado === 'solo_dueno' && enviados.length === 0, 'el servidor niega recepción');
  r = await request(handler, { token: owner });
  check(r.statusCode === 200 && r.body.estado === 'correo_enviado' && enviados.length === 1, 'el dueño obtiene un envío simulado');
  check(JSON.stringify(enviados[0]) === JSON.stringify(payloadPruebaCorreo()), 'usa exactamente el asunto y cuerpo aprobados');
  r = await request(handler, { token: owner });
  check(r.statusCode === 409 && r.body.estado === 'prueba_ya_usada' && enviados.length === 1, 'la fila singleton impide correos duplicados entre reintentos');
  check((await backend.sql("select estado from private.correo_pruebas where singleton"))[0].estado === 'enviado', 'la base conserva el estado final');

  console.log('Copias operativas: solo audiencia dueña, payload mínimo y deduplicación durable');
  const copia = [];
  const op = (opts) => enviarCorreoOperativo({ ...opts, env: transportEnv, fetcher: rpcFetch, supabaseUrl: 'https://db.example.invalid', supabaseKey: 'anon-sintetica', transporte: async (payload) => copia.push(payload), ahora: new Date('2026-12-04T13:00:00Z') });
  let opR = await op({ tipo: 'anotada', tag: 'evento-sintetico-1', suscripciones: [{ rol: 'recepcion' }] });
  check(opR.estado === 'sin_audiencia_dueno' && copia.length === 0, 'no manda correo si el dueño no figura en la audiencia push');
  opR = await op({ tipo: 'anotada', tag: 'evento-sintetico-1', suscripciones: [{ rol: 'admin' }] });
  check(opR.estado === 'correo_enviado' && copia.length === 1, 'manda una copia genérica cuando el dueño sí integra la audiencia');
  check(!JSON.stringify(copia[0]).match(/nombre|habitaci[oó]n|monto|titular|evento-sintetico-1/i), 'el texto no incluye PII ni la etiqueta interna');
  opR = await op({ tipo: 'anotada', tag: 'evento-sintetico-1', suscripciones: [{ rol: 'admin' }] });
  check(opR.estado === 'evento_duplicado' && copia.length === 1, 'un reintento del mismo evento no duplica el correo');
  check(payloadEventoOperativo({ tipo: 'checkin', ahora: new Date('2026-12-04T13:00:00Z') }).text.includes('2026-12-04'), 'incluye solo evento genérico y fecha de Buenos Aires');

  console.log('Transporte Gmail: llamadas simuladas');
  const llamadas = [];
  const mailer = crearTransporteGmail({ env: transportEnv, fetcher: async (url, init) => {
    llamadas.push({ url, init });
    return url.includes('/token')
      ? { ok: true, json: async () => ({ access_token: 'token-sintetico' }) }
      : { ok: true, json: async () => ({ id: 'mensaje-sintetico' }) };
  } });
  check(typeof mailer === 'function', 'el adaptador aparece solo con configuración completa');
  await mailer(payloadPruebaCorreo());
  check(llamadas.length === 2 && llamadas[1].url.includes('/messages/send'), 'OAuth y envío Gmail se probaron con fetch simulado, sin red real');
  check(!JSON.stringify(llamadas).includes('token-sintetico') === false, 'el stub recibió un token sintético para poder simular la API');
  console.log('Todo bien');
} finally {
  await backend.cerrar();
}
