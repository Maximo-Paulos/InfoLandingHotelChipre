// Las cuentas de la pantalla «Salidas» y de «Extender estadía»: puras (sin pantalla ni red), así se prueban con node.
//   Una salida (lo que devuelve recepcion_salidas): { id, numero, habitacion, titular, llegada, noches (las de la reserva), noches_extra (de las extensiones vigentes), noches_total, salida, salida_fuente,
//   dias_para, ingresaron, con_checkin, esperados, monto + pago_hotel (el cobro ORIGINAL: las extensiones no lo tocan), monto_extensiones / cobrado_extensiones / saldo_extensiones, canal_cobra,
//   extensiones: [{ id, noches, monto, cobertura, precio_noche, estado_cobro, cobrado, saldo, cobros: [{ id, monto, medio_pago, cobrado_en, por, anulado }], salida_anterior, anulada }], salio_en, salio_por }
//   y, aparte, las que no tienen salida conocida (`sin_fecha`: reservas viejas sin noches).
import { sumarDias } from '../admin/estadisticas.js';
import { normalizar } from './proximas.js';

export const redondear = (n) => Math.round(n * 100) / 100;

// Las pestañas/secciones, en el orden en que se ven. «Atrasadas»: tenían que salir antes de hoy y nadie tildó que salieron.
export const SECCIONES = [
  { id: 'atrasadas', texto: 'Atrasadas', ayuda: 'Tenían que salir antes de hoy y nadie marcó que salieron. Si se quedan más noches, extendé la estadía; si ya se fueron, marcá «Ya salió».' },
  { id: 'hoy', texto: 'Hoy', ayuda: 'Salen hoy. Cuando dejen la habitación, tocá «Ya salió». Si se quedan, tocá «Extender».' },
  { id: 'manana', texto: 'Mañana', ayuda: 'Salen mañana.' },
  { id: 'pasado', texto: 'Pasado mañana', ayuda: 'Salen pasado mañana.' },
  { id: 'proximas', texto: 'Más adelante', ayuda: 'Salen dentro de 3 días o más.' },
  { id: 'sinfecha', texto: 'Sin fecha de salida', ayuda: 'Reservas viejas sin las noches cargadas: no se puede calcular cuándo salen (no se inventa). El dueño puede completar el dato que conozca.' },
  { id: 'salieron', texto: 'Ya salieron', ayuda: 'Las que ya se tildaron como salidas.' }
];

// Cuántos son (huéspedes) en una lista de salidas.
const personas = (lista) => lista.reduce((s, x) => s + (Number(x.con_checkin) || 0), 0);

// Reparte las salidas en secciones. buscar: cada palabra tiene que estar (nombre, habitación, N.º de reserva, quienes están, canal).
export function clasificarSalidas(datos, buscar = '') {
  const palabras = normalizar(buscar).split(' ').filter(Boolean);
  const coincide = (s) => !palabras.length || palabras.every((p) => normalizar([s.titular, s.habitacion, s.numero, s.canal, s.categoria, ...(s.ingresaron ?? [])].filter((x) => x != null && x !== '').join(' ')).includes(p));
  const c = { atrasadas: [], hoy: [], manana: [], pasado: [], proximas: [], sinfecha: [], salieron: [] };
  for (const s of datos?.sin_fecha ?? []) if (coincide(s) && !s.salio_en) c.sinfecha.push(s);
  for (const s of datos?.salidas ?? []) {
    if (!coincide(s)) continue;
    if (s.salio_en) c.salieron.push(s);
    else if (s.dias_para < 0) c.atrasadas.push(s);
    else if (s.dias_para === 0) c.hoy.push(s);
    else if (s.dias_para === 1) c.manana.push(s);
    else if (s.dias_para === 2) c.pasado.push(s);
    else c.proximas.push(s);
  }
  c.atrasadas.sort((a, b) => a.dias_para - b.dias_para || a.id - b.id);
  c.salieron.sort((a, b) => String(b.salio_en).localeCompare(String(a.salio_en)));
  const conteo = Object.fromEntries(SECCIONES.map((x) => [x.id, c[x.id].length]));
  return { ...c, conteo };
}

