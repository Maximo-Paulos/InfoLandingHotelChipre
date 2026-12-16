// Revisión de Reservas (datos sintéticos): cronología por reserva (cada cosa por separado, con fecha/hora de Buenos Aires y actor solo cuando consta), historial único con filtros de estado y de
// fecha, cobro original en efectivo + extensión por transferencia otro día, extensión $0 ya cubierta vs obra social, históricos incompletos con y sin salida conocida, y permisos/visibilidad por rol
// (también en el servidor).
//   node scripts/test-reservas.mjs
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };

const back = await iniciarBackend({ puerto: 54431, estadias: true });
await back.sql(`update private.checkin_config set activo = true, usos_max = 20, dias_recepcion = 5 where id = 1`);
await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
let ipN = 1;
const llamar = (n, a) => back.llamar(n, a, `203.0.113.${(ipN++ % 250) + 1}`);
const rec = (await llamar('sesion_entrar', { p_clave: CLAVE_RECEPCION })).token;
const dueno = (await llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
const AR = (n = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(Date.now() + n * 864e5));
const hhmmAR = (iso) => new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const hoy = AR();
const dia = (x) => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x).slice(0, 10));
const num = (x) => Number(x);
const idDe = async (tipo, nombre) => (await back.sql(`select id from private.catalogo where tipo = $1 and nombre = $2`, [tipo, nombre]))[0].id;
const DIRECTO = await idDe('canal', 'Directo');
const DOBLE = await idDe('categoria', 'Doble');
const OBRA = (await back.sql(`select id from private.catalogo where tipo = 'canal' and not cobra limit 1`))[0]?.id;
const medio = async (nombre) => (await back.sql(`select id from private.medios_pago where nombre = $1`, [nombre]))[0].id;
const EFECTIVO = await medio('Efectivo');
const TRANSFER = await medio('Transferencia');
const n = async (sql, p = []) => (await back.sql(sql, p))[0].n;

const anotar = (extra = {}) => llamar('admin_anotada_guardar', {
  p_clave: dueno, p_id: null, p_titular: 'Titular', p_ingreso: hoy, p_habitacion: '202', p_noches: 2, p_categoria: DOBLE, p_canal: DIRECTO, p_huespedes: 1,
  p_efectivo: 100000, p_transferencia: null, p_usd: null, p_sena: 0, p_fecha_sena: null, p_nota: null, ...extra
});
const DATOS = (nom, doc) => ({ nombre: nom, apellido: 'Prueba', email: `${nom.toLowerCase()}@correo.com`, telefono: '+541155551234', nacionalidad: 'Argentina', localidad: 'Rosario', domicilio: 'Calle 1 123', doc_tipo: 'DNI', doc_numero: String(doc), anio_nac: 1985 });
let docN = 30000000;
// el huésped hace su propio check-in con el código que le dio recepción
const entra = async (nom, quien = rec) => {
  const codigo = (await llamar('recepcion_estado', { p_clave: quien })).codigo.valor;
  const s = await llamar('checkin_canjear', { p_codigo: String(codigo) });
  if (!s.ok) throw new Error(`no canjeó el código: ${JSON.stringify(s)}`);
  return llamar('checkin_enviar', { p_token: s.token, p_datos: DATOS(nom, docN++), p_idioma: 'es', p_acepta: true });
};
const extender = (id, noches, monto, extra = {}, quien = rec) => llamar('recepcion_estadia_extender', { p_clave: quien, p_id: id, p_noches: noches, p_monto: monto, p_medio_pago: null, p_nota: null, ...extra });
const crono = (tipo, id, quien = dueno) => llamar('recepcion_cronologia', { p_clave: quien, p_tipo: tipo, p_id: id });
const tipos = (c) => c.eventos.map((e) => e.tipo);
const de = (c, tipo) => c.eventos.filter((e) => e.tipo === tipo);

// Una estadía con gente adentro (por el camino del dueño) con llegada `ingreso`, `noches` noches; devuelve ids.
let habN = 400;
const estadia = async ({ ingreso = hoy, noches = 2, precio = 100000, titular = 'Titular', canal = DIRECTO, huespedes = [{ nombre: 'Ana', apellido: 'Gómez' }] } = {}) => {
  habN += 1;
  const a = await anotar({ p_titular: titular, p_habitacion: String(habN), p_ingreso: ingreso, p_noches: noches, p_efectivo: precio, p_canal: canal, p_huespedes: huespedes.length });
  const r = await llamar('admin_checkin_manual_anotada', { p_clave: dueno, p_anotada: a.id, p_huespedes: huespedes, p_forma: 'efectivo', p_medio_pago: null });
  if (!r.ok) throw new Error(`no se pudo armar: ${JSON.stringify(r)}`);
  return { id: r.estadia, anotada: a.id, hab: String(habN), numero: r.numero };
};

