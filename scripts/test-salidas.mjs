// Salidas y extensión de reservas: cuándo sale cada reserva (llegada + noches), «atrasadas», extender con un precio por noche distinto (suma noches; la plata de la extensión es de la
// extensión, con sus propios cobros, y el pago ORIGINAL de la reserva no se toca), deshacer una extensión (solo el dueño), tildar que ya salieron, y que recepción solo ve y toca lo de sus días.
//   node scripts/test-salidas.mjs
// Usa la base de prueba en memoria con schema.sql + checkin.sql + estadias.sql y llama a las funciones como lo hace la guía (rol "anon").
// La parte 9 arma una base como la publicada hoy (scripts/fixtures/estadias-v10.sql), con reservas ya cargadas, y le aplica el archivo nuevo dos veces.
import fs from 'node:fs';
import { clasificarSalidas, salidasPorPestana } from '../src/checkin/salidas.js';
const SQL_SALIDAS_HOY = fs.readFileSync(new URL('../supabase/migrations/20261207142251_salidas_reales_hoy.sql', import.meta.url), 'utf8');
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };

const navDemo = salidasPorPestana();
ok(navDemo.hoy.join() === 'hoy,salidasHoy' && navDemo.proximas.join() === 'manana,pasado,proximas', 'vistas de Salidas agrupan Hoy y Próximas por secciones');
ok(navDemo.sinRegistrar.join() === 'atrasadas,sinfecha' && navDemo.historial.join() === 'salieron', 'Sin registrar conserva fechas desconocidas y el historial queda separado');
const masAdelanteDemo = clasificarSalidas({ hoy: '2026-12-10', sin_fecha: [], salidas: [{ id: 3, dias_para: 3 }] });
ok(masAdelanteDemo.proximas.map((x) => x.id).join() === '3' && navDemo.proximas.includes('proximas'), 'la sección Más adelante conserva salidas de D+3 en adelante');
const atrasadasDemo = clasificarSalidas({ hoy: '2026-12-10', sin_fecha: [], salidas: [{ id: 1, dias_para: -5 }, { id: 2, dias_para: -1 }] });
ok(atrasadasDemo.atrasadas.map((x) => x.id).join() === '2,1', 'las salidas sin registrar se ordenan por fecha prevista descendente, de la más cercana a hoy a la más antigua');

const back = await iniciarBackend({ puerto: 54421, estadias: true });
await back.exec(SQL_SALIDAS_HOY);
await back.exec(SQL_SALIDAS_HOY); // La migración debe ser idempotente, también sobre la función del esquema actual.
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
const fila = async (id) => (await back.sql(`select noches, monto, pago_hotel, moneda, medio_pago_id, salio_en, salio_por, fecha_cobro from private.estadias where id = $1`, [id]))[0];
const cobrosDe = (estadia) => back.sql(`select c.id, c.monto, c.moneda, c.medio_pago_id, c.cobrado_en, c.cargado_por, c.anulado_en, c.extension_id from private.estadia_cobros c where c.estadia_id = $1 order by c.id`, [estadia]);
const extsDe = (estadia) => back.sql(`select id, noches, monto, cobertura, anulada_en, cargado_por, salida_anterior from private.estadia_extensiones where estadia_id = $1 order by id`, [estadia]);

