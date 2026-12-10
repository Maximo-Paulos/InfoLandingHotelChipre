// La pantalla «Reservas»: cuentas puras (sin pantalla ni red) que reparten lo que manda la base en las pestañas de arriba y arman el cartel de «qué falta llegar».
//   datos: la respuesta de recepcion_proximas → { hoy, dias, reservas (las reservas anotadas), estadias (todas las reservas con actividad o todavía alojadas) }
// El ESTADO de una reserva y el cierre del registro son cosas distintas:
//   · estado: pendiente de llegar (anotada) · en estadía (hay huéspedes adentro y nadie marcó la salida) · salió (salida efectiva tildada) · eliminada.
//   · registro de huéspedes (solo en estadía): «falta cerrar» (faltan huéspedes y nadie cerró) · completo · cerrado (cierre ADMINISTRATIVO: ya no se espera a los que faltan).
//     Cerrar el registro NO es la salida: la reserva sigue en estadía hasta que se marque «Ya salió».
import { filtrarProximas, normalizar, numeroTexto } from './proximas.js';

// Las pestañas. El dueño: lo que viene, lo que falta llegar, lo que está alojado y el historial único, duplicados y eliminadas se gestionan dentro del historial. Recepción: lo operativo (falta llegar, en estadía y próximas).
export const PESTANAS_RECEPCION = [
  { id: 'faltan', texto: 'Falta llegar' },
  { id: 'estadia', texto: 'En estadía' },
  { id: 'proximas', texto: 'Próximas' }
];
export const PESTANAS_DUENO = [...PESTANAS_RECEPCION, { id: 'historial', texto: 'Historial' }];
export const PESTANAS = PESTANAS_DUENO;
export const pestanasPara = (dueno) => (dueno ? PESTANAS_DUENO : PESTANAS_RECEPCION);

const masReciente = (x, y) => String(y.ultima ?? '').localeCompare(String(x.ultima ?? ''));
// Hoy y las próximas fechas primero; luego las salidas previas sin confirmar y finalmente las desconocidas.
const prioridadSalida = (e) => !e.salida ? 2 : e.dias_salida < 0 ? 1 : 0;
const porSalida = (x, y) => (prioridadSalida(x) - prioridadSalida(y)) || (x.salida && y.salida ? String(x.salida).localeCompare(String(y.salida)) || masReciente(x, y) : x.salida ? -1 : y.salida ? 1 : masReciente(x, y));

// Qué se le avisa a recepción de una reserva en estadía (todo por separado):
//   faltaCerrar: el registro de huéspedes está abierto (faltan huéspedes y nadie lo cerró) · registroCerrado: cierre administrativo · salidaAtrasada: la salida calculada ya pasó y nadie marcó que salieron
//   salidaDesconocida: reserva vieja sin noches ni salida conocida · salidaFuente: 'noches' | 'conocida' | null
export function indicadoresEstadia(e) {
  const hoyDias = e.salida && e.dias_salida != null ? e.dias_salida : null;
  return {
    faltaCerrar: e.registro === 'abierto',
    registroCerrado: e.registro === 'cerrado',
    salidaDesconocida: !e.salida,
    salidaFuente: e.salida_fuente ?? null,
    diasParaSalida: hoyDias
  };
}

// Mantiene cada reserva visible, pero separa las que requieren revisión y calcula habitaciones
// únicas usando solo estadías con check-in y salida prevista hoy o después. No es inventario físico.
export function clasificarEstadiasActivas(items = []) {
  const vistas = new Set();
  const unicas = items.filter((e) => {
    const id = e?.id == null ? null : String(e.id);
    if (id == null) return true;
    if (vistas.has(id)) return false;
    vistas.add(id);
    return true;
  }).filter((e) => Number(e.con_checkin) > 0 && !e.salio_en);
  const confirmadas = unicas.filter((e) => e.salida && e.dias_salida != null && Number.isFinite(Number(e.dias_salida)) && Number(e.dias_salida) >= 0);
  const porVerificar = unicas.filter((e) => !e.salida || e.dias_salida == null || !Number.isFinite(Number(e.dias_salida)) || Number(e.dias_salida) < 0);
  const habitaciones = new Set(confirmadas.map((e) => String(e.habitacion ?? '').trim()).filter(Boolean));
  return { confirmadas, porVerificar, habitacionesVigentes: habitaciones.size, totalReservas: unicas.length };
}