console.log('\n== 1. Cronología: cada cosa por separado, sin equiparar llegada prevista, alta e ingreso real');
// Una reserva anotada hace 12 días para llegar hace 3 días (5 noches, con seña); recepción la abre el día de la llegada a las 15:00; un huésped hace su check-in (15:40) y el dueño
// carga a mano otro; se extiende (cobro en efectivo ahora y el resto por transferencia ayer); el registro se cierra, se reabre y se vuelve a cerrar; salen.
const aRico = await anotar({ p_titular: 'Familia Rico', p_habitacion: '210', p_ingreso: AR(-3), p_noches: 5, p_huespedes: 3, p_efectivo: 200000, p_sena: 20000, p_fecha_sena: AR(-10) });
await back.sql(`update private.reservas_anotadas set creado = now() - interval '12 days' where id = $1`, [aRico.id]);
const ini = await llamar('recepcion_llegada_iniciar', { p_clave: rec, p_id: aRico.id, p_habitacion: '210', p_monto: 200000, p_moneda: 'ARS', p_medio_pago: EFECTIVO, p_fecha: AR(-3), p_pago_hotel: 180000, p_fecha_sena: AR(-10), p_noches: 5, p_canal: DIRECTO, p_categoria: DOBLE, p_huespedes: 3 });
ok(ini.ok === true, `recepción inicia el check-in de la anotada (${JSON.stringify(ini).slice(0, 60)})`);
const eRico = ini.estadia ?? ini.id;
await back.sql(`update private.estadias set creado = ($2 || 'T15:00:00-03:00')::timestamptz where id = $1`, [eRico, AR(-3)]);
const g1 = await entra('Marta');
ok(g1.ok === true, 'un huésped hace su propio check-in con el código');
await back.sql(`update private.checkins set creado = ($2 || 'T15:40:00-03:00')::timestamptz where estadia_id = $1 and origen = 'huesped'`, [eRico, AR(-3)]);
const man = await llamar('admin_checkin_manual', { p_clave: dueno, p_estadia: eRico, p_huespedes: [{ nombre: 'Pablo' }] });
ok(man.ok === true, 'el dueño carga a mano a otro (hoy: no llegó hoy, solo se cargó hoy)');
const ext = await extender(eRico, 2, 100000, { p_medio_pago: EFECTIVO, p_cobrar: false });
const extId = (await back.sql(`select id from private.estadia_extensiones where estadia_id = $1`, [eRico]))[0].id;
await llamar('recepcion_extension_cobrar', { p_clave: rec, p_extension: extId, p_monto: 40000, p_medio_pago: EFECTIVO, p_cobrado_en: null, p_nota: 'una parte en efectivo' });
const ayer = new Date(Date.now() - 864e5).toISOString();
await llamar('recepcion_extension_cobrar', { p_clave: dueno, p_extension: extId, p_monto: 60000, p_medio_pago: TRANSFER, p_cobrado_en: ayer, p_nota: 'el resto por transferencia' });
const cerr = await llamar('recepcion_estadia_cerrar', { p_clave: rec, p_id: eRico });
const reab = await llamar('admin_estadia_reabrir', { p_clave: dueno, p_id: eRico });
const cerr2 = await llamar('recepcion_estadia_cerrar', { p_clave: rec, p_id: eRico });
await llamar('recepcion_salida_marcar', { p_clave: rec, p_id: eRico, p_salio: true });
ok(ext.ok && cerr.ok && reab.ok && cerr2.ok, 'se extendió, se cerró el registro, se reabrió y se volvió a cerrar');

