// Salidas y extensión de reservas: cuándo sale cada reserva (llegada + noches), «atrasadas», extender con un precio por noche distinto (suma noches y monto al total),
// deshacer una extensión (solo el dueño), tildar que ya salieron, y que recepción solo ve y toca lo de sus días.
//   node scripts/test-salidas.mjs
// Usa la base de prueba en memoria con schema.sql + checkin.sql + estadias.sql y llama a las funciones como lo hace la guía (rol "anon").
// La parte 9 arma una base como la publicada hoy (scripts/fixtures/estadias-v10.sql), con reservas ya cargadas, y le aplica el archivo nuevo dos veces.
import fs from 'node:fs';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };

const back = await iniciarBackend({ puerto: 54421, estadias: true });
await back.sql(`update private.checkin_config set activo = true, usos_max = 20, dias_recepcion = 5 where id = 1`);
await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
let ipN = 1;
const llamar = (n, a) => back.llamar(n, a, `203.0.113.${(ipN++ % 250) + 1}`);
const rec = (await llamar('sesion_entrar', { p_clave: CLAVE_RECEPCION })).token;
const dueno = (await llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
const AR = (n = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(Date.now() + n * 864e5));
const hoy = AR();
const dia = (x) => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x).slice(0, 10));
const idDe = async (tipo, nombre) => (await back.sql(`select id from private.catalogo where tipo = $1 and nombre = $2`, [tipo, nombre]))[0].id;
const DIRECTO = await idDe('canal', 'Directo');
const DOBLE = await idDe('categoria', 'Doble');
const EFECTIVO = (await back.sql(`select id from private.medios_pago where nombre = 'Efectivo'`))[0].id;
const TRANSFER = (await back.sql(`select id from private.medios_pago where nombre = 'Transferencia'`))[0].id;
const n = async (sql, p = []) => (await back.sql(sql, p))[0].n;
const num = (x) => Number(x);

const anotar = (extra = {}) => llamar('admin_anotada_guardar', {
  p_clave: dueno, p_id: null, p_titular: 'Titular', p_ingreso: hoy, p_habitacion: '202', p_noches: 2, p_categoria: DOBLE, p_canal: DIRECTO, p_huespedes: 1,
  p_efectivo: 100000, p_transferencia: null, p_usd: null, p_sena: 0, p_fecha_sena: null, p_nota: null, ...extra
});
// Una reserva armada con un huésped adentro: llegó `ingreso`, se queda `noches`. Devuelve el id de la reserva.
let habN = 300;
const estadia = async ({ ingreso = hoy, noches = 2, precio = 100000, sena = 0, canal = DIRECTO, titular = 'Titular', huespedes = [{ nombre: 'Ana', apellido: 'Gómez' }] } = {}) => {
  habN += 1;
  const a = await anotar({ p_titular: titular, p_habitacion: String(habN), p_ingreso: ingreso, p_noches: noches, p_efectivo: precio, p_sena: sena, p_fecha_sena: sena ? AR(-3) : null, p_canal: canal, p_huespedes: huespedes.length });
  const r = await llamar('admin_checkin_manual_anotada', { p_clave: dueno, p_anotada: a.id, p_huespedes: huespedes, p_forma: 'efectivo', p_medio_pago: null });
  if (!r.ok) throw new Error(`no se pudo armar la reserva: ${JSON.stringify(r)}`);
  return { id: r.estadia, anotada: a.id, hab: String(habN), numero: r.numero };
};
const salidas = async (quien = dueno) => (await llamar('recepcion_salidas', { p_clave: quien }));
const de = async (id, quien = dueno) => (await salidas(quien)).salidas?.find((s) => s.id === id);
const extender = (id, noches, monto, extra = {}, quien = rec) => llamar('recepcion_estadia_extender', { p_clave: quien, p_id: id, p_noches: noches, p_monto: monto, p_medio_pago: null, p_nota: null, ...extra });
const fila = async (id) => (await back.sql(`select noches, monto, pago_hotel, moneda, medio_pago_id, salio_en, salio_por from private.estadias where id = $1`, [id]))[0];