// Reparte las reservas en las pestañas (aplicando el buscador, si hay algo escrito):
//   proximas  → las anotadas que llegan de mañana en adelante
//   faltan    → todavía no llegó nadie: las anotadas de hoy o atrasadas que no empezaron el check-in, y las que tienen el código dado y no entró nadie (sin ingresos)
//   enEstadia → hay huéspedes adentro y nadie marcó la salida (con el indicador «falta cerrar» si el registro de huéspedes está abierto)
//   repetidas → parejas de reservas que parecen la misma (ver `repetidas`)
//   eliminadas → (solo le llega al dueño) lo eliminado en los últimos 60 días: reservas anuladas y anotadas canceladas, para restaurarlas
// El historial completo, con filtros, lo pide el dueño a la base (admin_reservas_historial): no sale de acá.
export function clasificarHub(datos, consulta = '') {
  const hoy = datos?.hoy;
  const anotadas = filtrarProximas((datos?.reservas ?? []).filter((a) => a.estado === 'anotada'), consulta);
  const estadias = filtrarProximas(datos?.estadias ?? [], consulta).map((e) => ({ ...e, dias_salida: e.salida && hoy ? diasEntre(hoy, String(e.salida).slice(0, 10)) : null }));
  const atrasadas = anotadas.filter((a) => a.dias_para < 0);
  const hoyL = anotadas.filter((a) => a.dias_para === 0);
  const sinIngresos = estadias.filter((e) => Number(e.con_checkin) === 0).sort(masReciente);
  const enEstadia = estadias.filter((e) => Number(e.con_checkin) > 0 && !e.salio_en).sort(porSalida);
  const proximas = anotadas.filter((a) => a.dias_para > 0);
  const eliminadas = filtrarProximas(datos?.eliminadas ?? [], consulta);
  const todasRepetidas = repetidas(datos);
  const repes = consulta.trim() === '' ? todasRepetidas : todasRepetidas.filter((p) => filtrarProximas([p.a, p.b], consulta).length > 0);
  return {
    faltan: { atrasadas, hoy: hoyL, sinIngresos }, enEstadia, proximas, eliminadas, repetidas: repes,
    conteo: { faltan: atrasadas.length + hoyL.length + sinIngresos.length, estadia: enEstadia.length, proximas: proximas.length, repetidas: repes.length, eliminadas: eliminadas.length }
  };
}

// El cartel de arriba, para que recepción sepa si tiene que estar atento a alguna llegada o si ya se puede quedar tranquilo. Siempre sobre TODO (no cambia con el buscador).
//   estado: 'esperando' (falta llegar alguien, hoy o de días anteriores) | 'tranquilo' (ya llegaron todas las de hoy)
//   faltan: cuántas reservas faltan llegar · hoy / atrasadas / sinIngresos: de dónde salen · faltaCerrar: cuántas en estadía tienen el registro de huéspedes por cerrar · manana: cuántas llegan mañana
//   quienes: los primeros nombres de las que faltan llegar (hasta 4), para saber a quién esperar
export function controlLlegadas(datos) {
  const c = clasificarHub(datos, '');
  const { atrasadas, hoy, sinIngresos } = c.faltan;
  const faltan = atrasadas.length + hoy.length + sinIngresos.length;
  const nombre = (x) => x.titular || `Reserva rápida · Hab. ${x.habitacion}`;
  return {
    estado: faltan > 0 ? 'esperando' : 'tranquilo',
    faltan, hoy: hoy.length, atrasadas: atrasadas.length, sinIngresos: sinIngresos.length,
    faltaCerrar: c.enEstadia.filter((e) => e.registro === 'abierto').length, manana: c.proximas.filter((a) => a.dias_para === 1).length,
    quienes: [...hoy, ...atrasadas, ...sinIngresos].slice(0, 4).map(nombre)
  };
}