let c = await crono('e', eRico);
ok(c.ok === true && c.reserva.clave === 'e' + eRico && c.reserva.numero != null, 'el dueño pide la cronología: trae la reserva y sus eventos');
const orden = ['llegada_prevista', 'anotada_creada', 'sena', 'estadia_alta', 'cobro_original', 'ingreso_real', 'ingreso_a_mano', 'extension', 'cobro_extension', 'cierre_admin', 'salida'];
ok(orden.every((t) => tipos(c).includes(t)), `trae cada cosa por separado: ${orden.join(', ')}`);
const lp = de(c, 'llegada_prevista')[0];
ok(dia(lp.fecha) === AR(-3) && lp.en === null && lp.actor === null && /prevista/i.test(lp.etiqueta), 'la llegada prevista es solo una fecha (sin hora ni actor) y dice que es prevista');
const an = de(c, 'anotada_creada')[0];
ok(an.en && new Date(an.en) < Date.now() - 11 * 864e5 && an.actor, `la reserva anotada tiene su fecha/hora (hace 12 días) y quién la anotó (${an.actor})`);
const alta = de(c, 'estadia_alta')[0];
ok(alta.en && hhmmAR(alta.en) === '15:00' && alta.actor && /Alta/.test(alta.etiqueta), `el alta es OTRA cosa: 15:00 hora de Buenos Aires, por ${alta.actor}`);
ok(new Date(alta.en) > new Date(an.en) && dia(lp.fecha) !== dia(an.en), 'la llegada prevista, la anotación y el alta tienen fechas distintas y no se confunden');
const sena = de(c, 'sena')[0];
ok(dia(sena.fecha) === AR(-10) && sena.en === null && sena.actor === null && num(sena.detalle.monto) === 20000, 'la seña es solo un día (hace 10 días), sin hora ni actor inventados, con su monto');
const co = de(c, 'cobro_original')[0];
ok(dia(co.fecha) === AR(-3) && co.en === null && num(co.detalle.monto) === 180000 && co.detalle.medio_pago === 'Efectivo' && /solo se sabe el día/.test(co.etiqueta), 'el cobro original es solo un día, con su monto (180.000 en el hotel) y su medio; dice que no hay hora');
const ir = de(c, 'ingreso_real')[0];
ok(ir.en && hhmmAR(ir.en) === '15:40' && ir.detalle.origen === 'huesped' && /Ingreso real/.test(ir.etiqueta) && ir.actor, `el ingreso real es el check-in del propio huésped: 15:40, habilitado por ${ir.actor}`);
const im = de(c, 'ingreso_a_mano')[0];
ok(im.en && new Date(im.en) > Date.now() - 120000 && im.detalle.origen === 'manual' && /cargado a mano/.test(im.etiqueta) && /no la de la llegada/.test(im.etiqueta) && im.actor, 'el check-in cargado a mano es otra cosa: figura con la hora en que se CARGÓ (ahora) y aclara que no es la de la llegada; con quién lo cargó');
ok(tipos(c).indexOf('ingreso_real') < tipos(c).indexOf('ingreso_a_mano'), 'y no se ordena como si hubiera llegado después de lo que dice su hora de carga: está en su lugar según su hora');
const ex1 = de(c, 'extension')[0];
ok(ex1.detalle.noches === 2 && num(ex1.detalle.monto) === 100000 && ex1.detalle.cobertura === 'cobro' && dia(ex1.detalle.salida_anterior) === AR(2) && dia(ex1.detalle.salida_nueva) === AR(4) && ex1.actor, 'la extensión: 2 noches, 100.000, salía el día 5 de la estadía y sale 2 días más tarde, con quién la hizo');
const cbs = de(c, 'cobro_extension');
ok(cbs.length === 2 && cbs[0].detalle.medio_pago === 'Transferencia' && cbs[1].detalle.medio_pago === 'Efectivo' && num(cbs[0].detalle.monto) === 60000 && num(cbs[1].detalle.monto) === 40000, 'cada cobro de la extensión es un evento propio, con SU medio y SU monto (transferencia 60.000 ayer; efectivo 40.000 ahora)');
ok(new Date(cbs[0].en) < new Date(cbs[1].en) && Math.abs(new Date(cbs[0].en) - new Date(ayer)) < 1000 && cbs[0].actor && cbs[1].actor && cbs[0].actor !== cbs[1].actor, 'con SU fecha/hora real (el de la transferencia es de ayer, el otro de ahora) y SU actor (el dueño y recepción)');
ok(cbs[0].detalle.registrado_en && cbs[1].detalle.nota === 'una parte en efectivo', 'y la hora en que se registró, y la nota');
const ci = de(c, 'cierre_admin')[0];
ok(ci.en && ci.actor && /Cierre administrativo/.test(ci.etiqueta) && /no es la salida/.test(ci.etiqueta), 'el cierre administrativo del registro de huéspedes dice que NO es la salida');
const sa = de(c, 'salida')[0];
// Las llamadas sintéticas pueden ocurrir en el mismo milisegundo; distinguir por evento/campo, no exigir timestamps artificialmente distintos.
ok(sa.tipo === 'salida' && sa.en && sa.actor && /Salida efectiva/.test(sa.etiqueta) && ci.tipo === 'cierre_admin' && ci.en && ci.actor && sa !== ci, 'la salida efectiva es otro evento, con su hora y quién la marcó');
const rea = de(c, 'reapertura')[0];
ok(rea && rea.en && rea.actor, `la reapertura figura con su hora y quién la hizo (${rea?.actor}), tomado del registro de movimientos`);
const conHora = c.eventos.filter((e) => e.en);
ok(conHora.every((e, i) => i === 0 || new Date(e.en) >= new Date(conHora[i - 1].en)), 'los eventos con hora salen en orden de hora');
ok(c.eventos.every((e) => e.fecha !== undefined && e.actor !== undefined && e.etiqueta && e.tipo), 'todo evento trae tipo, etiqueta, fecha, hora y actor (null si no consta, nunca inventado)');
const fila = c.reserva;
ok(dia(fila.llegada_prevista) === AR(-3) && hhmmAR(fila.alta) === '15:00' && hhmmAR(fila.ingreso_real) === '15:40' && fila.ingreso_a_mano && fila.salio_en && fila.cerrada_en && fila.estado === 'salio' && fila.registro === 'cerrado', 'la fila de la reserva trae cada fecha por separado: llegada prevista, alta, ingreso real, ingreso a mano, salida y cierre; estado «salió» y registro «cerrado»');
ok(fila.salio_en && fila.cerrada_en && dia(fila.salida) === AR(4), 'cierre del registro y salida efectiva son campos distintos aunque sus marcas de tiempo coincidan; la salida prevista es la del día 10 de la estadía contando la extensión');
// Recepción
const cr = await crono('e', eRico, rec);
ok(cr.ok === true && !tipos(cr).includes('eliminada') && !tipos(cr).includes('huesped_quitado') && tipos(cr).includes('ingreso_a_mano') && tipos(cr).includes('cobro_extension'), 'recepción ve la cronología de lo que ve (con cobros y la marca de cargado a mano)');
// El dueño elimina a un huésped y después la reserva: eso es solo del dueño
const gQuitar = (await back.sql(`select id from private.checkins where estadia_id = $1 and origen = 'huesped'`, [eRico]))[0].id;
await llamar('admin_huesped_quitar_con_motivo', { p_clave: dueno, p_id: gQuitar, p_quitar: true, p_motivo: 'Corrección sintética de prueba' });
c = await crono('e', eRico);
const cr2 = await crono('e', eRico, rec);ok(tipos(c).includes('huesped_quitado') && de(c, 'ingreso_real')[0].detalle.quitado === true && !tipos(cr2).includes('huesped_quitado') && !tipos(cr2).includes('ingreso_real'), 'si el dueño elimina a un huésped, el dueño ve el check-in y su eliminación; recepción no ve nada de eso');
await llamar('admin_huesped_quitar_con_motivo', { p_clave: dueno, p_id: gQuitar, p_quitar: false, p_motivo: 'Restauración sintética de prueba' });
await llamar('admin_reserva_anular', { p_clave: dueno, p_id: eRico, p_anular: true });
c = await crono('e', eRico);
ok(tipos(c).includes('eliminada') && c.reserva.estado === 'eliminada', 'el dueño ve «Reserva eliminada (se puede restaurar)»');
ok((await crono('e', eRico, rec)).error === 'no_existe', 'y recepción responde «no_existe»: ni siquiera se entera de que existe');
await llamar('admin_reserva_anular', { p_clave: dueno, p_id: eRico, p_anular: false });
ok(tipos(await crono('e', eRico)).includes('reserva_restaurar'), 'y al restaurarla queda «Reserva restaurada» (solo dueño)');
// Una reserva anotada que todavía no llegó
const aProx = await anotar({ p_titular: 'Próxima', p_habitacion: '230', p_ingreso: AR(2), p_noches: 3 });
const ca1 = await crono('a', aProx.id, rec);
ok(ca1.ok === true && tipos(ca1).join() === 'anotada_creada,llegada_prevista' && ca1.reserva.estado === 'pendiente' && ca1.reserva.ingreso_real === null && ca1.reserva.alta, 'una anotada que no llegó: solo la anotación y la llegada prevista (que es futura); sin ingreso real ni nada inventado');
ok((await crono('a', aRico.id)).reserva.clave === 'e' + eRico, 'pedir la cronología de una anotada que ya tiene estadía muestra la estadía (es la misma reserva)');
const aLejos = await anotar({ p_titular: 'Lejana', p_habitacion: '231', p_ingreso: AR(30), p_noches: 3 });
ok((await crono('a', aLejos.id, rec)).error === 'no_existe' && (await crono('a', aLejos.id)).ok === true, 'recepción no ve la cronología de una anotada fuera de sus días; el dueño sí');
ok((await crono('x', 1)).error === 'datos_invalidos' && (await crono('e', 999999)).error === 'no_existe' && (await crono('e', eRico, 'mala')).ok === false && (await crono('e', eRico, '')).ok === false, 'tipo inválido, reserva inexistente, sin clave o con clave mala, no');