console.log('\n== 1. Cuándo sale cada reserva (llegada + noches)');
const hoyS = await estadia({ ingreso: AR(-2), noches: 2, titular: 'Sale hoy' });
const mananaS = await estadia({ ingreso: AR(-1), noches: 2, titular: 'Sale mañana' });
const pasadoS = await estadia({ ingreso: hoy, noches: 2, titular: 'Sale pasado' });
const atrasada = await estadia({ ingreso: AR(-4), noches: 2, titular: 'Atrasada' });
const lejana = await estadia({ ingreso: AR(-10), noches: 2, titular: 'Salió hace 8 días' });
const larga = await estadia({ ingreso: hoy, noches: 20, titular: 'Se queda 20 noches' });
await back.sql(`update private.estadias set salio_en = now(), salio_por = 'Prueba sintética' where id = $1`, [larga.id]);
// la que salió hace 8 días es una reserva VIEJA de verdad: se arma con la fecha de alta y de check-in de hace 10 días
await back.sql(`update private.estadias set creado = now() - interval '10 days' where id = $1`, [lejana.id]);
await back.sql(`update private.checkins set creado = now() - interval '10 days' where estadia_id = $1`, [lejana.id]);
let rs = await salidas(rec);
ok(rs.ok === true && rs.hoy === hoy && rs.limitada === true && rs.dias === 5, 'recepción pide las salidas: ve solo los días que fija el dueño (5)');
const porId = (lista, id) => lista.find((s) => s.id === id);
const sHoy = porId(rs.salidas, hoyS.id);
ok(sHoy && dia(sHoy.llegada) === AR(-2) && dia(sHoy.salida) === hoy && sHoy.dias_para === 0 && sHoy.noches === 2, 'una reserva que llegó hace 2 días y se queda 2 noches sale HOY');
ok(porId(rs.salidas, mananaS.id)?.dias_para === 1, 'la que llegó ayer por 2 noches sale mañana');
ok(porId(rs.salidas, pasadoS.id)?.dias_para === 2, 'la que llegó hoy por 2 noches sale pasado mañana');
ok(porId(rs.salidas, atrasada.id)?.dias_para === -2, 'la que tenía que salir hace 2 días y nadie tildó figura como atrasada (-2)');
ok(!porId(rs.salidas, lejana.id) && porId(rs.salidas, larga.id)?.dias_para === 20 && !!porId(rs.salidas, larga.id)?.salio_en, 'la reserva prevista dentro de 20 días se incluye si su salida real fue hoy, aun fuera del rango de 5 días; la antigua sin salida queda fuera');
const salidaHoyRec = porId(rs.salidas, larga.id);
const salidaHoyAR = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(salidaHoyRec.salio_en));
ok(salidaHoyAR === hoy && salidaHoyRec.salio_por === 'Prueba sintética', 'la salida real conserva hora y actor sintéticos y su fecha local de Buenos Aires es hoy');
ok(JSON.stringify(rs.salidas.map((s) => s.id).filter((id) => [hoyS.id, mananaS.id, pasadoS.id, atrasada.id].includes(id))) === JSON.stringify([atrasada.id, hoyS.id, mananaS.id, pasadoS.id]), 'vienen ordenadas: atrasada, hoy, mañana, pasado');
const rd = await salidas(dueno);
ok(rd.limitada === false && porId(rd.salidas, lejana.id)?.dias_para === -8 && porId(rd.salidas, larga.id)?.dias_para === 20 && !!porId(rd.salidas, larga.id)?.salio_en, 'el dueño conserva su rango extendido y también recibe la salida real de hoy, con el mismo filtro de servidor');
ok(sHoy.titular === 'Sale hoy' && JSON.stringify(sHoy.ingresaron) === '["Ana Gómez"]' && sHoy.con_checkin === 1 && sHoy.habitacion === hoyS.hab && sHoy.numero === hoyS.numero, 'cada una trae su titular, su habitación, su número y quiénes están');
ok(num(sHoy.monto) === 100000 && sHoy.moneda === 'ARS' && sHoy.noches === 2 && sHoy.noches_extra === 0 && sHoy.noches_total === 2 && sHoy.salida_fuente === 'noches' && sHoy.llegada_fuente === 'anotada' && sHoy.extensiones.length === 0 && sHoy.salio_en === null, 'trae lo cobrado, la salida con de dónde sale, y sin extensiones ni «salió»');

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
ok(!porId(rs.salidas, sinNoches.id) && !!porId(rs.sin_fecha, sinNoches.id), 'una reserva vieja sin noches no figura con fecha: va aparte, en «sin fecha de salida» (se muestra, no se inventa)');
await llamar('admin_huesped_quitar', { p_clave: dueno, p_id: (await back.sql(`select id from private.checkins where estadia_id = $1`, [hoyS.id]))[0].id, p_quitar: true });
ok(!porId((await salidas(dueno)).salidas, hoyS.id), 'ni una reserva a la que le quitaron a todos los huéspedes');
await llamar('admin_huesped_quitar', { p_clave: dueno, p_id: (await back.sql(`select id from private.checkins where estadia_id = $1`, [hoyS.id]))[0].id, p_quitar: false });
ok(!!porId((await salidas(dueno)).salidas, hoyS.id), 'al restaurar al huésped, vuelve');
ok((await llamar('recepcion_salidas', { p_clave: 'mala' })).ok === false && (await llamar('recepcion_salidas', { p_clave: '' })).ok === false, 'sin clave o con una mala no se ve nada');

console.log('\n== 3. Extender con un precio por noche distinto: el pago ORIGINAL no se toca, la extensión tiene sus cobros');
// La reserva de hoy: 2 noches a 50.000 la noche (100.000). Se extiende 1 noche a 60.000 (día de semana más caro, por ejemplo).
const antes = await fila(hoyS.id);
let r = await extender(hoyS.id, 1, 60000, { p_nota: 'Se quedó una noche más' });
ok(r.ok === true && r.noches_extra === 1 && r.noches_total === 3 && dia(r.salida) === AR(1) && num(r.monto) === 60000 && num(r.cobrado) === 60000 && num(r.saldo) === 0 && r.cobertura === 'cobro' && r.id > 0, `extiende 1 noche a 60.000 y la cobra: ahora 3 noches en total, sale mañana (${JSON.stringify(r)})`);
let d = await fila(hoyS.id);
ok(d.noches === 2 && num(d.monto) === 100000 && num(d.pago_hotel) === 100000 && d.moneda === 'ARS' && JSON.stringify(d) === JSON.stringify({ ...antes }), 'la reserva queda EXACTAMENTE como estaba: 2 noches, 100.000 y lo pagado en el hotel (el pago original no se toca)');
let ex = await extsDe(hoyS.id);
let cb = await cobrosDe(hoyS.id);
ok(ex.length === 1 && ex[0].noches === 1 && num(ex[0].monto) === 60000 && ex[0].cobertura === 'cobro' && dia(ex[0].salida_anterior) === hoy, 'la extensión queda aparte: 1 noche, 60.000, cobro, y salía hoy');
const medioReserva = (await back.sql(`select medio_pago_id as id from private.estadias where id = $1`, [hoyS.id]))[0].id;
ok(cb.length === 1 && num(cb[0].monto) === 60000 && cb[0].moneda === 'ARS' && cb[0].extension_id === ex[0].id && cb[0].medio_pago_id === medioReserva && cb[0].cargado_por && Math.abs(Date.now() - new Date(cb[0].cobrado_en).getTime()) < 120000, 'y tiene su propio cobro: 60.000 en ARS, con el medio de la reserva si no se elige otro, quién lo cobró y la hora real (ahora)');
let s = await de(hoyS.id);
ok(s.dias_para === 1 && s.noches === 2 && s.noches_extra === 1 && s.noches_total === 3 && num(s.monto) === 100000 && num(s.monto_extensiones) === 60000 && num(s.cobrado_extensiones) === 60000 && num(s.saldo_extensiones) === 0, 'en Salidas pasa a salir mañana; el cobro original sigue en 100.000 y las extensiones suman aparte 60.000 (cobrado 60.000, saldo 0)');
ok(s.extensiones.length === 1 && s.extensiones[0].noches === 1 && num(s.extensiones[0].precio_noche) === 60000 && dia(s.extensiones[0].salida_anterior) === hoy && dia(s.extensiones[0].salida_nueva) === AR(1) && s.extensiones[0].nota === 'Se quedó una noche más' && s.extensiones[0].por && s.extensiones[0].anulada === false && s.extensiones[0].estado_cobro === 'cobrada' && s.extensiones[0].cobros.length === 1 && s.extensiones[0].cobros[0].medio_pago === s.medio_pago, 'la extensión: 60.000 por noche (distinto de los 50.000 de antes), salía hoy y sale mañana, con nota, quién, estado «cobrada» y su cobro');
ok((await n(`select count(*)::int n from private.checkin_auditoria where accion = 'reserva_extender'`)) === 1, 'queda en el registro de movimientos');
// Dos noches más, pagadas por transferencia a otro precio por noche; el dueño lo hace
r = await extender(hoyS.id, 2, 135000, { p_medio_pago: TRANSFER }, dueno);
ok(r.ok === true && r.noches_total === 5 && r.noches_extra === 3 && dia(r.salida) === AR(3) && num(r.monto) === 135000, 'el dueño también puede: otras 2 noches a 135.000 (67.500 por noche): 5 noches, sale en 3 días');
s = await de(hoyS.id);
ok(s.extensiones.length === 2 && num(s.extensiones[1].precio_noche) === 67500 && s.extensiones[1].cobros[0].medio_pago === 'Transferencia' && num(s.monto) === 100000 && num(s.monto_extensiones) === 195000, 'dos extensiones, cada una con su precio por noche y su cobro con su medio (la 2.ª por transferencia); el cobro original sigue en 100.000');
const hub = await llamar('recepcion_proximas', { p_clave: dueno });
const hubE = hub.estadias.find((x) => x.id === hoyS.id);
ok(hubE.noches === 2 && hubE.noches_extra === 3 && dia(hubE.salida) === AR(3) && hubE.extensiones === 2 && hub.reservas.find((x) => x.estadia_id === hoyS.anotada)?.noches === 5, 'las otras pantallas ven las 2 noches de la reserva + 3 de extensión (la reserva anotada de la que salió muestra las 5 reales)');