console.log('\n== 1. Cuándo sale cada reserva (llegada + noches)');
const hoyS = await estadia({ ingreso: AR(-2), noches: 2, titular: 'Sale hoy' });
const mananaS = await estadia({ ingreso: AR(-1), noches: 2, titular: 'Sale mañana' });
const pasadoS = await estadia({ ingreso: hoy, noches: 2, titular: 'Sale pasado' });
const atrasada = await estadia({ ingreso: AR(-4), noches: 2, titular: 'Atrasada' });
const lejana = await estadia({ ingreso: AR(-10), noches: 2, titular: 'Salió hace 8 días' });
const larga = await estadia({ ingreso: hoy, noches: 20, titular: 'Se queda 20 noches' });
let rs = await salidas(rec);
ok(rs.ok === true && rs.hoy === hoy && rs.limitada === true && rs.dias === 5, 'recepción pide las salidas: ve solo los días que fija el dueño (5)');
const porId = (lista, id) => lista.find((s) => s.id === id);
const sHoy = porId(rs.salidas, hoyS.id);
ok(sHoy && dia(sHoy.llegada) === AR(-2) && dia(sHoy.salida) === hoy && sHoy.dias_para === 0 && sHoy.noches === 2, 'una reserva que llegó hace 2 días y se queda 2 noches sale HOY');
ok(porId(rs.salidas, mananaS.id)?.dias_para === 1, 'la que llegó ayer por 2 noches sale mañana');
ok(porId(rs.salidas, pasadoS.id)?.dias_para === 2, 'la que llegó hoy por 2 noches sale pasado mañana');
ok(porId(rs.salidas, atrasada.id)?.dias_para === -2, 'la que tenía que salir hace 2 días y nadie tildó figura como atrasada (-2)');
ok(!porId(rs.salidas, lejana.id) && !porId(rs.salidas, larga.id), 'lo que salió hace 8 días y lo que sale dentro de 20 no se ven (fuera de los 5 días)');
ok(JSON.stringify(rs.salidas.map((s) => s.id).filter((id) => [hoyS.id, mananaS.id, pasadoS.id, atrasada.id].includes(id))) === JSON.stringify([atrasada.id, hoyS.id, mananaS.id, pasadoS.id]), 'vienen ordenadas: atrasada, hoy, mañana, pasado');
const rd = await salidas(dueno);
ok(rd.limitada === false && porId(rd.salidas, lejana.id)?.dias_para === -8 && porId(rd.salidas, larga.id)?.dias_para === 20, 'el dueño ve más lejos (60 días): también la de hace 8 días y la de dentro de 20');
ok(sHoy.titular === 'Sale hoy' && JSON.stringify(sHoy.ingresaron) === '["Ana Gómez"]' && sHoy.con_checkin === 1 && sHoy.habitacion === hoyS.hab && sHoy.numero === hoyS.numero, 'cada una trae su titular, su habitación, su número y quiénes están');
ok(num(sHoy.monto) === 100000 && sHoy.moneda === 'ARS' && num(sHoy.noches_base) === 2 && num(sHoy.monto_base) === 100000 && sHoy.extensiones.length === 0 && sHoy.salio_en === null, 'trae lo cobrado, y sin extensiones ni «salió»');