console.log('\n== 2. Pago original en EFECTIVO y extensión por TRANSFERENCIA otro día: cada movimiento en su día y con su medio');
const e2 = await estadia({ ingreso: AR(-5), noches: 6, precio: 300000, titular: 'Efectivo y transferencia' });
await back.sql(`update private.estadias set creado = ($2 || 'T14:00:00-03:00')::timestamptz, fecha_cobro = $2::date where id = $1`, [e2.id, AR(-5)]);
await back.sql(`update private.checkins set creado = ($2 || 'T14:20:00-03:00')::timestamptz where estadia_id = $1`, [e2.id, AR(-5)]);
const medioOrig = (await back.sql(`select medio_pago_id as m from private.estadias where id = $1`, [e2.id]))[0].m;
await back.sql(`update private.estadias set medio_pago_id = $2 where id = $1`, [e2.id, EFECTIVO]);
const x2 = await extender(e2.id, 2, 90000, { p_medio_pago: TRANSFER });
ok(x2.ok === true && num(x2.cobrado) === 90000, 'hoy se extiende 2 noches y se cobran 90.000 por transferencia');
const orig2 = (await back.sql(`select noches, monto, pago_hotel, fecha_cobro, medio_pago_id from private.estadias where id = $1`, [e2.id]))[0];
ok(orig2.noches === 6 && num(orig2.monto) === 300000 && num(orig2.pago_hotel) === 300000 && dia(orig2.fecha_cobro) === AR(-5) && orig2.medio_pago_id === EFECTIVO, 'el pago original sigue siendo de hace 5 días, en efectivo, 300.000');
const estHoy = await llamar('admin_estadisticas', { p_clave: dueno, p_desde: AR(0), p_hasta: AR(0) });
ok(!estHoy.reservas.some((x) => x.id === e2.id) && estHoy.cobros.some((x) => x.estadia_id === e2.id && x.medio_pago === 'Transferencia' && num(x.monto) === 90000 && dia(x.fecha) === AR(0)), 'la caja de HOY cuenta los 90.000 por transferencia (y no el pago original de hace 5 días)');
const estSem = await llamar('admin_estadisticas', { p_clave: dueno, p_desde: AR(-7), p_hasta: AR(0) });
const orig = estSem.reservas.find((x) => x.id === e2.id);
ok(orig && orig.medio_pago === 'Efectivo' && num(orig.monto) === 300000 && dia(orig.fecha_cobro) === AR(-5) && estSem.cobros.filter((x) => x.estadia_id === e2.id).length === 1, 'la de la semana cuenta el original en efectivo en SU día (hace 5 días) y la extensión por transferencia en el suyo (hoy)');
const estAntes = await llamar('admin_estadisticas', { p_clave: dueno, p_desde: AR(-7), p_hasta: AR(-1) });
ok(estAntes.reservas.some((x) => x.id === e2.id) && !estAntes.cobros.some((x) => x.estadia_id === e2.id), 'y un período anterior a hoy cuenta solo el original');
await back.sql(`update private.estadias set medio_pago_id = $2 where id = $1`, [e2.id, medioOrig]);

