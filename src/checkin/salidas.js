// Las cuentas de la pantalla «Salidas» y de «Extender estadía»: puras (sin pantalla ni red), así se prueban con node.
//   Una salida (lo que devuelve recepcion_salidas): { id, numero, habitacion, titular, llegada, noches, salida, dias_para, ingresaron, con_checkin, esperados, monto, moneda, pago_hotel,
//   canal_cobra, noches_base, monto_base, extensiones: [{ id, noches, monto, precio_noche, medio_pago, por, creado, salida_anterior, anulada }], salio_en, salio_por }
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
  { id: 'salieron', texto: 'Ya salieron', ayuda: 'Las que ya se tildaron como salidas.' }
];

// Cuántos son (huéspedes) en una lista de salidas.
const personas = (lista) => lista.reduce((s, x) => s + (Number(x.con_checkin) || 0), 0);

// Reparte las salidas en secciones. buscar: cada palabra tiene que estar (nombre, habitación, N.º de reserva, quienes están, canal).
export function clasificarSalidas(datos, buscar = '') {
  const palabras = normalizar(buscar).split(' ').filter(Boolean);
  const coincide = (s) => !palabras.length || palabras.every((p) => normalizar([s.titular, s.habitacion, s.numero, s.canal, s.categoria, ...(s.ingresaron ?? [])].filter((x) => x != null && x !== '').join(' ')).includes(p));
  const c = { atrasadas: [], hoy: [], manana: [], pasado: [], proximas: [], salieron: [] };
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
    hoy, huespedesHoy: personas(c.hoy), atrasadas: atr, manana: c.manana.length, huespedesManana: personas(c.manana), salieronHoy: hechasHoy,
    quienes: [...c.atrasadas, ...c.hoy].map((s) => `Hab. ${s.habitacion}`)
  };
}

// Las extensiones que valen (las que el dueño no deshizo).
export const vigentes = (s) => (s?.extensiones ?? []).filter((x) => !x.anulada);

// Cuánto cobrar por noche, de arranque: lo que costó la última extensión vigente o, si no hay, la reserva (monto sin extensiones ÷ noches sin extensiones).
// null si la reserva no cobra (obra social) o no se puede calcular. Siempre se puede cambiar: el precio de la extensión puede ser otro (fin de semana vs. día de semana).
export function precioNocheSugerido(s) {
  if (!s || s.canal_cobra === false) return null;
  const ultima = vigentes(s).at(-1);
  if (ultima && Number(ultima.precio_noche) > 0) return Number(ultima.precio_noche);
  const base = Number(s.noches_base) > 0 ? Number(s.monto_base) / Number(s.noches_base) : null;
  return base != null && base > 0 ? redondear(base) : null;
}

// Todo lo que muestra la ventana al elegir noches y precio por noche (o un total propio).
//   total: lo que se cobra por la extensión · salidaNueva: el día en que sale ahora · totalReserva: el total nuevo de la reserva · precioNoche: lo que sale cada noche (con un total propio, el promedio)
export function cuentaExtension(s, noches, precioNoche, totalPropio = null) {
  const n = Math.trunc(Number(noches));
  const valida = Number.isFinite(n) && n >= 1 && n <= 60 && (Number(s.noches) || 0) + n <= 365;
  const sinCobro = s.canal_cobra === false;
  const p = sinCobro ? 0 : precioNoche;
  const total = sinCobro ? 0 : totalPropio != null ? totalPropio : p != null ? redondear(n * p) : null;
  return {
    valida,
    noches: valida ? n : null,
    salidaNueva: valida ? sumarDias(s.salida, n) : null,
    nochesNuevas: valida ? Number(s.noches) + n : null,
    total: valida ? total : null,
    totalReserva: valida && total != null ? redondear(Number(s.monto) + total) : null,
    precioNoche: valida && total != null ? redondear(total / n) : null
  };
}

// Texto corto de lo que sumaron las extensiones vigentes: «1 extensión (+2 noches, ARS 120.000)»
export function extensionesTexto(s, plata) {
  const v = vigentes(s);
  if (!v.length) return '';
  const noches = v.reduce((t, x) => t + Number(x.noches), 0);
  const monto = v.reduce((t, x) => t + Number(x.monto), 0);
  const cobro = s.canal_cobra === false ? '' : `, ${plata(monto, s.moneda)}`;
  return `${v.length} ${v.length === 1 ? 'extensión' : 'extensiones'} (+${noches} ${noches === 1 ? 'noche' : 'noches'}${cobro})`;
}
