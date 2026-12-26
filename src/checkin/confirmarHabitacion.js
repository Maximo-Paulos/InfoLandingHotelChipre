import { adminHabitacionSalidaHoy, textoCodigo } from './checkinApi.js';

// Solo es un aviso de limpieza: no confirma ni modifica el estado del cuarto.
export async function confirmarHabitacion(clave, habitacion) {
  const r = await adminHabitacionSalidaHoy(clave, habitacion).catch(() => null);
  if (r && !r.ok) return { ok: false, mensaje: textoCodigo(r.error) };
  if (r?.salida_hoy === false) return null;
  const mensaje = r?.salida_hoy
    ? `Verificá que la habitación ${habitacion} esté limpia antes de ingresar al huésped, ya que hubo una salida registrada hoy.`
    : `No se pudo consultar si hubo una salida hoy en la habitación ${habitacion}. Verificá la limpieza antes de ingresar al huésped. ¿Querés continuar?`;
  return window.confirm(mensaje) ? null : { ok: false, cancelado: true };
}