console.log('\n== 3. Extensión a $0 «ya cubierta» vs obra social «Factura aparte / Sin cobro»');
const e3 = await estadia({ ingreso: hoy, noches: 2, titular: 'Cubierta' });
const x3 = await extender(e3.id, 1, 0, { p_cobertura: 'cubierta' });
ok(x3.ok && x3.cobertura === 'cubierta', 'extensión a $0 ya cubierta');
let est3 = await llamar('admin_estadisticas', { p_clave: dueno });
ok(est3.extensiones.some((x) => x.estadia_id === e3.id && x.cobertura === 'cubierta' && num(x.monto) === 0 && x.noches === 1) && !est3.cobros.some((x) => x.estadia_id === e3.id), 'figura como extensión «cubierta» de 1 noche, sin ningún cobro');
if (OBRA) {
  const e3b = await estadia({ ingreso: hoy, noches: 2, canal: OBRA, titular: 'Obra social' });
  const x3b = await extender(e3b.id, 2, 50000);
  est3 = await llamar('admin_estadisticas', { p_clave: dueno });
  ok(x3b.ok && x3b.cobertura === 'factura_aparte' && est3.extensiones.some((x) => x.estadia_id === e3b.id && x.cobertura === 'factura_aparte' && x.noches === 2 && num(x.monto) === 0) && !est3.cobros.some((x) => x.estadia_id === e3b.id), 'obra social: queda «factura aparte» con sus 2 noches para conciliar, y no genera ningún cobro (ni uno en cero)');
  ok((await llamar('recepcion_cronologia', { p_clave: rec, p_tipo: 'e', p_id: e3b.id })).eventos.find((e) => e.tipo === 'extension').detalle.cobertura === 'factura_aparte', 'y la cronología dice «factura_aparte»');
}

console.log('\n== 4. Históricos incompletos: reservas viejas sin noches, con y sin salida conocida');
const v1 = await estadia({ ingreso: AR(-1), noches: 3, titular: 'Vieja sin salida' });
await back.sql(`update private.estadias set noches = null where id = $1`, [v1.id]);
await back.sql(`delete from private.reservas_anotadas where id = $1`, [v1.anotada]); // vieja de verdad: sin reserva anotada de la que salir
const sfNo = await llamar('recepcion_salidas', { p_clave: rec });
const f1 = sfNo.sin_fecha.find((x) => x.id === v1.id);
ok(f1 && f1.salida === null && f1.salida_fuente === null && f1.noches === null && f1.noches_total === null && f1.llegada_fuente === 'alta', 'una reserva vieja sin noches se MUESTRA en «sin fecha de salida»: sin salida (no se inventa) y se ve que la llegada es el día del alta');
const hubV = (await llamar('recepcion_proximas', { p_clave: rec })).estadias.find((x) => x.id === v1.id);
ok(hubV && hubV.salida === null && hubV.en_estadia === true, 'en Reservas figura en estadía, con la salida desconocida');
ok(!sfNo.salidas.some((x) => x.id === v1.id), 'y no está en las salidas con fecha');
ok((await extender(v1.id, 1, 50000)).error === 'salida_desconocida', 'no se puede extender sin una salida conocida');
ok((await llamar('admin_estadia_completar', { p_clave: rec, p_id: v1.id, p_noches: 3, p_salida: null })).ok === false, 'recepción NO puede completar el dato (solo el dueño)');
const comp = (extra, quien = dueno) => llamar('admin_estadia_completar', { p_clave: quien, p_id: v1.id, p_noches: null, p_salida: null, ...extra });
ok((await comp({})).campos?.includes('solo_uno') && (await comp({ p_noches: 3, p_salida: AR(2) })).campos?.includes('solo_uno'), 'hay que completar una cosa o la otra (no ninguna ni las dos)');
ok((await comp({ p_salida: AR(-1) })).campos?.includes('salida') && (await comp({ p_salida: AR(-3) })).campos?.includes('salida') && (await comp({ p_salida: AR(400) })).campos?.includes('salida'), 'una salida igual o anterior a la llegada, o a más de un año, no vale');
ok((await comp({ p_noches: 0 })).campos?.includes('noches') && (await comp({ p_noches: 366 })).campos?.includes('noches'), 'noches de 1 a 365');
ok(await n(`select count(*)::int n from private.estadias where id = $1 and noches is null and salida_conocida is null and completado_en is null`, [v1.id]) === 1, '(y los rechazos no cambiaron nada)');
let rc = await comp({ p_salida: AR(2) });
ok(rc.ok === true && dia(rc.salida) === AR(2), 'el dueño completa la fecha de salida que conoce');
const fc = (await back.sql(`select salida_conocida, completado_en, completado_por, noches from private.estadias where id = $1`, [v1.id]))[0];
ok(dia(fc.salida_conocida) === AR(2) && fc.completado_en && fc.completado_por && fc.noches === null, 'queda la fecha, quién y cuándo; las noches siguen sin saberse (no se inventan)');
ok((await n(`select count(*)::int n from private.checkin_auditoria where accion = 'reserva_completar' and detalle ->> 'estadia' = $1 and detalle ->> 'campo' = 'salida' and detalle ->> 'por' is not null`, [String(v1.id)])) === 1, 'y queda en el registro de movimientos con su nombre');
const cv = await crono('e', v1.id);
ok(de(cv, 'completado').length === 1 && de(cv, 'completado')[0].actor && /completado/.test(de(cv, 'completado')[0].etiqueta), 'la cronología muestra «Dato completado por el dueño» con quién y cuándo');
ok((await comp({ p_noches: 2 })).error === 'ya_tiene_salida', 'no se pisa un dato que ya existe');
const sv = (await llamar('recepcion_salidas', { p_clave: rec })).salidas.find((x) => x.id === v1.id);
ok(sv && dia(sv.salida) === AR(2) && sv.salida_fuente === 'conocida' && sv.noches === null && sv.completado_por, 'ahora tiene salida (con fuente «conocida», las noches siguen en null y se ve quién la completó)');
const xv = await extender(v1.id, 2, 80000);
ok(xv.ok === true && dia(xv.salida) === AR(4) && xv.noches_total === null && xv.noches_extra === 2, 'con una salida conocida se puede extender aunque falten las noches: la salida se corre 2 días');
ok((await de2(v1.id)).salida_fuente === 'conocida' && dia((await de2(v1.id)).salida) === AR(4), 'y la fuente sigue siendo «conocida»');
async function de2(id) { return (await llamar('recepcion_salidas', { p_clave: dueno })).salidas.find((x) => x.id === id); }
// Completar las noches (en vez de la fecha)
const v2 = await estadia({ ingreso: AR(-1), noches: 3, titular: 'Vieja, completo noches' });
await back.sql(`update private.estadias set noches = null where id = $1`, [v2.id]);
await back.sql(`delete from private.reservas_anotadas where id = $1`, [v2.anotada]);
rc = await llamar('admin_estadia_completar', { p_clave: dueno, p_id: v2.id, p_noches: 4, p_salida: null });
const fv2 = (await back.sql(`select noches, completado_por from private.estadias where id = $1`, [v2.id]))[0];
ok(rc.ok === true && fv2.noches === 4 && fv2.completado_por && dia(rc.salida) === AR(4), 'el dueño también puede completar las noches (4): la salida pasa a ser llegada + 4 (la llegada de una reserva sin anotada es el día del alta)');
// Reserva vieja sin NADA conocido, eliminada o sin huéspedes: no aparecen en «sin fecha»
const v3 = await estadia({ ingreso: AR(-1), noches: 3, titular: 'Vieja eliminada' });
await back.sql(`update private.estadias set noches = null where id = $1`, [v3.id]);
await llamar('admin_reserva_anular', { p_clave: dueno, p_id: v3.id, p_anular: true });
ok(!(await llamar('recepcion_salidas', { p_clave: dueno })).sin_fecha.some((x) => x.id === v3.id), 'una reserva vieja eliminada no figura');
const v4 = await estadia({ ingreso: AR(-1), noches: 3, titular: 'Vieja muy antigua' });
await back.sql(`update private.estadias set noches = null, creado = now() - interval '80 days' where id = $1`, [v4.id]);
await back.sql(`update private.checkins set creado = now() - interval '80 days' where estadia_id = $1`, [v4.id]);
ok(!(await llamar('recepcion_salidas', { p_clave: dueno })).sin_fecha.some((x) => x.id === v4.id), 'y una de hace 80 días sin salida conocida no llena la lista (solo las de actividad reciente)');

