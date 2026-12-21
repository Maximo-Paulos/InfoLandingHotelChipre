import { SUPABASE_KEY, SUPABASE_URL } from '../config.js';

// La guía habla directo con Supabase:
//   - leer el contenido es público (una fila de la tabla `contenido`)
//   - guardar y cambiar la clave pasan por funciones de la base que exigen la clave del dueño

// Tope de espera: si la red se traba, se corta y se avisa en vez de quedar esperando.
const TOPE_MS = 30000;

const cabeceras = { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' };
// PostgREST can return PostgreSQL trigger errors as HTTP 400. Only expose these
// stable, public-facing inventory codes; never forward an arbitrary SQL message.
const CODIGOS_RPC_SEGUROS = new Set([
  'inventario_reserva_conflicto', 'inventario_limpieza_pendiente', 'inventario_mantenimiento',
  'inventario_cobertura_desconocida', 'inventario_estado_desconocido', 'inventario_fecha_desconocida',
  'inventario_habitacion_desconocida', 'inventario_habitacion_invalida', 'inventario_estado_no_disponible',
  'inventario_fuera_servicio', 'inventario_intervalo_invalido', 'inventario_reubicacion_atomica_no_disponible',
  'inventario_reubicaciones_pendientes',
  'inventario_apagado', 'inventario_mantenimiento_abierto', 'limpieza_salida_no_confirmada',
  'inventario_vinculacion_inicial_cerrada',
  'limpieza_habitacion_no_coincide', 'limpieza_anterior_a_salida', 'limpieza_ya_registrada',
  'mantenimiento_datos_invalidos', 'mantenimiento_no_existe', 'mantenimiento_ya_resuelto',
  'resolucion_obligatoria', 'solicitud_reutilizada'
]);

// These conflicts are definitive rejections, like the same checks returned by RPCs.
const CONFLICTOS_OCUPACION = new Set(['inventario_ocupada_por_fechas', 'inventario_ocupacion_limpieza_pendiente', 'inventario_ocupacion_ingreso_bloqueado']);

export const MENSAJES = {
  clave_incorrecta: 'Clave incorrecta.',
  demasiados_intentos: 'Demasiados intentos. Esperá un minuto.',
  contenido_invalido: 'El contenido no tiene el formato esperado.',
  clave_corta: 'La clave nueva debe tener al menos 10 caracteres.'
};

// Convierte cualquier error en un texto para mostrar.
export function textoError(e) {
  if (e?.codigo) return MENSAJES[e.codigo] || e.codigo;
  return 'No se pudo conectar con la base de datos. Revisá tu conexión.';
}

export async function rpc(nombre, cuerpo) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${nombre}`, {
    method: 'POST', headers: cabeceras, body: JSON.stringify(cuerpo), cache: 'no-store', signal: AbortSignal.timeout(TOPE_MS)
  });
  if (!r.ok) {
    let payload = null;
    try { payload = await r.json(); } catch { /* el cuerpo puede no ser JSON */ }
    if (payload?.code === 'P0001' && CONFLICTOS_OCUPACION.has(payload.message)) {
      return { ok: false, error: payload.message };
    }
    const error = new Error(`HTTP ${r.status}`);
    error.name = 'RpcHttpError';
    error.status = r.status;
    if (payload?.code === 'P0001' && CODIGOS_RPC_SEGUROS.has(payload.message)) error.codigo = payload.message;
    throw error;
  }
  return r.json();
}

export async function leerContenido(signal) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/contenido?id=eq.1&select=data,actualizado`, {
    headers: { apikey: SUPABASE_KEY }, signal: signal ?? AbortSignal.timeout(TOPE_MS), cache: 'no-store'
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const filas = await r.json();
  if (!filas.length) throw new Error('Todavía no hay contenido guardado');
  return { contenido: filas[0].data, actualizado: filas[0].actualizado };
}

// Las tres devuelven { ok, error?, ... }
export const verificarClave = (clave) => rpc('verificar_clave', { p_clave: clave });
export const guardarContenido = (clave, data) => rpc('guardar_contenido', { p_clave: clave, p_data: data });
export const cambiarClave = (actual, nueva) => rpc('cambiar_clave', { p_actual: actual, p_nueva: nueva });