// Cuántos días hay de una fecha a otra (YYYY-MM-DD): positivo si `hasta` es después de `desde`.
export const diasEntre = (desde, hasta) => Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 864e5);

// Lo que dice del registro de huéspedes una reserva en estadía: «Ingresaron los 3» · «Faltan 1 de 3 (falta cerrar)» · «Registro cerrado con 1 de 2 · por Recepción» (cierre administrativo: NO es la salida).
export const cierreTexto = (e) => {
  const con = Number(e.con_checkin) || 0;
  const esp = Number(e.esperados) || 0;
  if (e.registro === 'cerrado' || e.estado === 'cerrada') return `Registro cerrado con ${con} de ${esp}${e.cerrada_por ? ` · por ${e.cerrada_por}` : ''}`;
  if (e.registro === 'abierto' || e.estado === 'faltan') return `Ingresaron ${con} de ${esp} (falta cerrar)`;
  return con === 1 ? 'Ingresó 1 huésped' : `Ingresaron los ${con}`;
};

// ---------------------------------------------------------------- reservas repetidas
// Una reserva puede quedar cargada dos veces (por ejemplo una anotada que sigue «sin llegar» y, aparte, una reserva rápida donde el huésped ya hizo el check-in). Se sospecha por tres cosas:
//   · la HABITACIÓN: la misma;
//   · el DÍA: las fechas de las dos se pisan (la habitación está usada el mismo día). Una anotada y una reserva armada sin anotada también cuentan si llegan con hasta 2 días de diferencia;
//   · el NOMBRE: el del titular o el de quienes ya ingresaron. «Maldonado Gianfranco» y «Gianfranco Maldonado» son el mismo; «Juan Pérez» y «Juan Gómez», no.
// Nivel «alta» = habitación + día + mismo nombre; «media» = habitación + día y no hay nombre para comparar (o, entre una anotada y una armada, el nombre no coincide: el titular puede no ser quien ingresó).
// Dos reservas armadas con nombres distintos, o dos anotadas con nombres distintos, NO se sospechan: son personas distintas.
const hab = (x) => String(x ?? '').trim().toLowerCase();
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'da', 'do', 'di', 'van', 'von']);
const fichas = (nombre) => normalizar(nombre).split(' ').filter((t) => t.length >= 2 && !PARTICULAS.has(t));

// Compara dos listas de nombres (el titular y los que ingresaron): 'igual' | 'distinto' | 'sin' (alguna de las dos no tiene ningún nombre).
// Son el mismo si comparten dos palabras (en cualquier orden, sin importar tildes ni mayúsculas) o si uno solo tiene una palabra y está en el otro («Pérez» y «Juan Pérez»).
// «Sin nombre» es lo que se muestra de un huésped cargado a mano sin ningún nombre: no es un nombre, no sirve para comparar.
const hayNombre = (n) => normalizar(n) !== 'sin nombre';
export function compararNombres(nombresA = [], nombresB = []) {
  const A = nombresA.filter(hayNombre).map(fichas).filter((f) => f.length > 0);
  const B = nombresB.filter(hayNombre).map(fichas).filter((f) => f.length > 0);
  if (!A.length || !B.length) return 'sin';
  for (const fa of A) {
    for (const fb of B) {
      const comunes = fa.filter((t) => fb.includes(t)).length;
      if (comunes >= 2 || (comunes >= 1 && Math.min(fa.length, fb.length) === 1)) return 'igual';
    }
  }
  return 'distinto';
}

