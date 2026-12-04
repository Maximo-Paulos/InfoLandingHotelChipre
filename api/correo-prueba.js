import { createHash } from 'node:crypto';
import { SUPABASE_KEY, SUPABASE_URL } from '../src/config.js';

const HOTEL_ZONA = 'America/Argentina/Buenos_Aires';
const TIPOS_OPERATIVOS = Object.freeze({
  anotada: 'Se registró una reserva',
  checkin: 'Se registró un ingreso',
  salidas_diarias: 'Resumen diario de salidas'
});
const PRUEBA = Object.freeze({
  subject: '[Hotel Chipre] Prueba de aviso de la miniapp',
  text: 'Este es un correo de prueba de la miniapp de Hotel Chipre. No corresponde a una reserva real y no requiere ninguna acción.'
});
const fechaHotel = (ahora = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: HOTEL_ZONA, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(ahora).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
};
const respuestaRpc = async (fetcher, nombre, argumentos, env, supabaseUrl, supabaseKey) => {
  const r = await fetcher(`${supabaseUrl}/rest/v1/rpc/${nombre}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: supabaseKey, authorization: `Bearer ${supabaseKey}` },
    body: JSON.stringify(argumentos)
  });
  if (!r.ok) throw Object.assign(new Error('rpc_fallo'), { estado: r.status });
  const body = await r.json();
  return Array.isArray(body) ? body[0] : body;
};
const configuracionLista = (env) => env.HOTEL_CORREO_HABILITADO === 'true'
  && ['HOTEL_CORREO_DESTINO', 'HOTEL_GMAIL_REMITENTE', 'HOTEL_GMAIL_CLIENT_ID', 'HOTEL_GMAIL_CLIENT_SECRET', 'HOTEL_GMAIL_REFRESH_TOKEN'].every((k) => typeof env[k] === 'string' && env[k].trim());

export function crearTransporteGmail({ env = process.env, fetcher = fetch } = {}) {
  if (!configuracionLista(env)) return null;
  return async ({ subject, text }) => {
    if (typeof subject !== 'string' || typeof text !== 'string' || !subject || !text) throw new TypeError('correo_invalido');
    const token = await fetcher('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.HOTEL_GMAIL_CLIENT_ID,
        client_secret: env.HOTEL_GMAIL_CLIENT_SECRET,
        refresh_token: env.HOTEL_GMAIL_REFRESH_TOKEN,
        grant_type: 'refresh_token'
      })
    });
    if (!token.ok) throw new Error('gmail_oauth_fallo');
    const access = await token.json();
    if (typeof access.access_token !== 'string' || !access.access_token) throw new Error('gmail_oauth_sin_token');
    const mime = [
      `From: ${env.HOTEL_GMAIL_REMITENTE}`,
      `To: ${env.HOTEL_CORREO_DESTINO}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(text, 'utf8').toString('base64')
    ].join('\r\n');
    const sent = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { authorization: `Bearer ${access.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ raw: Buffer.from(mime, 'utf8').toString('base64url') })
    });
    if (!sent.ok) throw new Error('gmail_envio_fallo');
    return { ok: true };
  };
}

export function payloadPruebaCorreo() { return PRUEBA; }
export function payloadEventoOperativo({ tipo, ahora = new Date() } = {}) {
  const asunto = TIPOS_OPERATIVOS[tipo];
  if (!asunto) return null;
  const fecha = fechaHotel(ahora);
  return Object.freeze({
    subject: `[Hotel Chipre] ${asunto}`,
    text: `${asunto} · ${fecha} (hora de Buenos Aires).`
  });
}

// Un envío de prueba, solo del dueño. Primero reserva el singleton en SQL: cualquier reintento
// recibe "ya_usada", incluso si se perdió la respuesta al envío. En ausencia de Gmail no reserva ni envía.
export function crearManejadorCorreoPrueba({
  env = process.env, fetcher = fetch, supabaseUrl = SUPABASE_URL, supabaseKey = SUPABASE_KEY,
  transporte = crearTransporteGmail({ env, fetcher })
} = {}) {
  return async function manejador(req, res) {
    if (req.method !== 'POST') { res.setHeader?.('allow', 'POST'); return res.status(405).json({ ok: false, estado: 'metodo_invalido' }); }
    if (!configuracionLista(env) || typeof transporte !== 'function') {
      return res.status(503).json({ ok: false, estado: 'correo_no_configurado' });
    }
    const token = req.body?.token;
    if (typeof token !== 'string' || !/^sd_[0-9a-f]{64}$/.test(token)) {
      return res.status(401).json({ ok: false, estado: 'sesion_invalida' });
    }
    let reserva;
    try {
      reserva = await respuestaRpc(fetcher, 'admin_correo_prueba_reservar', { p_clave: token }, env, supabaseUrl, supabaseKey);
    } catch {
      return res.status(502).json({ ok: false, estado: 'no_se_pudo_autorizar' });
    }
    if (!reserva?.ok) return res.status(403).json({ ok: false, estado: reserva?.error === 'solo_dueno' ? 'solo_dueno' : 'no_se_pudo_autorizar' });
    if (!reserva.reservado) return res.status(409).json({ ok: false, estado: 'prueba_ya_usada' });
    try {
      await transporte(PRUEBA);
    } catch {
      try { await respuestaRpc(fetcher, 'admin_correo_prueba_estado', { p_clave: token, p_estado: 'fallo' }, env, supabaseUrl, supabaseKey); } catch { /* la fila reservada sigue bloqueando reintentos */ }
      return res.status(502).json({ ok: false, estado: 'correo_fallo_unico_intento' });
    }
    try { await respuestaRpc(fetcher, 'admin_correo_prueba_estado', { p_clave: token, p_estado: 'enviado' }, env, supabaseUrl, supabaseKey); } catch { /* no repetir un envío confirmado */ }
    return res.status(200).json({ ok: true, estado: 'correo_enviado' });
  };
}

// La API push invoca esto de forma "best effort" solo si hay al menos una suscripción dueña.
// Esta ruta nunca recibe datos de huésped: solo el tipo permitido y la etiqueta interna de idempotencia.
// Un fallo de Gmail queda separado y no altera el resultado push.
export async function enviarCorreoOperativo({
  tipo, tag, suscripciones, env = process.env, fetcher = fetch, supabaseUrl = SUPABASE_URL,
  supabaseKey = SUPABASE_KEY, transporte = crearTransporteGmail({ env, fetcher }), ahora = new Date()
} = {}) {
  if (!configuracionLista(env) || typeof transporte !== 'function') return { estado: 'correo_no_configurado' };
  if (!Array.isArray(suscripciones) || !suscripciones.some((s) => s?.rol === 'admin')) return { estado: 'sin_audiencia_dueno' };
  if (typeof tag !== 'string' || !tag || !TIPOS_OPERATIVOS[tipo]) return { estado: 'evento_no_permitido' };
  const hash = createHash('sha256').update(tag).digest('hex');
  let reserva;
  try {
    reserva = await respuestaRpc(fetcher, 'push_correo_evento_reservar', {
      p_secreto: env.PUSH_SECRETO, p_evento_hash: hash, p_tipo: tipo
    }, env, supabaseUrl, supabaseKey);
  } catch { return { estado: 'no_se_pudo_deduplicar' }; }
  if (!reserva?.ok) return { estado: 'no_se_pudo_deduplicar' };
  if (!reserva.reservado) return { estado: 'evento_duplicado' };
  let estado = 'enviado';
  try { await transporte(payloadEventoOperativo({ tipo, ahora })); }
  catch { estado = 'fallo'; }
  try {
    await respuestaRpc(fetcher, 'push_correo_evento_estado', {
      p_secreto: env.PUSH_SECRETO, p_evento_hash: hash, p_estado: estado
    }, env, supabaseUrl, supabaseKey);
  } catch { /* el reclamo inicial sigue impidiendo duplicados */ }
  return { estado: estado === 'enviado' ? 'correo_enviado' : 'correo_fallo_sin_reintento' };
}

export default crearManejadorCorreoPrueba();