// El cartel de arriba: qué falta salir hoy y si hay atrasadas. estado: 'atrasadas' | 'hoy' | 'tranquilo'
export function resumenSalidas(datos) {
  const c = clasificarSalidas(datos);
  const hoy = c.hoy.length;
  const atr = c.atrasadas.length;
  const hechasHoy = c.salieron.filter((s) => s.dias_para <= 0).length;
  return {
    estado: atr ? 'atrasadas' : hoy ? 'hoy' : 'tranquilo',
    hoy, huespedesHoy: personas(c.hoy), atrasadas: atr, manana: c.manana.length, huespedesManana: personas(c.manana), salieronHoy: hechasHoy, sinFecha: c.sinfecha.length,
    quienes: [...c.atrasadas, ...c.hoy].map((s) => `Hab. ${s.habitacion}`)
  };
}

// Las extensiones que valen (las que el dueño no deshizo).
export const vigentes = (s) => (s?.extensiones ?? []).filter((x) => !x.anulada);

// Cuánto cobrar por noche, de arranque: lo que costó la última extensión vigente que se cobra o, si no hay, la reserva ORIGINAL (su monto ÷ sus noches). null si la reserva no cobra (obra social), no
// tiene noches o no se puede calcular. Siempre se puede cambiar: el precio de la extensión puede ser otro (fin de semana vs. día de semana).
export function precioNocheSugerido(s) {
  if (!s || s.canal_cobra === false) return null;
  const ultima = vigentes(s).filter((x) => x.cobertura === 'cobro').at(-1);
  if (ultima && Number(ultima.precio_noche) > 0) return Number(ultima.precio_noche);
  const base = Number(s.noches) > 0 ? Number(s.monto) / Number(s.noches) : null;
  return base != null && base > 0 ? redondear(base) : null;
}

// Todo lo que muestra la ventana al elegir noches y precio por noche (o un total propio).
//   total: lo que se cobra por la extensión · salidaNueva: el día en que sale ahora · totalReserva: el total nuevo de la reserva (cobro original + extensiones; el original NO cambia) · precioNoche: lo que sale cada noche
//   cubierta: la extensión es a $0 porque ya está cubierta (no lleva monto ni cobro)
export function cuentaExtension(s, noches, precioNoche, totalPropio = null, cubierta = false) {
  const n = Math.trunc(Number(noches));
  const actual = Number(s.noches_total ?? s.noches) || 0;
  const valida = Number.isFinite(n) && n >= 1 && n <= 60 && actual + n <= 365;
  const sinCobro = s.canal_cobra === false || cubierta;
  const p = sinCobro ? 0 : precioNoche;
  const total = sinCobro ? 0 : totalPropio != null ? totalPropio : p != null ? redondear(n * p) : null;
  const yaExtendido = Number(s.monto_extensiones) || 0;
  return {
    valida,
    noches: valida ? n : null,
    salidaNueva: valida && s.salida ? sumarDias(String(s.salida).slice(0, 10), n) : null,
    nochesNuevas: valida && s.noches_total != null ? Number(s.noches_total) + n : null,
    total: valida ? total : null,
    totalReserva: valida && total != null ? redondear(Number(s.monto) + yaExtendido + total) : null,
    precioNoche: valida && total != null ? redondear(total / n) : null
  };
}

// Texto corto de lo que sumaron las extensiones vigentes: «1 extensión (+2 noches, ARS 120.000)»; si alguna es a $0 ya cubierta o factura aparte, lo dice; y lo que falta cobrar.
export function extensionesTexto(s, plata) {
  const v = vigentes(s);
  if (!v.length) return '';
  const noches = v.reduce((t, x) => t + Number(x.noches), 0);
  const monto = v.filter((x) => x.cobertura === 'cobro').reduce((t, x) => t + Number(x.monto), 0);
  const cubiertas = v.filter((x) => x.cobertura === 'cubierta').length;
  const aparte = v.filter((x) => x.cobertura === 'factura_aparte').length;
  const partes = [`+${noches} ${noches === 1 ? 'noche' : 'noches'}`];
  if (monto > 0) partes.push(plata(monto, s.moneda));
  if (cubiertas) partes.push(cubiertas === 1 ? 'una a $0 ya cubierta' : `${cubiertas} a $0 ya cubiertas`);
  if (aparte) partes.push('factura aparte');
  const saldo = Number(s.saldo_extensiones) || 0;
  return `${v.length} ${v.length === 1 ? 'extensión' : 'extensiones'} (${partes.join(', ')})${saldo > 0 ? ` · falta cobrar ${plata(saldo, s.moneda)}` : ''}`;
}