const desdeDia = (fecha) => diasEntre('2000-01-01', fecha);
const seTapan = (f1, n1, f2, n2) => !!f1 && !!f2 && desdeDia(f1) < desdeDia(f2) + n2 && desdeDia(f2) < desdeDia(f1) + n1;

// Todas las parejas que parecen la misma reserva, de la más segura a la menos. Cada una: { id: 'a41|e55', tipo: 'anotada-estadia' | 'estadia-estadia' | 'anotada-anotada', nivel, a, b, motivos, conservar }.
//   a y b son las reservas (con clave 'a41' = anotada 41, 'e55' = armada 55, tipo, numero, titular, nombres…) · motivos: { habitacion, dia: 'mismo' | 'cercano', nombre: 'igual' | 'distinto' | 'sin' }
//   conservar: la clave de la que se propone conservar (la que viene de una anotada, o la que tiene más huéspedes, o la más vieja); en anotada + armada se queda siempre la armada con el nombre de la anotada.
//   Las que el dueño descartó («no son la misma», datos.descartadas) no vuelven a aparecer.
export function repetidas(datos) {
  const descartadas = new Set(datos?.descartadas ?? []);
  const anotadas = (datos?.reservas ?? []).filter((a) => a.estado === 'anotada')
    .map((a) => ({ ...a, clave: `a${a.id}`, tipo: 'anotada', desde: a.fecha_ingreso, nombres: [a.titular], con: 0 }));
  const estadias = (datos?.estadias ?? [])
    .map((e) => ({ ...e, clave: `e${e.id}`, tipo: 'estadia', desde: e.llegada, nombres: [e.titular, ...(e.ingresaron ?? [])], con: Number(e.con_checkin) || 0 }));
  const todos = [...anotadas, ...estadias];
  const noches = (x) => Math.max(1, Number(x.noches) || 1);
  const pares = [];
  for (let i = 0; i < todos.length; i += 1) {
    for (let j = i + 1; j < todos.length; j += 1) {
      let x = todos[i];
      let y = todos[j];
      if (hab(x.habitacion) !== hab(y.habitacion) || !x.desde || !y.desde) continue;
      const cruzada = x.tipo !== y.tipo;
      const solapan = seTapan(x.desde, noches(x), y.desde, noches(y));
      let cerca = false;
      if (cruzada) {
        const armada = x.tipo === 'estadia' ? x : y;
        if (armada.anotada_id) continue; // esa armada ya sale de una anotada: no es la de esta
        cerca = Math.abs(diasEntre(x.desde, y.desde)) <= 2;
        if (!solapan && !cerca) continue;
      } else if (!solapan) continue;
      const nombre = compararNombres(x.nombres, y.nombres);
      if (!cruzada && nombre !== 'igual' && !(x.tipo === 'estadia' && nombre === 'sin')) continue;
      const id = [x.clave, y.clave].sort().join('|');
      const alReves = [y.clave, x.clave].join('|');
      if (descartadas.has(id) || descartadas.has(alReves)) continue;
      if (cruzada) { if (x.tipo === 'estadia') [x, y] = [y, x]; } // la anotada primero
      else if (x.id > y.id) [x, y] = [y, x]; // la más vieja primero
      let conservar = null;
      if (x.tipo === 'estadia' && y.tipo === 'estadia') conservar = x.anotada_id ? x.clave : y.anotada_id ? y.clave : y.con > x.con ? y.clave : x.clave;
      else if (x.tipo === 'anotada' && y.tipo === 'anotada') conservar = x.clave;
      pares.push({
        id, tipo: `${x.tipo}-${y.tipo}`, nivel: nombre === 'igual' ? 'alta' : 'media', a: x, b: y, conservar,
        motivos: { habitacion: true, dia: solapan ? 'mismo' : 'cercano', nombre }
      });
    }
  }
  return pares.sort((p, q) => (p.nivel === q.nivel ? 0 : p.nivel === 'alta' ? -1 : 1) || String(p.a.desde).localeCompare(String(q.a.desde)));
}