console.log('\n== 2. Qué reservas no figuran');
const sinGente = await llamar('recepcion_reserva_nueva', { p_clave: rec, p_habitacion: '399', p_monto: 50000, p_moneda: 'ARS', p_medio_pago: EFECTIVO, p_fecha: hoy, p_pago_hotel: 50000, p_fecha_sena: null, p_noches: 1, p_canal: DIRECTO, p_categoria: DOBLE, p_huespedes: 1 });
const anulada = await estadia({ ingreso: AR(-2), noches: 2, titular: 'Anulada' });
await llamar('admin_reserva_anular', { p_clave: dueno, p_id: anulada.id, p_anular: true });
const sinNoches = await estadia({ ingreso: AR(-2), noches: 2, titular: 'Sin noches' });
await back.sql(`update private.estadias set noches = null where id = $1`, [sinNoches.id]);
rs = await salidas(dueno);
ok(!porId(rs.salidas, sinGente.id), 'una reserva a la que todavía no entró nadie no tiene salidas');
ok(!porId(rs.salidas, anulada.id), 'una reserva eliminada tampoco');
await back.sql(`update private.checkins set quitado_en = null, quitado_por = null where estadia_id = $1`, [anulada.id]); // aunque sus huéspedes volvieran a figurar, la reserva eliminada no sale
ok(!porId((await salidas(dueno)).salidas, anulada.id), '(ni siquiera si sus huéspedes figuraran de nuevo: lo que cuenta es que la reserva está eliminada)');
ok(!porId(rs.salidas, sinNoches.id), 'ni una reserva vieja sin las noches cargadas (no se puede calcular cuándo sale)');
await llamar('admin_huesped_quitar', { p_clave: dueno, p_id: (await back.sql(`select id from private.checkins where estadia_id = $1`, [hoyS.id]))[0].id, p_quitar: true });
ok(!porId((await salidas(dueno)).salidas, hoyS.id), 'ni una reserva a la que le quitaron a todos los huéspedes');
await llamar('admin_huesped_quitar', { p_clave: dueno, p_id: (await back.sql(`select id from private.checkins where estadia_id = $1`, [hoyS.id]))[0].id, p_quitar: false });
ok(!!porId((await salidas(dueno)).salidas, hoyS.id), 'al restaurar al huésped, vuelve');
ok((await llamar('recepcion_salidas', { p_clave: 'mala' })).ok === false && (await llamar('recepcion_salidas', { p_clave: '' })).ok === false, 'sin clave o con una mala no se ve nada');

console.log('\n== 3. Extender una estadía con un precio por noche distinto');
// La reserva de hoy: 2 noches a 50.000 la noche (100.000). Se extiende 1 noche a 60.000 (día de semana más caro, por ejemplo).
const antes = await fila(hoyS.id);
let r = await extender(hoyS.id, 1, 60000, { p_nota: 'Se quedó una noche más' });
ok(r.ok === true && r.noches === 3 && dia(r.salida) === AR(1) && num(r.monto) === 160000 && r.moneda === 'ARS' && r.id > 0, `extiende 1 noche a 60.000: ahora 3 noches, sale mañana y el total es 160.000 (${JSON.stringify(r)})`);
let d = await fila(hoyS.id);
ok(d.noches === 3 && num(d.monto) === 160000 && num(d.pago_hotel) === 160000 && d.moneda === 'ARS', 'la reserva guarda las noches y el total nuevos, y lo pagado en el hotel sube igual');
ok(num(antes.monto) === 100000 && antes.noches === 2, '(antes tenía 2 noches y 100.000)');
let s = await de(hoyS.id);
ok(s.dias_para === 1 && s.noches === 3 && num(s.noches_base) === 2 && num(s.monto_base) === 100000 && num(s.monto) === 160000, 'en Salidas pasa a salir mañana; la reserva base sigue siendo 2 noches y 100.000');
ok(s.extensiones.length === 1 && s.extensiones[0].noches === 1 && num(s.extensiones[0].monto) === 60000 && num(s.extensiones[0].precio_noche) === 60000 && dia(s.extensiones[0].salida_anterior) === hoy && s.extensiones[0].nota === 'Se quedó una noche más' && s.extensiones[0].por && s.extensiones[0].anulada === false, 'la extensión queda anotada aparte: 1 noche, 60.000 (60.000 por noche, distinto de los 50.000 de antes), salía hoy, con nota y quién la hizo');
const medioReserva = (await back.sql(`select m.nombre from private.estadias e join private.medios_pago m on m.id = e.medio_pago_id where e.id = $1`, [hoyS.id]))[0].nombre;
ok(s.extensiones[0].medio_pago === medioReserva && s.extensiones[0].medio_pago === s.medio_pago, `con el medio de pago de la reserva si no se elige otro (${medioReserva})`);
ok((await n(`select count(*)::int n from private.checkin_auditoria where accion = 'reserva_extender'`)) === 1, 'queda en el registro de movimientos');
// Dos noches más, pagadas por transferencia a otro precio por noche (el total de la extensión no es noches × un número redondo)
r = await extender(hoyS.id, 2, 135000, { p_medio_pago: TRANSFER }, dueno);
ok(r.ok === true && r.noches === 5 && dia(r.salida) === AR(3) && num(r.monto) === 295000, 'el dueño también puede: otras 2 noches a 135.000 (67.500 por noche): 5 noches, sale en 3 días, total 295.000');
s = await de(hoyS.id);
ok(s.extensiones.length === 2 && num(s.extensiones[1].precio_noche) === 67500 && s.extensiones[1].medio_pago === 'Transferencia' && num(s.monto_base) === 100000 && s.noches_base === 2, 'dos extensiones, cada una con su precio por noche y su medio de pago');
const hub = await llamar('recepcion_proximas', { p_clave: dueno });
ok(hub.estadias.find((x) => x.id === hoyS.id).noches === 5 && hub.reservas.find((x) => x.estadia_id === hoyS.anotada)?.noches === 5, 'las otras pantallas (Reservas) ven las 5 noches, también la reserva anotada de la que salió');

