// Fechas de la llegada rápida en la zona del hotel. No interviene en reservas anticipadas.
const ZONA_HOTEL = 'America/Argentina/Buenos_Aires';
const formatoAR = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_HOTEL, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
const partes = (fecha) => Object.fromEntries(formatoAR.formatToParts(fecha).map((p) => [p.type, p.value]));

export function ahoraLocalAR(fecha = new Date()) {
  const p = partes(fecha);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// datetime-local no incluye zona. Convertimos desde la hora civil de Buenos Aires, sin depender de la zona del dispositivo.
export function fechaHoraLocalARaISO(valor) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(valor ?? ''));
  if (!m) return null;
  const [, aa, mm, dd, hh, mi] = m;
  const y = Number(aa); const mes = Number(mm); const dia = Number(dd); const hora = Number(hh); const minuto = Number(mi);
  if (y < 2000 || mes < 1 || mes > 12 || dia < 1 || dia > 31 || hora > 23 || minuto > 59) return null;
  const objetivo = Date.UTC(y, mes - 1, dia, hora, minuto);
  const calendario = new Date(objetivo);
  if (calendario.getUTCFullYear() !== y || calendario.getUTCMonth() !== mes - 1 || calendario.getUTCDate() !== dia) return null;
  let instante = new Date(objetivo);
  for (let i = 0; i < 3; i += 1) {
    const p = partes(instante);
    const representado = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    instante = new Date(objetivo - (representado - instante.getTime()));
  }
  const p = partes(instante);
  if (p.year !== aa || p.month !== mm || p.day !== dd || p.hour !== hh || p.minute !== mi) return null;
  return instante.toISOString();
}

export function nocheOperativa(llegadaReal) {
  const fecha = llegadaReal instanceof Date ? llegadaReal : new Date(llegadaReal);
  if (!Number.isFinite(fecha.getTime())) return null;
  const p = partes(fecha);
  const d = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
  if (Number(p.hour) < 5) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export function salidaPrevista(llegadaReal, noches, nochesExtra = 0) {
  if (!Number.isInteger(Number(noches)) || Number(noches) < 1 || !Number.isInteger(Number(nochesExtra)) || Number(nochesExtra) < 0) return null;
  const noche = nocheOperativa(llegadaReal);
  if (!noche) return null;
  const d = new Date(`${noche}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(noches) + Number(nochesExtra));
  return d.toISOString().slice(0, 10);
}