console.log('\n== 4. La seña no se toca y las extensiones se cobran aparte');
const conSena = await estadia({ ingreso: hoy, noches: 2, precio: 100000, sena: 20000, titular: 'Con seña' });
let c0 = await fila(conSena.id);
ok(num(c0.monto) === 100000 && num(c0.pago_hotel) === 80000, '(la reserva con seña: total 100.000, 80.000 en el hotel y 20.000 de seña)');
r = await extender(conSena.id, 1, 50000);
const c1 = await fila(conSena.id);
ok(r.ok && JSON.stringify(c1) === JSON.stringify(c0), 'tras extender 1 noche a 50.000 la reserva sigue idéntica (100.000, 80.000 en el hotel, 20.000 de seña)');
ok(num((await de(conSena.id)).cobrado_extensiones) === 50000, 'y los 50.000 de la extensión figuran como su propio cobro');

console.log('\n== 5. Cobros de una extensión: pendiente, de a partes, otro día y otro medio');
const e5 = await estadia({ ingreso: hoy, noches: 2, titular: 'Cobros' });
r = await extender(e5.id, 2, 100000, { p_cobrar: false });
ok(r.ok === true && num(r.cobrado) === 0 && num(r.saldo) === 100000 && (await cobrosDe(e5.id)).length === 0, 'una extensión sin cobrar ahora queda pendiente: 100.000 de saldo y ningún cobro');
let sx = (await de(e5.id));
ok(sx.extensiones[0].estado_cobro === 'pendiente' && num(sx.saldo_extensiones) === 100000, 'figura «pendiente»');
const extId = (await extsDe(e5.id))[0].id;
const cobrar = (monto, extra = {}, quien = rec) => llamar('recepcion_extension_cobrar', { p_clave: quien, p_extension: extId, p_monto: monto, p_medio_pago: EFECTIVO, p_cobrado_en: null, p_nota: null, ...extra });
r = await cobrar(40000);
ok(r.ok === true && num(r.cobrado) === 40000 && num(r.saldo) === 60000, 'recepción cobra una parte (40.000 en efectivo): quedan 60.000');
sx = (await de(e5.id));
ok(sx.extensiones[0].estado_cobro === 'parcial', 'figura «parcial»');
const ayer = new Date(Date.now() - 864e5).toISOString();
r = await cobrar(60000, { p_medio_pago: TRANSFER, p_cobrado_en: ayer }, dueno);
cb = await cobrosDe(e5.id);
ok(r.ok === true && num(r.saldo) === 0 && cb.length === 2 && cb[1].medio_pago_id === TRANSFER && Math.abs(new Date(cb[1].cobrado_en).getTime() - new Date(ayer).getTime()) < 1000 && cb[1].cargado_por, 'el dueño carga el resto por transferencia con la fecha/hora real de otro día (ayer): cada cobro con su medio, su momento y quién lo cobró');
ok((await de(e5.id)).extensiones[0].estado_cobro === 'cobrada', 'figura «cobrada»');
ok((await cobrar(1)).error === 'excede_saldo', 'no se puede cobrar de más');
const e5b = await estadia({ ingreso: hoy, noches: 2, titular: 'Cobros 2' });
await extender(e5b.id, 1, 50000, { p_cobrar: false });
const extB = (await extsDe(e5b.id))[0].id;
const cobrarB = (extra, quien = rec) => llamar('recepcion_extension_cobrar', { p_clave: quien, p_extension: extB, p_monto: 10000, p_medio_pago: EFECTIVO, p_cobrado_en: null, p_nota: null, ...extra });
ok((await cobrarB({ p_cobrado_en: ayer })).error === 'sin_permiso', 'recepción NO puede poner una fecha de cobro de otro día: solo «ahora»');
ok((await cobrarB({ p_monto: 0 })).error === 'datos_invalidos' && (await cobrarB({ p_monto: -5 })).error === 'datos_invalidos' && (await cobrarB({ p_medio_pago: 99999 })).campos?.includes('medio_pago'), 'monto cero, negativo o un medio que no existe, no');
ok((await cobrarB({ p_cobrado_en: new Date(Date.now() + 864e5).toISOString() }, dueno)).campos?.includes('cobrado_en') && (await cobrarB({ p_cobrado_en: new Date(Date.now() - 500 * 864e5).toISOString() }, dueno)).campos?.includes('cobrado_en'), 'ni el dueño puede cobrar en el futuro ni de hace más de 400 días');
ok((await cobrarB({ p_nota: 'a\u0007b' })).campos?.includes('nota'), 'ni una nota con caracteres raros');
ok((await cobrarB({}, 'clave-mala')).ok === false && (await cobrarB({}, '')).ok === false && (await llamar('recepcion_extension_cobrar', { p_clave: rec, p_extension: 999999, p_monto: 1, p_medio_pago: EFECTIVO, p_cobrado_en: null, p_nota: null })).error === 'no_existe', 'sin clave, con clave mala o con una extensión que no existe, no');
const e5Antes = await fila(e5.id);
ok(JSON.stringify(e5Antes) === JSON.stringify(await fila(e5.id)) && num(e5Antes.monto) === 100000 && num(e5Antes.pago_hotel) === 100000, 'y el pago original de la reserva no cambió en ningún cobro');