console.log('\n== 4. La seña no se toca: lo cobrado de la extensión se paga en el hotel');
const conSena = await estadia({ ingreso: hoy, noches: 2, precio: 100000, sena: 20000, titular: 'Con seña' });
let c0 = await fila(conSena.id);
ok(num(c0.monto) === 100000 && num(c0.pago_hotel) === 80000, '(la reserva con seña: total 100.000, 80.000 en el hotel y 20.000 de seña)');
r = await extender(conSena.id, 1, 50000);
const c1 = await fila(conSena.id);
ok(r.ok && num(c1.monto) === 150000 && num(c1.pago_hotel) === 130000 && num(c1.monto) - num(c1.pago_hotel) === 20000, 'tras extender 1 noche a 50.000: total 150.000, 130.000 en el hotel y la seña sigue en 20.000');

console.log('\n== 5. Reglas: qué se rechaza');
const e5 = await estadia({ ingreso: hoy, noches: 2, titular: 'Reglas' });
const mal = async (args, campo, texto) => {
  const x = await extender(e5.id, ...args);
  ok(x.ok === false && x.error === 'datos_invalidos' && (!campo || x.campos?.includes(campo)), `${texto} → se rechaza${campo ? ` (campo ${campo})` : ''}`);
};
await mal([0, 50000], 'noches', 'extender 0 noches');
await mal([-1, 50000], 'noches', 'extender -1 noches');
await mal([61, 50000], 'noches', 'extender 61 noches de una vez');
await mal([null, 50000], 'noches', 'sin decir cuántas noches');
await mal([1, -5], 'monto', 'un monto negativo');
await mal([1, null], 'monto', 'sin monto');
await mal([1, 1e12], 'monto', 'un monto enorme');
await mal([1, 50000, { p_medio_pago: 99999 }], 'medio_pago', 'un medio de pago que no existe');
await mal([1, 50000, { p_nota: 'a\u0007b' }], 'nota', 'una nota con caracteres raros');
await mal([1, 50000, { p_nota: 'x'.repeat(201) }], 'nota', 'una nota de más de 200 letras');
await back.sql(`update private.estadias set noches = 364 where id = $1`, [e5.id]);
await mal([2, 50000], 'noches', 'pasarse de 365 noches en total');
await back.sql(`update private.estadias set noches = 2 where id = $1`, [e5.id]);
r = await extender(e5.id, 1, 0);
ok(r.ok === true && num(r.monto) === 100000, 'una extensión sin cargo (monto 0, de cortesía) se puede');
ok((await extender(999999, 1, 1)).error === 'no_existe', 'una reserva que no existe');
ok((await extender(anulada.id, 1, 1)).error === 'reserva_anulada', 'una reserva eliminada');
ok((await extender(sinGente.id, 1, 1)).error === 'sin_huespedes', 'una reserva a la que todavía no entró nadie');
ok((await extender(sinNoches.id, 1, 1)).error === 'sin_noches', 'una reserva vieja sin las noches cargadas (hay que corregirla primero)');
ok((await extender(lejana.id, 1, 1)).error === 'reserva_vencida', 'recepción no extiende lo que salió hace más de 5 días');
ok((await extender(lejana.id, 1, 1, {}, dueno)).ok === true, 'pero el dueño sí (corrige un olvido)');
ok((await extender(e5.id, 1, 1, {}, 'clave-mala')).ok === false && (await extender(e5.id, 1, 1, {}, '')).ok === false, 'sin clave o con una mala, no');
const e5antes = await fila(e5.id);
await extender(e5.id, 1, -1);
ok(JSON.stringify(await fila(e5.id)) === JSON.stringify(e5antes), 'y un rechazo no cambia nada de la reserva');