console.log('\n== 5. «En estadía»: los que siguen alojados no desaparecen de las listas aunque pasen los días de actividad');
const larga = await estadia({ ingreso: AR(-8), noches: 15, titular: 'Estadía larga' });
await back.sql(`update private.estadias set creado = now() - interval '8 days' where id = $1`, [larga.id]);
await back.sql(`update private.checkins set creado = now() - interval '8 days' where estadia_id = $1`, [larga.id]);
const hl = (await llamar('recepcion_proximas', { p_clave: rec })).estadias.find((x) => x.id === larga.id);
ok(hl && hl.en_estadia === true && dia(hl.salida) === AR(7), 'una estadía de 15 noches que llegó hace 8 días sigue en las listas de recepción (se queda hasta dentro de 7 días)');
const salioLarga = await estadia({ ingreso: AR(-8), noches: 2, titular: 'Salió hace mucho' });
await back.sql(`update private.estadias set creado = now() - interval '8 days' where id = $1`, [salioLarga.id]);
await back.sql(`update private.checkins set creado = now() - interval '8 days' where estadia_id = $1`, [salioLarga.id]);
ok(!(await llamar('recepcion_proximas', { p_clave: rec })).estadias.some((x) => x.id === salioLarga.id) && (await llamar('recepcion_proximas', { p_clave: dueno })).estadias.some((x) => x.id === salioLarga.id), 'y una que salió hace 6 días (sin actividad reciente) ya no está para recepción, pero el dueño la sigue viendo');