console.log('\n== 6. Reglas: qué se rechaza al extender');
const e6 = await estadia({ ingreso: hoy, noches: 2, titular: 'Reglas' });
const mal = async (args, campo, texto) => {
  const x = await extender(e6.id, ...args);
  ok(x.ok === false && x.error === 'datos_invalidos' && (!campo || x.campos?.includes(campo)), `${texto} → se rechaza${campo ? ` (campo ${campo})` : ''}`);
};
await mal([0, 50000], 'noches', 'extender 0 noches');
await mal([-1, 50000], 'noches', 'extender -1 noches');
await mal([61, 50000], 'noches', 'extender 61 noches de una vez');
await mal([null, 50000], 'noches', 'sin decir cuántas noches');
await mal([1, -5], 'monto', 'un monto negativo');
await mal([1, null], 'monto', 'sin monto');
await mal([1, 0], 'monto', 'un monto en cero sin decir que es «ya cubierta» (un cobro no puede ser de $0)');
await mal([1, 1e12], 'monto', 'un monto enorme');
await mal([1, 50000, { p_medio_pago: 99999 }], 'medio_pago', 'un medio de pago que no existe');
await mal([1, 50000, { p_nota: 'a\u0007b' }], 'nota', 'una nota con caracteres raros');
await mal([1, 50000, { p_nota: 'x'.repeat(201) }], 'nota', 'una nota de más de 200 letras');
await mal([1, 50000, { p_cobertura: 'otra' }], 'cobertura', 'una cobertura que no existe');
await mal([1, 5000, { p_cobertura: 'cubierta' }], 'monto', 'una extensión «ya cubierta» con monto (cubierta es siempre $0)');
await mal([1, 50000, { p_cobrado_en: new Date(Date.now() + 864e5).toISOString() }, dueno], 'cobrado_en', 'cobrar con fecha futura');
ok((await extender(e6.id, 1, 50000, { p_cobrado_en: ayer })).error === 'sin_permiso', 'recepción no puede poner la fecha del cobro de otro día al extender');
await back.sql(`update private.estadias set noches = 364 where id = $1`, [e6.id]);
await mal([2, 50000], 'noches', 'pasarse de 365 noches en total');
await back.sql(`update private.estadias set noches = 2 where id = $1`, [e6.id]);
ok((await extender(999999, 1, 1)).error === 'no_existe', 'una reserva que no existe');
ok((await extender(anulada.id, 1, 1)).error === 'reserva_anulada', 'una reserva eliminada');
ok((await extender(sinGente.id, 1, 1)).error === 'sin_huespedes', 'una reserva a la que todavía no entró nadie');
ok((await extender(sinNoches.id, 1, 1)).error === 'salida_desconocida', 'una reserva vieja sin salida conocida (hay que completarla primero)');
ok((await extender(lejana.id, 1, 1)).error === 'reserva_vencida', 'recepción no extiende lo que salió hace más de 5 días');
ok((await extender(lejana.id, 1, 1, {}, dueno)).ok === true, 'pero el dueño sí (corrige un olvido)');
ok((await extender(e6.id, 1, 1, {}, 'clave-mala')).ok === false && (await extender(e6.id, 1, 1, {}, '')).ok === false, 'sin clave o con una mala, no');
const e6antes = JSON.stringify([await fila(e6.id), await extsDe(e6.id), await cobrosDe(e6.id)]);
await extender(e6.id, 1, -1);
ok(JSON.stringify([await fila(e6.id), await extsDe(e6.id), await cobrosDe(e6.id)]) === e6antes, 'y un rechazo no cambia nada (ni reserva, ni extensiones, ni cobros)');