console.log('\n== 6. Un canal que no cobra (obra social) y una reserva en dólares');
const obra = (await back.sql(`select id from private.catalogo where tipo = 'canal' and not cobra limit 1`))[0];
if (obra) {
  const eo = await estadia({ ingreso: hoy, noches: 2, canal: obra.id, titular: 'Obra social' });
  r = await extender(eo.id, 2, 99999);
  const fo = await fila(eo.id);
  ok(r.ok === true && fo.noches === 4 && num(fo.monto) === 0, 'en obra social se suman las noches pero el monto queda en 0 aunque se mande otro (se factura aparte)');
}
const usd = await llamar('recepcion_reserva_nueva', { p_clave: rec, p_habitacion: '388', p_monto: 120, p_moneda: 'USD', p_medio_pago: EFECTIVO, p_fecha: hoy, p_pago_hotel: 120, p_fecha_sena: null, p_noches: 2, p_canal: DIRECTO, p_categoria: DOBLE, p_huespedes: 1 });
await llamar('admin_checkin_manual', { p_clave: dueno, p_estadia: usd.id, p_huespedes: [{ nombre: 'Dólar' }] });
r = await extender(usd.id, 1, 70);
ok(r.ok === true && r.moneda === 'USD' && num(r.monto) === 190 && num((await fila(usd.id)).monto) === 190, 'una reserva en dólares se extiende en dólares (120 + 70 = 190)');

