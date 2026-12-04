const ZONA_HOTEL = 'America/Argentina/Buenos_Aires';

function fechaEnZona(instant, zona = ZONA_HOTEL) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(instant));
  const parte = (tipo) => partes.find((p) => p.type === tipo)?.value;
  return `${parte('year')}-${parte('month')}-${parte('day')}`;
}

// null significa que hoy no hay salidas previstas y no se genera un aviso.
export function avisoSalidasDiarias({ ahora = new Date(), cantidad, zona = ZONA_HOTEL } = {}) {
  if (!Number.isInteger(cantidad) || cantidad < 0) throw new TypeError('cantidad_invalida');
  if (cantidad === 0) return null;
  const fecha = fechaEnZona(ahora, zona);
  const salida = cantidad === 1 ? 'salida prevista' : 'salidas previstas';
  return Object.freeze({
    tipo: 'salidas_diarias',
    fecha,
    titulo: 'Salidas de hoy',
    cuerpo: `Hoy hay ${cantidad} ${salida}. Registrá los ingresos y las salidas.`,
    tag: `salidas-${fecha}`,
    idempotencia: `salidas-diarias:${fecha}`,
    url: '#/recepcion/salidas'
  });
}

const TIPOS_CORREO = Object.freeze({
  salida_diaria: 'Resumen diario de salidas',
  reserva: 'Se registró una reserva',
  checkin: 'Se registró un ingreso',
  cierre: 'Se registró una salida'
});

// Construye un resumen deliberadamente mínimo. No acepta nombres, documentos, habitaciones,
// montos, direcciones ni identificadores de reservas.
export function payloadCopiaCorreo({ tipo, fecha } = {}) {
  const asunto = TIPOS_CORREO[tipo];
  if (!asunto || typeof fecha !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(fecha)) return null;
  return Object.freeze({
    subject: `Hotel Chipre · ${asunto}`,
    text: `${asunto} · ${fecha} (hora de Buenos Aires).`,
    metadata: Object.freeze({ tipo, fecha })
  });
}

// El envío real requiere habilitación explícita, un destinatario confirmado y un transporte
// inyectado. El valor por defecto nunca realiza llamadas externas.
export async function copiarAvisoPorCorreo(evento, {
  habilitado = false, destino = null, transporte = null
} = {}) {
  const payload = payloadCopiaCorreo(evento);
  if (!payload) return { enviado: false, motivo: 'evento_invalido' };
  if (habilitado !== true) return { enviado: false, motivo: 'desactivado', payload };
  if (typeof destino !== 'string' || !destino.trim()) return { enviado: false, motivo: 'sin_destino', payload };
  if (typeof transporte !== 'function') return { enviado: false, motivo: 'sin_transporte', payload };
  await transporte({ to: destino, ...payload });
  return { enviado: true, motivo: 'simulado', payload };
}