console.log('\n== 7. Extensión a $0 «ya cubierta» y obra social «Factura aparte / Sin cobro»: no son lo mismo');
const e7 = await estadia({ ingreso: hoy, noches: 2, titular: 'Cubierta' });
r = await extender(e7.id, 1, 0, { p_cobertura: 'cubierta' });
ex = await extsDe(e7.id);
ok(r.ok === true && r.cobertura === 'cubierta' && num(r.monto) === 0 && ex.length === 1 && ex[0].cobertura === 'cubierta' && num(ex[0].monto) === 0 && (await cobrosDe(e7.id)).length === 0 && r.noches_total === 3, 'una extensión a $0 «ya cubierta» suma la noche, queda como cubierta, sin monto y SIN ningún cobro');
ok((await de(e7.id)).extensiones[0].estado_cobro === 'cubierta' && num((await de(e7.id)).saldo_extensiones) === 0, 'figura «cubierta» y sin saldo');
const obra = (await back.sql(`select id from private.catalogo where tipo = 'canal' and not cobra limit 1`))[0];
if (obra) {
  const eo = await estadia({ ingreso: hoy, noches: 2, canal: obra.id, titular: 'Obra social' });
  r = await extender(eo.id, 2, 99999, { p_medio_pago: TRANSFER });
  const fo = await fila(eo.id);
  ex = await extsDe(eo.id);
  ok(r.ok === true && r.cobertura === 'factura_aparte' && num(r.monto) === 0 && ex[0].cobertura === 'factura_aparte' && num(ex[0].monto) === 0 && (await cobrosDe(eo.id)).length === 0 && num(fo.monto) === 0 && fo.noches === 2 && r.noches_total === 4, 'en obra social se suman las noches pero la extensión queda «factura aparte»: monto 0 aunque se mande otro, y NINGÚN cobro (ni uno en cero)');
  ok((await de(eo.id)).extensiones[0].estado_cobro === 'factura_aparte', 'figura «factura aparte»');
  const rr = await llamar('recepcion_extension_cobrar', { p_clave: rec, p_extension: ex[0].id, p_monto: 1, p_medio_pago: EFECTIVO, p_cobrado_en: null, p_nota: null });
  ok(rr.ok === false && rr.error === 'extension_sin_cobro', 'y no se le puede cobrar nada a una extensión de obra social');
}
const rrc = await llamar('recepcion_extension_cobrar', { p_clave: rec, p_extension: (await extsDe(e7.id))[0].id, p_monto: 1, p_medio_pago: EFECTIVO, p_cobrado_en: null, p_nota: null });
ok(rrc.ok === false && rrc.error === 'extension_sin_cobro', 'ni a una «ya cubierta»');
const usd = await llamar('recepcion_reserva_nueva', { p_clave: rec, p_habitacion: '388', p_monto: 120, p_moneda: 'USD', p_medio_pago: EFECTIVO, p_fecha: hoy, p_pago_hotel: 120, p_fecha_sena: null, p_noches: 2, p_canal: DIRECTO, p_categoria: DOBLE, p_huespedes: 1 });
await llamar('admin_checkin_manual', { p_clave: dueno, p_estadia: usd.id, p_huespedes: [{ nombre: 'Dólar' }] });
r = await extender(usd.id, 1, 70);
cb = await cobrosDe(usd.id);
ok(r.ok === true && r.moneda === 'USD' && num(r.monto) === 70 && cb.length === 1 && cb[0].moneda === 'USD' && num((await fila(usd.id)).monto) === 120, 'una reserva en dólares se extiende y se cobra en dólares (70), y los 120 originales no se tocan');

console.log('\n== 8. Deshacer una extensión o un cobro: solo el dueño; nada se borra');
const e8 = await estadia({ ingreso: hoy, noches: 2, titular: 'Deshacer' });
await extender(e8.id, 1, 60000);
await extender(e8.id, 2, 100000, { p_medio_pago: TRANSFER });
ex = await extsDe(e8.id);
ok(ex.length === 2 && (await de(e8.id)).noches_total === 5 && num((await de(e8.id)).cobrado_extensiones) === 160000, '(la reserva tiene 2 + 3 noches de extensión y 160.000 cobrados en extensiones)');
ok((await llamar('admin_extension_anular', { p_clave: rec, p_id: ex[0].id, p_anular: true })).ok === false && (await de(e8.id)).noches_total === 5, 'recepción NO puede deshacer una extensión (y no cambia nada)');
r = await llamar('admin_extension_anular', { p_clave: dueno, p_id: ex[0].id, p_anular: true });
s = await de(e8.id);
ok(r.ok === true && s.noches_total === 4 && s.noches_extra === 2 && num(s.cobrado_extensiones) === 100000 && num(s.monto) === 100000 && s.extensiones[0].anulada === true && s.extensiones[0].anulada_por && s.extensiones[0].cobros[0].anulado === true, 'el dueño deshace la de 1 noche: la salida se acorta, sus 60.000 dejan de contar, el cobro original sigue; queda a la vista marcada «deshecha» con su cobro anulado');
ok((await llamar('admin_extension_anular', { p_clave: dueno, p_id: ex[0].id, p_anular: true })).ok === true && (await de(e8.id)).noches_extra === 2, 'deshacerla dos veces no resta dos veces');
r = await llamar('admin_extension_anular', { p_clave: dueno, p_id: ex[0].id, p_anular: false });
s = await de(e8.id);
ok(r.ok === true && s.noches_total === 5 && num(s.cobrado_extensiones) === 160000 && s.extensiones[0].cobros[0].anulado === false, 'y se puede volver a poner: vuelven las noches y su cobro');
ok((await n(`select count(*)::int n from private.estadia_extensiones where estadia_id = $1`, [e8.id])) === 2 && (await cobrosDe(e8.id)).length === 2, 'nada se borró');
// un cobro anulado antes de deshacer la extensión no vuelve al restaurarla
const cobro1 = (await cobrosDe(e8.id))[0];
ok((await llamar('admin_cobro_anular', { p_clave: rec, p_id: cobro1.id, p_anular: true })).ok === false, 'recepción NO puede anular un cobro');
r = await llamar('admin_cobro_anular', { p_clave: dueno, p_id: cobro1.id, p_anular: true });
s = await de(e8.id);
ok(r.ok === true && num(r.saldo) === 60000 && num(s.cobrado_extensiones) === 100000 && s.extensiones[0].estado_cobro === 'pendiente', 'el dueño anula el cobro de 60.000 de la 1.ª extensión: la extensión vuelve a tener 60.000 de saldo, y los demás cobros siguen');
await llamar('admin_extension_anular', { p_clave: dueno, p_id: ex[0].id, p_anular: true });
await llamar('admin_extension_anular', { p_clave: dueno, p_id: ex[0].id, p_anular: false });
ok((await cobrosDe(e8.id))[0].anulado_en !== null, 'al restaurar la extensión, el cobro que el dueño había anulado antes NO vuelve solo');
r = await llamar('admin_cobro_anular', { p_clave: dueno, p_id: cobro1.id, p_anular: false });
ok(r.ok === true && (await cobrosDe(e8.id))[0].anulado_en === null && num((await de(e8.id)).cobrado_extensiones) === 160000, 'pero el dueño lo puede volver a poner');
ok((await n(`select count(*)::int n from private.checkin_auditoria where accion in ('extension_anular', 'extension_restaurar', 'cobro_anular', 'cobro_restaurar', 'extension_cobrar')`)) >= 6, 'todo queda en el registro de movimientos');
ok((await llamar('admin_extension_anular', { p_clave: dueno, p_id: 999999, p_anular: true })).error === 'no_existe' && (await llamar('admin_cobro_anular', { p_clave: dueno, p_id: 999999, p_anular: true })).error === 'no_existe', 'una extensión o un cobro que no existe');