console.log('\n== 7. Deshacer una extensión: solo el dueño; nada se borra');
const e7 = await estadia({ ingreso: hoy, noches: 2, titular: 'Deshacer' });
await extender(e7.id, 1, 60000);
await extender(e7.id, 2, 100000);
let ext = (await back.sql(`select id, noches, monto from private.estadia_extensiones where estadia_id = $1 order by id`, [e7.id]));
ok(ext.length === 2 && (await fila(e7.id)).noches === 5 && num((await fila(e7.id)).monto) === 260000, '(la reserva queda en 5 noches y 260.000)');
ok((await llamar('admin_extension_anular', { p_clave: rec, p_id: ext[0].id, p_anular: true })).ok === false, 'recepción NO puede deshacer una extensión');
ok((await fila(e7.id)).noches === 5, '…y no cambia nada');
r = await llamar('admin_extension_anular', { p_clave: dueno, p_id: ext[0].id, p_anular: true });
d = await fila(e7.id);
ok(r.ok === true && d.noches === 4 && num(d.monto) === 200000 && num(d.pago_hotel) === 200000, 'el dueño deshace la de 1 noche y 60.000: la reserva vuelve a 4 noches y 200.000');
s = await de(e7.id);
ok(s.extensiones.length === 2 && s.extensiones[0].anulada === true && s.extensiones[0].anulada_por && s.extensiones[1].anulada === false && s.noches_base === 2 && num(s.monto_base) === 100000, 'la extensión deshecha sigue a la vista, marcada, con quién la deshizo; la base no cuenta la deshecha');
ok((await llamar('admin_extension_anular', { p_clave: dueno, p_id: ext[0].id, p_anular: true })).ok === true && (await fila(e7.id)).noches === 4, 'deshacerla dos veces no resta dos veces');
r = await llamar('admin_extension_anular', { p_clave: dueno, p_id: ext[0].id, p_anular: false });
ok(r.ok === true && (await fila(e7.id)).noches === 5 && num((await fila(e7.id)).monto) === 260000, 'y se puede volver a poner (5 noches y 260.000)');
ok((await llamar('admin_extension_anular', { p_clave: dueno, p_id: ext[0].id, p_anular: false })).ok === true && (await fila(e7.id)).noches === 5, 'volver a ponerla dos veces tampoco suma dos veces');
ok((await n(`select count(*)::int n from private.estadia_extensiones where estadia_id = $1`, [e7.id])) === 2, 'nada se borró: las dos extensiones siguen en la base');
ok((await n(`select count(*)::int n from private.checkin_auditoria where accion in ('extension_anular', 'extension_restaurar')`)) === 2, 'quedan en el registro de movimientos (deshacer y volver a poner)');
await back.sql(`update private.estadias set noches = 2, monto = 100000, pago_hotel = 100000 where id = $1`, [e7.id]);
r = await llamar('admin_extension_anular', { p_clave: dueno, p_id: ext[1].id, p_anular: true });
ok(r.ok === false && r.error === 'no_se_puede_deshacer', 'si la reserva se corrigió a mano y ya no alcanza para restarle la extensión, no la deja en negativo');
ok((await llamar('admin_extension_anular', { p_clave: dueno, p_id: 999999, p_anular: true })).error === 'no_existe', 'una extensión que no existe');

console.log('\n== 8. «Ya salió»');
const e8 = await estadia({ ingreso: AR(-2), noches: 2, titular: 'Se va' });
r = await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: e8.id, p_salio: true });
d = await fila(e8.id);
ok(r.ok === true && d.salio_en && d.salio_por, 'recepción tilda que salió: queda cuándo y quién');
s = await de(e8.id);
ok(s.salio_en && s.salio_por === d.salio_por && s.dias_para === 0, 'Salidas lo muestra salido (y sigue en la lista de hoy)');
ok((await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: e8.id, p_salio: true })).ok === true && (await n(`select count(*)::int n from private.checkin_auditoria where accion = 'salida_marcar'`)) === 1, 'tildarlo dos veces no repite el movimiento');
ok((await extender(e8.id, 1, 1)).error === 'ya_salio', 'una reserva que ya salió no se extiende (hay que destildarla primero)');
r = await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: e8.id, p_salio: false });
ok(r.ok === true && (await fila(e8.id)).salio_en === null && (await de(e8.id)).salio_en === null, 'se puede destildar (por si se tildó por error)');
ok((await extender(e8.id, 1, 50000)).ok === true, 'y entonces sí se puede extender');
ok((await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: lejana.id, p_salio: true })).error === 'reserva_vencida', 'recepción no tilda lo que salió hace más de 5 días');
ok((await llamar('recepcion_salida_marcar', { p_clave: dueno, p_id: lejana.id, p_salio: true })).ok === true, 'el dueño sí');
ok((await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: anulada.id, p_salio: true })).error === 'reserva_anulada' && (await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: 999999, p_salio: true })).error === 'no_existe', 'una eliminada o inexistente no');
ok((await llamar('recepcion_salida_marcar', { p_clave: 'mala', p_id: e8.id, p_salio: true })).ok === false, 'sin clave, no');

