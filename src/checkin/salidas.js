// Las cuentas de la pantalla «Salidas» y de «Extender estadía»: puras (sin pantalla ni red), así se prueban con node.
//   Una salida (lo que devuelve recepcion_salidas): { id, numero, habitacion, titular, llegada, noches (las de la reserva), noches_extra (de las extensiones vigentes), noches_total, salida, salida_fuente,
//   dias_para, ingresaron, con_checkin, esperados, monto + pago_hotel (el cobro ORIGINAL: las extensiones no lo tocan), monto_extensiones / cobrado_extensiones / saldo_extensiones, canal_cobra,
//   extensiones: [{ id, noches, monto, cobertura, precio_noche, estado_cobro, cobrado, saldo, cobros: [{ id, monto, medio_pago, cobrado_en, por, anulado }], salida_anterior, anulada }], salio_en, salio_por }
//   y, aparte, las que no tienen salida conocida (`sin_fecha`: reservas viejas sin noches).
import { sumarDias } from '../admin/estadisticas.js';
import { normalizar } from './proximas.js';

export const redondear = (n) => Math.round(n * 100) / 100;

const ZONA_HOTEL = 'America/Argentina/Buenos_Aires';

// Fecha y hora del evento real, expresadas en hora local del hotel. Devuelve null si falta o no es válida.
export function salidaRealEnArgentina(valor) {
  if (!valor) return null;
  const fecha = new Date(valor);
  if (!Number.isFinite(fecha.getTime())) return null;
  const partesFecha = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HOTEL, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(fecha);
  const campo = (partes, tipo) => partes.find((x) => x.type === tipo)?.value;
  const dia = `${campo(partesFecha, 'year')}-${campo(partesFecha, 'month')}-${campo(partesFecha, 'day')}`;
  const hora = new Intl.DateTimeFormat('es-AR', {
    timeZone: ZONA_HOTEL, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(fecha);
  return { fecha: dia, hora };
}

// Hoy y las próximas primero. Una salida prevista anterior no registrada no confirma que la habitación siga ocupada.
export const SECCIONES = [
  { id: 'hoy', texto: 'Pendientes de hoy', ayuda: 'Salidas previstas para hoy que todavía no se registraron. Cuando dejen la habitación, tocá «Ya salió». Si se quedan, tocá «Extender».' },
  { id: 'salidasHoy', texto: 'Salidas registradas hoy', ayuda: 'Salidas confirmadas hoy, según la fecha y hora real del registro.' },
  { id: 'manana', texto: 'Mañana', ayuda: 'Salen mañana.' },
  { id: 'pasado', texto: 'Pasado mañana', ayuda: 'Salen pasado mañana.' },
  { id: 'proximas', texto: 'Más adelante', ayuda: 'Salen dentro de 3 días o más.' },
  { id: 'atrasadas', texto: 'Salida no registrada', ayuda: 'La fecha prevista ya pasó y no hay salida confirmada. Eso no significa que sigan alojados. No marques una salida si no la podés verificar.' },
  { id: 'sinfecha', texto: 'Sin fecha de salida', ayuda: 'Reservas viejas sin las noches cargadas: no se puede calcular cuándo salen (no se inventa). El dueño puede completar el dato que conozca.' },
  { id: 'salieron', texto: 'Historial', ayuda: 'Salidas registradas dentro del período disponible para esta cuenta; no representa un archivo fuera de las fechas que trae el sistema.' }
];

// Cuántos son (huéspedes) en una lista de salidas.
const personas = (lista) => lista.reduce((s, x) => s + (Number(x.con_checkin) || 0), 0);

// Reparte las salidas en secciones. buscar: cada palabra tiene que estar (nombre, habitación, N.º de reserva, quienes están, canal).
export function clasificarSalidas(datos, buscar = '') {
  const palabras = normalizar(buscar).split(' ').filter(Boolean);
  const coincide = (s) => !palabras.length || palabras.every((p) => normalizar([s.titular, s.habitacion, s.numero, s.canal, s.categoria, ...(s.ingresaron ?? [])].filter((x) => x != null && x !== '').join(' ')).includes(p));
  const c = { atrasadas: [], hoy: [], salidasHoy: [], manana: [], pasado: [], proximas: [], sinfecha: [], salieron: [] };
  for (const s of datos?.sin_fecha ?? []) if (coincide(s) && !s.salio_en) c.sinfecha.push(s);
  for (const s of datos?.salidas ?? []) {
    if (!coincide(s)) continue;
    if (s.salio_en) {
      const salidaReal = salidaRealEnArgentina(s.salio_en);
      if (salidaReal?.fecha === datos?.hoy) c.salidasHoy.push(s);
      else c.salieron.push(s); // Incluye registros históricos o con fecha real desconocida.
    } else if (s.dias_para < 0) c.atrasadas.push(s);
    else if (s.dias_para === 0) c.hoy.push(s);
    else if (s.dias_para === 1) c.manana.push(s);
    else if (s.dias_para === 2) c.pasado.push(s);
    else c.proximas.push(s);
  }
  // Las salidas sin registrar más cercanas a hoy quedan primero; las desconocidas se muestran aparte.
  c.atrasadas.sort((a, b) => b.dias_para - a.dias_para || a.id - b.id);
  const fechaEvento = (s) => {
    const t = Date.parse(s.salio_en);
    return Number.isFinite(t) ? t : null;
  };
  const ordenarEventos = (a, b) => {
    const ta = fechaEvento(a), tb = fechaEvento(b);
    if (ta == null && tb != null) return 1;
    if (ta != null && tb == null) return -1;
    return ta != null ? tb - ta : b.id - a.id;
  };
  c.salidasHoy.sort(ordenarEventos);
  c.salieron.sort(ordenarEventos);
  const conteo = Object.fromEntries(SECCIONES.map((x) => [x.id, c[x.id].length]));
  return { ...c, conteo };
}

// Agrupa para navegación sin cambiar la clasificación ni perder los accesos a fechas anteriores.
export function salidasPorPestana(c) {
  return {
    hoy: ['hoy', 'salidasHoy'],
    proximas: ['manana', 'pasado', 'proximas'],
    sinRegistrar: ['atrasadas', 'sinfecha'],
    historial: ['salieron']
  };
}

// El cartel de arriba: salidas pendientes de hoy. Los casos previos no cambian la prioridad.
export function resumenSalidas(datos) {
  const c = clasificarSalidas(datos);
  const hoy = c.hoy.length;
  const atr = c.atrasadas.length;
  const hechasHoy = c.salidasHoy.length;
  return {
    estado: hoy ? 'hoy' : 'tranquilo',
    hoy, huespedesHoy: personas(c.hoy), atrasadas: atr, manana: c.manana.length, huespedesManana: personas(c.manana), salieronHoy: hechasHoy, sinFecha: c.sinfecha.length,
    quienes: c.hoy.map((s) => `Hab. ${s.habitacion}`)
  };
}

// Las extensiones que valen (las que el dueño no deshizo).
// Un medio día reemplazado conserva su historial/cobros originales, pero no se suma de nuevo a las noches ni al saldo vigente.
export const vigentes = (s) => (s?.extensiones ?? []).filter((x) => !x.anulada && !x.reemplazada);

// Cuánto cobrar por noche, de arranque: lo que costó la última extensión vigente que se cobra o, si no hay, la reserva ORIGINAL (su monto ÷ sus noches). null si la reserva no cobra (obra social), no
// tiene noches o no se puede calcular. Siempre se puede cambiar: el precio de la extensión puede ser otro (fin de semana vs. día de semana).
export function precioNocheSugerido(s, moneda = s?.moneda) {
  if (!s || s.canal_cobra === false) return null;
  const ultima = vigentes(s).filter((x) => x.cobertura === 'cobro' && (x.moneda ?? s.moneda) === moneda).at(-1);
  if (ultima && Number(ultima.precio_noche) > 0) return Number(ultima.precio_noche);
  if (moneda !== s.moneda) return null;
  const base = Number(s.noches) > 0 ? Number(s.monto) / Number(s.noches) : null;
  return base != null && base > 0 ? redondear(base) : null;
}

// Todo lo que muestra la ventana al elegir noches y precio por noche (o un total propio).
//   total: lo que se cobra por la extensión · salidaNueva: el día en que sale ahora · totalReserva: el total nuevo de la reserva (cobro original + extensiones; el original NO cambia) · precioNoche: lo que sale cada noche
//   cubierta: la extensión es a $0 porque ya está cubierta (no lleva monto ni cobro)
export function cuentaExtension(s, noches, precioNoche, totalPropio = null, cubierta = false, moneda = s?.moneda) {
  const n = Math.trunc(Number(noches));
  const actual = Number(s.noches_total ?? s.noches) || 0;
  const valida = Number.isFinite(n) && n >= 1 && n <= 60 && actual + n <= 365;
  const sinCobro = s.canal_cobra === false || cubierta;
  const p = sinCobro ? 0 : precioNoche;
  const total = sinCobro ? 0 : totalPropio != null ? totalPropio : p != null ? redondear(n * p) : null;
  const yaExtendido = vigentes(s).filter((x) => (x.moneda ?? s.moneda) === moneda && x.cobertura === 'cobro').reduce((t, x) => t + Number(x.monto || 0), 0);
  return {
    valida,
    noches: valida ? n : null,
    salidaNueva: valida && s.salida ? sumarDias(String(s.salida).slice(0, 10), n) : null,
    nochesNuevas: valida && s.noches_total != null ? Number(s.noches_total) + n : null,
    total: valida ? total : null,
    totalReserva: valida && total != null ? (moneda === s.moneda ? redondear(Number(s.monto) + yaExtendido + total) : null) : null,
    precioNoche: valida && total != null ? redondear(total / n) : null
  };
}

// Texto corto de lo que sumaron las extensiones vigentes: «1 extensión (+2 noches, ARS 120.000)»; si alguna es a $0 ya cubierta o factura aparte, lo dice; y lo que falta cobrar.
export function extensionesTexto(s, plata) {
  const v = vigentes(s);
  if (!v.length) return '';
  const noches = v.filter((x) => x.tipo !== 'media_jornada').reduce((t, x) => t + Number(x.noches), 0);
  const medias = v.filter((x) => x.tipo === 'media_jornada');
  const montos = new Map();
  for (const x of v.filter((e) => e.cobertura === 'cobro')) { const moneda = x.moneda ?? s.moneda; montos.set(moneda, (montos.get(moneda) ?? 0) + Number(x.monto)); }
  const cubiertas = v.filter((x) => x.cobertura === 'cubierta').length;
  const aparte = v.filter((x) => x.cobertura === 'factura_aparte').length;
  const partes = [];
  if (noches) partes.push(`+${noches} ${noches === 1 ? 'noche' : 'noches'}`);
  if (medias.length) partes.push(`${medias.length} ${medias.length === 1 ? 'media jornada' : 'medias jornadas'}`);
  for (const [moneda, monto] of montos) if (monto > 0) partes.push(plata(monto, moneda));
  if (cubiertas) partes.push(cubiertas === 1 ? 'una a $0 ya cubierta' : `${cubiertas} a $0 ya cubiertas`);
  if (aparte) partes.push('factura aparte');
  const saldos = new Map();
  for (const x of v.filter((e) => e.cobertura === 'cobro')) { const moneda = x.moneda ?? s.moneda; saldos.set(moneda, (saldos.get(moneda) ?? 0) + Number(x.saldo || 0)); }
  if (v.every((x) => x.saldo == null) && v.every((x) => (x.moneda ?? s.moneda) === s.moneda)) saldos.set(s.moneda, Number(s.saldo_extensiones) || 0);
  const pendientes = [...saldos].filter(([, saldo]) => saldo > 0).map(([moneda, saldo]) => `falta cobrar ${plata(saldo, moneda)}`);
  return `${v.length} ${v.length === 1 ? 'extensión' : 'extensiones'} (${partes.join(', ')})${pendientes.length ? ` · ${pendientes.join(' · ')}` : ''}`;
}