// Para cada reserva, las otras con las que parece repetida: { 'e12': [reserva, …], 'a7': […] }. Es lo que se avisa en la fila de cada una.
export function parecidas(datos) {
  const mapa = {};
  for (const p of repetidas(datos)) {
    (mapa[p.a.clave] ??= []).push(p.b);
    (mapa[p.b.clave] ??= []).push(p.a);
  }
  return mapa;
}

// Las reservas ya armadas con las que parece repetida esta anotada que espera (para preguntar «¿esta reserva ya llegó?» al abrirla), con huéspedes ingresados primero.
export function candidatasDe(a, pares = []) {
  const clave = `a${a.id}`;
  return pares
    .filter((p) => p.tipo === 'anotada-estadia' && p.a.clave === clave)
    .map((p) => p.b)
    .sort((x, y) => (Number(y.con_checkin) || 0) - (Number(x.con_checkin) || 0) || String(y.ultima ?? '').localeCompare(String(x.ultima ?? '')));
}

// Lo que se le dice a quien mira una anotada que puede ya haber llegado: «En la Hab. 202 ya hay una reserva (N.º 55) con 2 huéspedes ingresados».
export const dudaTexto = (candidatas, habitacion) => {
  const c = candidatas[0];
  const n = Number(c.con_checkin) || 0;
  const num = c.numero != null ? ` (${numeroTexto(c)})` : '';
  return n > 0
    ? `Puede que ya haya llegado: en la Hab. ${habitacion} hay una reserva${num} con ${n} ${n === 1 ? 'huésped ingresado' : 'huéspedes ingresados'}.`
    : `Puede que sea la misma: en la Hab. ${habitacion} hay otra reserva abierta${num} con el código dado.`;
};

// «Parece repetida: la N.º 55 (Maldonado) es de la misma habitación y de los mismos días.»
export const parecidaTexto = (otras, dueno = true) => {
  const nombres = otras.slice(0, 2).map((o) => `${o.numero != null ? `la ${numeroTexto(o)}` : 'otra'}${o.titular ? ` (${o.titular})` : ''}`).join(' y ');
  return `Parece repetida: ${nombres}${otras.length > 2 ? ' y más' : ''} es de la misma habitación y de días parecidos. ${dueno ? 'Mirala en «Historial → Repetidas».' : 'Avisale al dueño.'}`;
};

// Los tres motivos de una pareja, como etiquetas para mostrar: [{ texto, bien }]
export function motivosTexto(par) {
  const m = par.motivos;
  return [
    { texto: 'Misma habitación', bien: true },
    { texto: m.dia === 'mismo' ? 'Mismo día' : 'Días cercanos', bien: true },
    m.nombre === 'igual' ? { texto: 'Mismo nombre', bien: true } : m.nombre === 'sin' ? { texto: 'Sin nombre para comparar', bien: false } : { texto: 'Nombre distinto', bien: false }
  ];
}

// La pareja «anotada + reserva armada» para unificar desde el detalle de la anotada (sin pasar por la lista de repetidas): si la detección no las marca, igual se arma con lo que se sabe.
export function paraUnir(anotada, estadia) {
  const hallada = repetidas({ reservas: [{ ...anotada, estado: 'anotada' }], estadias: [{ ...estadia, anotada_id: null }] })[0];
  if (hallada) return hallada;
  return {
    id: `a${anotada.id}|e${estadia.id}`, tipo: 'anotada-estadia', nivel: 'media', conservar: null, motivos: { habitacion: true, dia: 'cercano', nombre: 'sin' },
    a: { ...anotada, clave: `a${anotada.id}`, tipo: 'anotada', desde: anotada.fecha_ingreso, nombres: [anotada.titular], con: 0 },
    b: { ...estadia, clave: `e${estadia.id}`, tipo: 'estadia', desde: estadia.llegada, nombres: [estadia.titular, ...(estadia.ingresaron ?? [])], con: Number(estadia.con_checkin) || 0 }
  };
}