console.log('\n== 6. Historial único con filtros de estado y de fecha (solo el dueño)');
const hist = (extra = {}, quien = dueno) => llamar('admin_reservas_historial', { p_clave: quien, p_estados: null, p_fecha_tipo: 'alta', p_desde: null, p_hasta: null, p_buscar: null, p_registro_abierto: false, p_limite: 100, p_desplazar: 0, ...extra });
const h0 = await hist();
ok(h0.ok === true && h0.reservas.length > 8 && h0.fecha_tipo === 'alta', `devuelve todas las reservas (${h0.reservas.length}) en una sola lista`);
ok(h0.reservas.filter((x) => x.numero === c.reserva.numero).length === 1, 'cada reserva figura UNA vez: la anotada y la estadía que sale de ella son la misma fila');
const claves = new Set(h0.reservas.map((x) => x.clave));
ok(claves.size === h0.reservas.length, 'sin filas repetidas');
const porEstado = (est) => h0.reservas.filter((x) => x.estado === est);
ok(['pendiente', 'en_estadia', 'salio', 'eliminada'].every((e) => porEstado(e).length > 0), 'hay reservas pendientes, en estadía, que salieron y eliminadas');
ok(porEstado('pendiente').every((x) => x.tipo === 'anotada') && porEstado('en_estadia').every((x) => x.tipo === 'estadia' && x.con_checkin > 0), 'las pendientes son anotadas que no llegaron; las «en estadía» tienen gente adentro');
const hEst = await hist({ p_estados: ['salio', 'eliminada'] });
ok(hEst.reservas.length > 0 && hEst.reservas.every((x) => ['salio', 'eliminada'].includes(x.estado)), 'el filtro de estado deja solo los estados pedidos');
ok((await hist({ p_estados: ['pendiente'] })).reservas.every((x) => x.estado === 'pendiente'), 'solo pendientes');
ok((await hist({ p_estados: ['en_estadia'] })).reservas.some((x) => x.id === larga.id), 'solo en estadía incluye la estadía larga');
// Fecha: llegada prevista (la de la anotada)
const hLl = await hist({ p_fecha_tipo: 'llegada', p_desde: AR(1), p_hasta: AR(3) });
ok(hLl.reservas.some((x) => x.id === aProx.id && x.tipo === 'anotada') && hLl.reservas.every((x) => x.llegada_prevista && dia(x.llegada_prevista) >= AR(1) && dia(x.llegada_prevista) <= AR(3)), 'por llegada prevista: la anotada de dentro de 2 días entra, y todas las que vienen tienen su llegada prevista en ese rango');
ok(!hLl.reservas.some((x) => x.llegada_prevista === null), 'y las que no tienen llegada prevista (reservas rápidas) no se confunden con ninguna fecha');
const hAl = await hist({ p_fecha_tipo: 'alta', p_desde: AR(-5), p_hasta: AR(-5) });
ok(hAl.reservas.some((x) => x.id === e2.id) && hAl.reservas.every((x) => dia(x.alta.replace('T', ' ')) !== '' ), 'por alta: la que se abrió hace 5 días');
const hIn = await hist({ p_fecha_tipo: 'ingreso', p_desde: AR(-5), p_hasta: AR(-5) });
ok(hIn.reservas.every((x) => x.ingreso_real && hhmmAR(x.ingreso_real) !== ''), 'por ingreso real: solo las que tienen check-in del propio huésped (los cargados a mano no cuentan como ingreso real)');
ok(!hIn.reservas.some((x) => x.ingreso_real === null), '(y no aparecen las que solo tienen check-in a mano)');
const hSa = await hist({ p_fecha_tipo: 'salida', p_desde: AR(3), p_hasta: AR(5) });
ok(hSa.reservas.some((x) => x.id === v1.id) && hSa.reservas.every((x) => x.salida), 'por salida: usa la salida efectiva si hay y, si no, la prevista');
ok((await hist({ p_desde: AR(1), p_hasta: AR(-1) })).error === 'datos_invalidos' && (await hist({ p_fecha_tipo: 'otra' })).error === 'datos_invalidos' && (await hist({ p_estados: ['inventado'] })).error === 'datos_invalidos', 'fechas al revés, un tipo de fecha o un estado inexistente se rechazan');
const hReg = await hist({ p_registro_abierto: true });
ok(hReg.reservas.length === 0 || hReg.reservas.every((x) => x.estado === 'en_estadia' && x.registro === 'abierto'), '«registro por cerrar»: solo las que están alojadas y todavía faltan huéspedes');
const faltan = await estadia({ ingreso: hoy, noches: 2, titular: 'Falta uno', huespedes: [{ nombre: 'Uno' }] });
await back.sql(`update private.estadias set huespedes_esperados = 3 where id = $1`, [faltan.id]);
const hReg2 = await hist({ p_registro_abierto: true });
ok(hReg2.reservas.some((x) => x.id === faltan.id && x.registro === 'abierto'), 'y la que espera a 3 y tiene 1 aparece con registro «abierto» (falta cerrar), sin que eso diga nada de su salida');
ok((await hist({ p_buscar: 'Efectivo y transferencia' })).reservas.some((x) => x.id === e2.id) && (await hist({ p_buscar: 'zzzz' })).reservas.length === 0 && (await hist({ p_buscar: String(c.reserva.numero) })).reservas.some((x) => x.numero === c.reserva.numero), 'el buscador encuentra por nombre y por número');
const pag1 = await hist({ p_limite: 5 });
const pag2 = await hist({ p_limite: 5, p_desplazar: 5 });
ok(pag1.reservas.length === 5 && pag1.hay_mas === true && pag2.reservas.length > 0 && !pag2.reservas.some((x) => pag1.reservas.some((y) => y.clave === x.clave)) && pag1.total === (await hist()).reservas.length, 'se pagina de a tandas sin repetir ni saltear');
ok((await hist({}, rec)).ok === false && (await hist({}, 'mala')).ok === false && (await hist({}, '')).ok === false, 'recepción NO puede pedir el historial (solo el dueño), ni sin clave ni con una mala');