console.log('\n== 9. «Ya salió» (salida efectiva)');
const e9 = await estadia({ ingreso: AR(-2), noches: 2, titular: 'Se va' });
r = await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: e9.id, p_salio: true });
d = await fila(e9.id);
ok(r.ok === true && d.salio_en && d.salio_por, 'recepción tilda que salió: queda cuándo y quién');
s = await de(e9.id);
ok(s.salio_en && s.salio_por === d.salio_por && s.dias_para === 0, 'Salidas lo muestra salido (y sigue en la lista de hoy)');
ok((await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: e9.id, p_salio: true })).ok === true && (await n(`select count(*)::int n from private.checkin_auditoria where accion = 'salida_marcar'`)) === 1, 'tildarlo dos veces no repite el movimiento');
ok((await extender(e9.id, 1, 1)).error === 'ya_salio', 'una reserva que ya salió no se extiende (hay que destildarla primero)');
r = await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: e9.id, p_salio: false });
ok(r.ok === true && (await fila(e9.id)).salio_en === null && (await de(e9.id)).salio_en === null, 'se puede destildar (por si se tildó por error)');
ok((await extender(e9.id, 1, 50000)).ok === true, 'y entonces sí se puede extender');
ok((await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: lejana.id, p_salio: true })).error === 'reserva_vencida', 'recepción no tilda lo que salió hace más de 5 días');
ok((await llamar('recepcion_salida_marcar', { p_clave: dueno, p_id: lejana.id, p_salio: true })).ok === true, 'el dueño sí');
ok((await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: lejana.id, p_salio: false })).error === 'reserva_vencida', 'y recepción tampoco lo destilda');
ok((await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: anulada.id, p_salio: true })).error === 'reserva_anulada' && (await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: 999999, p_salio: true })).error === 'no_existe', 'una eliminada o inexistente no');
ok((await llamar('recepcion_salida_marcar', { p_clave: 'mala', p_id: e9.id, p_salio: true })).ok === false, 'sin clave, no');
const cerr = await estadia({ ingreso: AR(-1), noches: 3, titular: 'Cierre', huespedes: [{ nombre: 'Uno' }] });
await back.sql(`update private.estadias set huespedes_esperados = 3 where id = $1`, [cerr.id]);
await llamar('recepcion_estadia_cerrar', { p_clave: rec, p_id: cerr.id });
const sc = await fila(cerr.id);
ok(sc.salio_en === null && (await de(cerr.id)).salio_en === null && (await back.sql(`select cerrada_en from private.estadias where id = $1`, [cerr.id]))[0].cerrada_en !== null, 'cerrar el registro de huéspedes (cierre administrativo) NO es la salida: la reserva sigue alojada, sin salida marcada');