console.log('\n== 9. Otras pantallas y estadísticas ven las noches y el total nuevos');
const est = await llamar('admin_estadisticas', { p_clave: dueno });
const rEst = est.reservas.find((x) => x.id === hoyS.id);
ok(rEst && rEst.noches === 5 && num(rEst.monto) === 295000, 'las estadísticas y la caja traen las 5 noches y 295.000');
const hu = await llamar('admin_huespedes', { p_clave: dueno, p_buscar: 'Gómez' });
ok(hu.huespedes.find((x) => x.estadia_id === hoyS.id)?.estadia.noches === 5, 'Huéspedes ve las 5 noches de la reserva');

console.log('\n== 10. Desde la base publicada hoy: aplicar el archivo nuevo (dos veces) no cambia nada de lo que ya hay');
const viejo = await iniciarBackend({ puerto: 54422, estadias: false });
await viejo.exec(fs.readFileSync(new URL('./fixtures/estadias-v10.sql', import.meta.url), 'utf8')); // el estadias.sql que hoy está en producción
await viejo.sql(`update private.checkin_config set activo = true, dias_recepcion = 5 where id = 1`);
const vl = (nom, a, ip) => viejo.llamar(nom, a, ip);
const vdueno = (await vl('sesion_entrar', { p_clave: CLAVE_ADMIN }, '198.51.100.1')).token;
const va = await vl('admin_anotada_guardar', { p_clave: vdueno, p_id: null, p_titular: 'De antes', p_ingreso: AR(-1), p_habitacion: '501', p_noches: 3, p_categoria: DOBLE, p_canal: DIRECTO, p_huespedes: 1, p_efectivo: 90000, p_transferencia: null, p_usd: null, p_sena: 10000, p_fecha_sena: AR(-5), p_nota: null }, '198.51.100.2');
const vr = await vl('admin_checkin_manual_anotada', { p_clave: vdueno, p_anotada: va.id, p_huespedes: [{ nombre: 'Viejo' }], p_forma: 'efectivo', p_medio_pago: null }, '198.51.100.3');
const foto = async (b) => (await b.sql(`select (select count(*)::int from private.estadias) as e, (select count(*)::int from private.checkins) as k, (select count(*)::int from private.reservas_anotadas) as a,
  (select md5(string_agg(concat_ws('|', id, noches, monto, pago_hotel, habitacion, numero), ',' order by id)) from private.estadias) as h`))[0];
const f0 = await foto(viejo);
ok(vr.ok === true && f0.e === 1, 'una base como la publicada hoy, con una reserva cargada');
const sqlNuevo = fs.readFileSync(new URL('../supabase/estadias.sql', import.meta.url), 'utf8');
await viejo.exec(sqlNuevo);
await viejo.exec(sqlNuevo);
ok(JSON.stringify(await foto(viejo)) === JSON.stringify(f0), 'aplicar el archivo nuevo dos veces no cambia ninguna reserva (mismos datos, noches y montos)');
const vs = (await vl('recepcion_salidas', { p_clave: vdueno }, '198.51.100.4'));
ok(vs.ok === true && vs.salidas.length === 1 && vs.salidas[0].dias_para === 2 && vs.salidas[0].salio_en === null && vs.salidas[0].extensiones.length === 0, 'la reserva de antes ya aparece en Salidas (llegó ayer, 3 noches: sale en 2 días)');
const vx = await vl('recepcion_estadia_extender', { p_clave: vdueno, p_id: vr.estadia, p_noches: 1, p_monto: 40000, p_medio_pago: null, p_nota: null }, '198.51.100.5');
ok(vx.ok === true && vx.noches === 4 && num(vx.monto) === 130000, 'y se puede extender sobre la base migrada (4 noches, 130.000)');
ok(num((await viejo.sql(`select pago_hotel from private.estadias where id = $1`, [vr.estadia]))[0].pago_hotel) === 120000, 'con la seña de 10.000 intacta (pagado en el hotel: 120.000)');
await viejo.cerrar();

await back.cerrar();
if (fallas) { console.log(`\n${fallas} FALLA(S)`); process.exit(1); }
console.log('\nTodo bien.');