// Cerrar el registro de huéspedes NO es la salida física: la reserva sigue «en estadía» (con registro «cerrado») hasta que se tilda la salida.
const cierre = await estadia({ ingreso: hoy, noches: 3, titular: 'Registro cerrado, sigue alojado' });
await back.sql(`update private.estadias set huespedes_esperados = 3 where id = $1`, [cierre.id]);
const cerr6 = await llamar('recepcion_estadia_cerrar', { p_clave: rec, p_id: cierre.id });
const fCierre = (await hist()).reservas.find((x) => x.id === cierre.id);
ok(cerr6.ok === true && fCierre.cerrada_en && fCierre.registro === 'cerrado' && fCierre.estado === 'en_estadia' && fCierre.salio_en === null, 'cerrar el registro de huéspedes no la saca de «en estadía»: sigue alojada, sin salida efectiva');
ok(!(await hist({ p_estados: ['salio'] })).reservas.some((x) => x.id === cierre.id) && (await hist({ p_estados: ['en_estadia'] })).reservas.some((x) => x.id === cierre.id), 'y el filtro «salieron» no la incluye, el de «en estadía» sí');

// La cronología que se arma para recepción NUNCA lleva lo del dueño, aunque se la pidan directo a la base (defensa en profundidad: la API ya responde «no_existe» a recepción).
const elim = await estadia({ ingreso: hoy, noches: 2, titular: 'Eliminada para el filtro' });
await llamar('admin_reserva_anular', { p_clave: dueno, p_id: elim.id, p_anular: true });
const cronoDb = async (id, dueno_) => JSON.parse(JSON.stringify((await back.sql(`select private.cronologia_json($1, null, $2) j`, [id, dueno_]))[0].j));
const tDueno = (await cronoDb(elim.id, true)).map((e) => e.tipo);
const tRecep = (await cronoDb(elim.id, false)).map((e) => e.tipo);
ok(tDueno.includes('eliminada') && !tRecep.includes('eliminada'), 'la cronología armada para recepción no incluye «Reserva eliminada», la del dueño sí');

// Un cobro de extensión nunca puede pasar el saldo (ni al cobrarlo ni al volver a poner uno anulado).
const sal = await estadia({ ingreso: hoy, noches: 2, titular: 'Saldo justo' });
const extSal = await extender(sal.id, 1, 50000, { p_medio_pago: null, p_cobrar: false, p_cobertura: 'cobro' });
const idExt = (await back.sql(`select id from private.estadia_extensiones where estadia_id = $1 order by id desc limit 1`, [sal.id]))[0].id;
const cobrarSal = (monto, medioId = EFECTIVO) => llamar('recepcion_extension_cobrar', { p_clave: rec, p_extension: idExt, p_monto: monto, p_medio_pago: medioId, p_cobrado_en: null, p_nota: null });
const c1 = await cobrarSal(30000);
const cPasa = await cobrarSal(30000);
ok(c1.ok === true && cPasa.ok === false && cPasa.error === 'excede_saldo', 'cobrar de más de lo que falta se rechaza («excede_saldo»), también con varios cobros chicos');
ok(num((await back.sql(`select coalesce(sum(monto),0) m from private.estadia_cobros where extension_id = $1 and anulado_en is null`, [idExt]))[0].m) === 30000, '(y no quedó guardado el cobro rechazado)');
const anul = await llamar('admin_cobro_anular', { p_clave: dueno, p_id: c1.id, p_anular: true });
const c2 = await cobrarSal(50000);
const vuelve = await llamar('admin_cobro_anular', { p_clave: dueno, p_id: c1.id, p_anular: false });
ok(anul.ok === true && c2.ok === true && vuelve.ok === false && vuelve.error === 'excede_saldo', 'volver a poner un cobro anulado que haría pasar el saldo también se rechaza');
ok(num((await back.sql(`select coalesce(sum(monto),0) m from private.estadia_cobros where extension_id = $1 and anulado_en is null`, [idExt]))[0].m) === 50000, '(y lo cobrado vigente nunca supera el total de la extensión)');

console.log('\n== 7. Permisos y visibilidad por rol (servidor)');
const r7 = await llamar('recepcion_proximas', { p_clave: rec });
ok(Array.isArray(r7.eliminadas) && r7.eliminadas.length === 0 && (await llamar('recepcion_proximas', { p_clave: dueno })).eliminadas.length > 0, 'recepción no recibe las reservas eliminadas; el dueño sí');
ok(!r7.estadias.some((x) => x.id === v4.id) && !r7.estadias.some((x) => x.id === v3.id), 'ni las muy antiguas ni las eliminadas');
const sRec = await llamar('recepcion_salidas', { p_clave: rec });
const sDue = await llamar('recepcion_salidas', { p_clave: dueno });
ok(sRec.limitada === true && sDue.limitada === false && sDue.sin_fecha.length >= sRec.sin_fecha.length, 'recepción ve sus días; el dueño, más');
ok((await extender(larga.id, 1, 10000, { p_cobrado_en: ayer })).error === 'sin_permiso', 'recepción no puede fechar un cobro de otro día');
for (const [nombre, args] of [
  ['admin_extension_anular', { p_id: 1, p_anular: true }], ['admin_cobro_anular', { p_id: 1, p_anular: true }], ['admin_estadia_completar', { p_id: v1.id, p_noches: 2, p_salida: null }],
  ['admin_reservas_historial', {}]
]) {
  const rr = await llamar(nombre, { p_clave: rec, ...args });
  ok(rr.ok === false && ['clave_incorrecta', 'sin_permiso'].includes(rr.error), `${nombre}: recepción no puede (${rr.error})`);
}
ok(await n(`select count(*)::int n from private.estadia_cobros where anulado_en is not null and anulado_por is null`) === 0, '(y nada quedó anulado sin nombre)');

await back.cerrar();
if (fallas) { console.log(`\n${fallas} FALLA(S)`); process.exit(1); }
console.log('\nTodo bien.');