console.log('\n== 10. Estadísticas y otras pantallas: el cobro original y cada cobro de extensión, cada uno en SU día y con SU medio');
const est = await llamar('admin_estadisticas', { p_clave: dueno });
const rEst = est.reservas.find((x) => x.id === hoyS.id);
ok(rEst && rEst.noches === 2 && num(rEst.monto) === 100000 && dia(rEst.fecha_cobro) === hoy, 'las estadísticas y la caja traen la reserva ORIGINAL intacta: 2 noches, 100.000, cobrada hoy');
ok(Array.isArray(est.cobros) && est.cobros.filter((x) => x.estadia_id === hoyS.id).length === 2, 'y los cobros de las extensiones aparte (2)');
const cT = est.cobros.find((x) => x.estadia_id === hoyS.id && x.medio_pago === 'Transferencia');
ok(cT && num(cT.monto) === 135000 && cT.moneda === 'ARS' && dia(cT.fecha) === AR(0) && cT.cargado_por && cT.numero === hoyS.numero, 'el de la transferencia: 135.000, con su fecha, su medio y quién lo cobró');
const cAyer = est.cobros.find((x) => x.estadia_id === e5.id && x.medio_pago === 'Transferencia');
ok(cAyer && dia(cAyer.fecha) === AR(-1) && num(cAyer.monto) === 60000, 'el cobro que se hizo ayer figura AYER (no el día de la reserva ni el de hoy)');
ok(!est.cobros.some((x) => x.estadia_id === e8.id && num(x.monto) === 0) && !est.cobros.some((x) => x.estadia_id === e7.id), 'las extensiones «ya cubiertas» no tienen cobros');
const eC = est.extensiones.filter((x) => x.estadia_id === e7.id);
ok(eC.length === 1 && eC[0].cobertura === 'cubierta' && num(eC[0].monto) === 0, 'pero sí figuran como extensión «cubierta»');
if (obra) ok(est.extensiones.some((x) => x.cobertura === 'factura_aparte' && num(x.monto) === 0) && !est.cobros.some((x) => x.monto === 0), 'y las de obra social como «factura aparte» (para conciliar), sin cobros en cero');
const antesCorto = await llamar('admin_estadisticas', { p_clave: dueno, p_desde: AR(0), p_hasta: AR(0) });
ok(!antesCorto.cobros.some((x) => x.id === cAyer.id) && antesCorto.cobros.some((x) => x.estadia_id === hoyS.id), 'un período solo de hoy no incluye el cobro de ayer pero sí los de hoy');
await llamar('admin_extension_anular', { p_clave: dueno, p_id: ex[0].id, p_anular: true });
const est2 = await llamar('admin_estadisticas', { p_clave: dueno });
ok(!est2.cobros.some((x) => x.estadia_id === e8.id && x.extension_id === ex[0].id) && !est2.extensiones.some((x) => x.id === ex[0].id), 'una extensión deshecha no cuenta ni ella ni sus cobros');
const hu = await llamar('admin_huespedes', { p_clave: dueno, p_buscar: 'Gómez' });
ok(hu.huespedes.find((x) => x.estadia_id === hoyS.id)?.estadia.noches === 2 && hu.huespedes.find((x) => x.estadia_id === hoyS.id)?.estadia.noches_total === 5, 'Huéspedes ve las 2 noches de la reserva y las 5 en total');

console.log('\n== 10. Correcciones auditadas de salida: reloj del servidor, límite estricto, rol y cronología');
const plazo = (await back.sql(`select
  private.movimiento_recepcion_en_plazo('2026-12-01T12:00:00Z'::timestamptz, '2026-12-01T12:09:59.999999Z'::timestamptz) as antes,
  private.movimiento_recepcion_en_plazo('2026-12-01T12:00:00Z'::timestamptz, '2026-12-01T12:10:00Z'::timestamptz) as exacto`))[0];
ok(plazo.antes === true && plazo.exacto === false, 'el servidor permite antes de 10:00 y bloquea exactamente en 10:00');
const salidaTemprana = await estadia({ ingreso: hoy, titular: 'Corrección Sintética Temprana' });
ok((await llamar('recepcion_salida_corregir', { p_clave: rec, p_id: salidaTemprana.id, p_salio: true, p_motivo: null })).ok, 'recepción registra una salida inicial');
const tTemprana = (await back.sql(`select (clock_timestamp() - interval '9 minutes 59 seconds') as t`))[0].t;
await back.sql(`update private.checkin_auditoria set detalle = jsonb_set(detalle, '{evento_original_en}', to_jsonb($1::text), true) where detalle ->> 'estadia' = $2 and accion = 'salida_marcar'`, [tTemprana, String(salidaTemprana.id)]);
await back.sql(`update private.estadias set salio_en = $1 where id = $2`, [tTemprana, salidaTemprana.id]);
const correccionTemprana = await llamar('recepcion_salida_corregir', { p_clave: rec, p_id: salidaTemprana.id, p_salio: false, p_motivo: null });
ok(correccionTemprana.ok && (await fila(salidaTemprana.id)).salio_en === null, 'recepción puede corregir antes del límite, sin motivo');
const evTemprana = (await back.sql(`select detalle from private.checkin_auditoria where accion = 'salida_correccion' and detalle ->> 'estadia' = $1 order by id desc limit 1`, [String(salidaTemprana.id)]))[0].detalle;
ok(evTemprana.anterior.salio_en && evTemprana.nuevo.salio_en === null && evTemprana.rol === 'recepcion', 'la auditoría añade antes, después, actor y rol sin borrar el evento original');

const salidaTardia = await estadia({ ingreso: hoy, titular: 'Corrección Sintética Tardía' });
ok((await llamar('recepcion_salida_corregir', { p_clave: rec, p_id: salidaTardia.id, p_salio: true, p_motivo: null })).ok, 'segunda salida inicial sintética');
const tTardia = (await back.sql(`select (clock_timestamp() - interval '10 minutes') as t`))[0].t;
await back.sql(`update private.checkin_auditoria set detalle = jsonb_set(detalle, '{evento_original_en}', to_jsonb($1::text), true) where detalle ->> 'estadia' = $2 and accion = 'salida_marcar'`, [tTardia, String(salidaTardia.id)]);
await back.sql(`update private.estadias set salio_en = $1 where id = $2`, [tTardia, salidaTardia.id]);
const bloqueada = await llamar('recepcion_salida_corregir', { p_clave: rec, p_id: salidaTardia.id, p_salio: false, p_motivo: null });
ok(!bloqueada.ok && bloqueada.error === 'correccion_solo_dueno', 'recepción queda bloqueada desde el límite exacto de 10:00');
const sinMotivo = await llamar('recepcion_salida_corregir', { p_clave: dueno, p_id: salidaTardia.id, p_salio: false, p_motivo: null });
ok(!sinMotivo.ok && sinMotivo.error === 'motivo_obligatorio', 'el dueño no puede corregir tardíamente sin motivo');
const conMotivo = await llamar('recepcion_salida_corregir', { p_clave: dueno, p_id: salidaTardia.id, p_salio: false, p_motivo: 'Corrección sintética tardía' });
ok(conMotivo.ok, 'el dueño puede corregir tarde dejando motivo en el historial');
const linea = await llamar('recepcion_cronologia', { p_clave: dueno, p_tipo: 'e', p_id: salidaTardia.id });
const eventosSalida = Array.isArray(linea.eventos) ? linea.eventos : JSON.parse(linea.eventos ?? '[]');
ok(eventosSalida.some((x) => x.tipo === 'salida_original') && eventosSalida.some((x) => x.tipo === 'correccion_salida' && x.detalle.motivo === 'Corrección sintética tardía'), 'Cronología conserva la marca original y la corrección por separado');
const salidaLegacy = await estadia({ ingreso: hoy, titular: 'Corrección Sintética Legado' });
await back.sql(`insert into private.checkin_auditoria (quien, accion, detalle) values ('recepcion', 'salida_desmarcar', jsonb_build_object('estadia', $1::bigint, 'por', 'Prueba'))`, [salidaLegacy.id]);
const legacyRec = await llamar('recepcion_salida_corregir', { p_clave: rec, p_id: salidaLegacy.id, p_salio: true, p_motivo: null });
ok(!legacyRec.ok && legacyRec.error === 'correccion_legacy_solo_dueno', 'un movimiento legado sin hora original exige al dueño');
const legacyNoMotivo = await llamar('recepcion_salida_corregir', { p_clave: dueno, p_id: salidaLegacy.id, p_salio: true, p_motivo: null });
ok(!legacyNoMotivo.ok && legacyNoMotivo.error === 'motivo_obligatorio', 'el dueño debe documentar una corrección legada sin hora confiable');
const legacyMotivo = await llamar('recepcion_salida_corregir', { p_clave: dueno, p_id: salidaLegacy.id, p_salio: true, p_motivo: 'Reconstrucción confirmada sintética' });
ok(legacyMotivo.ok, 'el dueño puede corregir legado con motivo sin inventar la hora original');
console.log('\n== 11. Desde la base publicada hoy: aplicar el archivo nuevo (dos veces) no cambia nada de lo que ya hay');
const viejo = await iniciarBackend({ puerto: 54422, estadias: false });
await viejo.exec(fs.readFileSync(new URL('./fixtures/estadias-v10.sql', import.meta.url), 'utf8')); // el estadias.sql que hoy está en producción
await viejo.sql(`update private.checkin_config set activo = true, dias_recepcion = 5 where id = 1`);
const vl = (nom, a, ip) => viejo.llamar(nom, a, ip);
const vdueno = (await vl('sesion_entrar', { p_clave: CLAVE_ADMIN }, '198.51.100.1')).token;
const va = await vl('admin_anotada_guardar', { p_clave: vdueno, p_id: null, p_titular: 'De antes', p_ingreso: AR(-1), p_habitacion: '501', p_noches: 3, p_categoria: DOBLE, p_canal: DIRECTO, p_huespedes: 1, p_efectivo: 90000, p_transferencia: null, p_usd: null, p_sena: 10000, p_fecha_sena: AR(-5), p_nota: null }, '198.51.100.2');
const vr = await vl('admin_checkin_manual_anotada', { p_clave: vdueno, p_anotada: va.id, p_huespedes: [{ nombre: 'Viejo' }], p_forma: 'efectivo', p_medio_pago: null }, '198.51.100.3');
const foto = async (b) => (await b.sql(`select (select count(*)::int from private.estadias) as e, (select count(*)::int from private.checkins) as k, (select count(*)::int from private.reservas_anotadas) as a,
  (select md5(string_agg(concat_ws('|', id, noches, monto, pago_hotel, habitacion, numero, fecha_cobro), ',' order by id)) from private.estadias) as h`))[0];
const f0 = await foto(viejo);
ok(vr.ok === true && f0.e === 1, 'una base como la publicada hoy, con una reserva cargada');
const sqlNuevo = fs.readFileSync(new URL('../supabase/estadias.sql', import.meta.url), 'utf8');
await viejo.exec(sqlNuevo);
await viejo.exec(sqlNuevo);
ok(JSON.stringify(await foto(viejo)) === JSON.stringify(f0), 'aplicar el archivo nuevo dos veces no cambia ninguna reserva (mismos datos, noches, montos y fechas de cobro)');
const vs = (await vl('recepcion_salidas', { p_clave: vdueno }, '198.51.100.4'));
ok(vs.ok === true && vs.salidas.length === 1 && vs.salidas[0].dias_para === 2 && vs.salidas[0].salio_en === null && vs.salidas[0].extensiones.length === 0, 'la reserva de antes ya aparece en Salidas (llegó ayer, 3 noches: sale en 2 días)');
const vx = await vl('recepcion_estadia_extender', { p_clave: vdueno, p_id: vr.estadia, p_noches: 1, p_monto: 40000, p_medio_pago: null, p_nota: null, p_cobertura: 'cobro', p_cobrar: true, p_cobrado_en: null }, '198.51.100.5');
ok(vx.ok === true && vx.noches_total === 4 && num(vx.cobrado) === 40000, 'y se puede extender sobre la base migrada (4 noches en total, 40.000 cobrados)');
const vf = (await viejo.sql(`select noches, monto, pago_hotel from private.estadias where id = $1`, [vr.estadia]))[0];
ok(vf.noches === 3 && num(vf.monto) === 90000 && num(vf.pago_hotel) === 80000, 'con el pago original (90.000, seña de 10.000 y 80.000 en el hotel) intacto');
await viejo.cerrar();

await back.cerrar();
if (fallas) { console.log(`\n${fallas} FALLA(S)`); process.exit(1); }
console.log('\nTodo bien.');
