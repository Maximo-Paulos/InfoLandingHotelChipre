// Regresión sintética de la ampliación por media jornada. Corre sobre PGlite desechable.
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { extensionesTexto } from '../src/checkin/salidas.js';

process.env.INVENTARIO_PREVIEW = '1';
let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
const back = await iniciarBackend({ puerto: 54398, estadias: true });
await back.sql(`update private.checkin_config set activo=true,usos_max=20 where id=1`);
await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
const llamar = (n, a) => back.llamar(n, a);
const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
const ayer = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
const anoche = ayer(hoy);
const ahoraIso = new Date().toISOString();
const manana = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
const idDe = async (tipo, nombre) => (await back.sql('select id from private.catalogo where tipo=$1 and nombre=$2', [tipo, nombre]))[0].id;
const directo = await idDe('canal', 'Directo');
const obra = await idDe('canal', 'Obra social');
const cat = await idDe('categoria', 'Doble');
const nueva = async (habitacion, llegada, canal = directo, monto = canal === obra ? 0 : 100000, noches = 1) => llamar('recepcion_reserva_nueva', {
  p_clave: CLAVE_RECEPCION, p_habitacion: habitacion, p_monto: monto, p_pago_hotel: monto, p_moneda: monto ? 'ARS' : null,
  p_medio_pago: monto ? 2 : null, p_fecha: hoy, p_fecha_sena: null, p_noches: noches, p_canal: canal, p_categoria: cat,
  p_huespedes: 1, p_llegada_real: llegada
});
const huesped = (id, hab) => back.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
  values(1,'{}'::jsonb,'{"aceptado":true}'::jsonb,$1,$2)`, [hab, id]);
const checkEn = (d, h = '14:00:00') => `${d}T${h}-03:00`;

console.log('\n== Piloto apagado y permisos');
const reserva = await nueva('701', checkEn(anoche));
await huesped(reserva.id, '701');
const normal = await nueva('706', checkEn(anoche)); await huesped(normal.id, '706');
const choque = await nueva('703', checkEn(anoche)); await huesped(choque.id, '703');
// Una anotada con ingreso hoy representa de forma estable una entrada posterior a las 05:00,
// incluso si la suite se ejecuta antes del corte y las rápidas corresponden a la noche anterior.
const entraAnotada = await llamar('admin_anotada_guardar', { p_clave: CLAVE_ADMIN, p_id: null, p_titular: 'Entrada fixture', p_ingreso: hoy, p_habitacion: '703', p_noches: 1, p_categoria: cat, p_canal: directo, p_huespedes: 1, p_efectivo: 100000, p_transferencia: null, p_usd: null, p_sena: 0, p_fecha_sena: null, p_nota: null });
if (!entraAnotada?.ok) throw new Error(`No se pudo preparar la reserva entrante sintética: ${entraAnotada?.error}`);
const entra = await llamar('admin_checkin_manual_anotada', { p_clave: CLAVE_ADMIN, p_anotada: entraAnotada.id, p_huespedes: [{ nombre: 'Entrante', apellido: 'Fixture' }], p_forma: 'efectivo', p_medio_pago: 2 });
if (!entra?.ok) throw new Error(`No se pudo preparar la entrada sintética: ${entra?.error}`);
const desconocida = await nueva('704', checkEn(anoche)); await huesped(desconocida.id, '704');
await back.sql(`insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,canal_id,huespedes_esperados)
  values('704',0,'ARS',2,$1,'Fixture',0,$2,1)`, [hoy, directo]);
let r = await llamar('recepcion_media_jornada', { p_clave: CLAVE_RECEPCION, p_id: reserva.id, p_hora: '16:00', p_monto: 25000, p_moneda: 'ARS' });
ok(r.error === 'media_jornada_apagada', 'la operación falla cerrada con el piloto apagado');
ok((await back.sql('select count(*)::int n from private.estadia_extensiones'))[0].n === 0, 'no hubo escritura al intentar con el piloto apagado');
const extensionNormal = await llamar('recepcion_estadia_extender_moneda', { p_clave: CLAVE_RECEPCION, p_id: normal.id, p_noches: 1, p_monto: 30000, p_moneda: 'ARS', p_medio_pago: 2, p_nota: 'flujo habitual sintético', p_cobertura: 'cobro', p_cobrar: false, p_cobrado_en: null });
ok(extensionNormal.ok && extensionNormal.noches_total === 2, 'la extensión habitual sigue funcionando igual con ambos pilotos apagados');
r = await llamar('admin_media_jornada_config', { p_clave: CLAVE_RECEPCION, p_habilitada: true });
ok(r?.ok !== true, 'recepción no puede activar el piloto');
r = await llamar('admin_media_jornada_config', { p_clave: CLAVE_ADMIN, p_habilitada: true });
ok(r.ok && r.habilitada, 'el dueño puede activar deliberadamente el piloto de prueba');

console.log('\n== Media jornada, pago original y extensión convertida');
const original = (await back.sql('select id,monto::numeric m,pago_hotel::numeric p,noches from private.estadias where id=$1', [reserva.id]))[0];
r = await llamar('recepcion_media_jornada_estado', { p_clave: CLAVE_RECEPCION, p_id: reserva.id });
ok(r.ok && r.habilitada && r.jornada == null, 'la recepción consulta estado sin PII y no hay jornada previa');
let mj = await llamar('recepcion_media_jornada', { p_clave: CLAVE_RECEPCION, p_id: reserva.id, p_hora: '16:00', p_monto: 25000, p_moneda: 'ARS', p_nota: 'fixture sintético' });
ok(mj.ok && mj.salida === hoy && mj.salida_hora === '16:00:00' && mj.cobrado === 0 && mj.saldo === 25000, 'registra salida prevista hoy a las 16:00 y deja el importe pendiente');
let fila = (await back.sql('select tipo,noches,monto::numeric monto,cobertura from private.estadia_extensiones where id=$1', [mj.id]))[0];
ok(fila.tipo === 'media_jornada' && fila.noches === 0 && Number(fila.monto) === 25000 && fila.cobertura === 'cobro', 'la línea propia tiene cero noches, tarifa separada y no genera cobro');
let salida = await llamar('recepcion_salidas', { p_clave: CLAVE_RECEPCION });
let item = salida.salidas.find((x) => x.id === reserva.id);
ok(item?.salida === hoy && item.salida_hora === '16:00:00', 'Salidas presenta la fecha y hora nuevas desde el RPC usado por la app');
let nuevaBloqueada = false;
try { await nueva('701', ahoraIso); } catch (e) { nuevaBloqueada = String(e?.message).includes('jornada_reserva_conflicto'); }
ok(nuevaBloqueada && (await back.sql("select count(*)::int n from private.estadias where habitacion='701'"))[0].n === 1, 'el servidor impide que una tercera reserva nueva se cruce con la media jornada, sin escritura parcial');
r = await llamar('recepcion_extension_cobrar', { p_clave: CLAVE_RECEPCION, p_extension: mj.id, p_monto: 10000, p_medio_pago: 2 });
ok(r.ok && Number(r.cobrado) === 10000 && Number(r.saldo) === 15000, 'el cobro se registra después, enlazado a esta media jornada');
const pagosOriginal = (await back.sql('select count(*)::int n from private.estadia_cobros where estadia_id=$1 and extension_id is null', [reserva.id]))[0].n;
const convertido = await llamar('recepcion_media_jornada_noche', { p_clave: CLAVE_RECEPCION, p_jornada_id: mj.id, p_precio_noche: 40000, p_moneda: 'ARS', p_nota: 'upgrade sintético' });
ok(convertido.ok && Number(convertido.diferencia_pendiente) === 30000 && convertido.salida_hora === '10:00', 'upgrade acredita solo lo efectivamente pagado y deja diferencia pendiente');
fila = (await back.sql(`select x.tipo,x.noches,x.monto::numeric monto,x.cobertura,x.credito_jornada_id,x.salida_hora
  from private.estadia_extensiones x where x.id=(select reemplazada_por from private.estadia_extensiones where id=$1)`, [mj.id]))[0];
ok(fila?.tipo === 'noche' && fila.noches === 1 && Number(fila.monto) === 40000 && fila.cobertura === 'cobro' && Number(fila.credito_jornada_id) === Number(mj.id), 'la noche guarda la tarifa total y enlaza el pago previo sin copiar su movimiento de caja');
const estadoNoche = (await back.sql('select x.monto::numeric monto,private.extension_cobrado(x.id)::numeric cobrado,(x.monto-private.extension_cobrado(x.id))::numeric saldo from private.estadia_extensiones x where x.id=$1', [convertido.extension.id]))[0];
ok(Number(estadoNoche.monto) === 40000 && Number(estadoNoche.cobrado) === 10000 && Number(estadoNoche.saldo) === 30000, 'el saldo de la noche descuenta el pago real de la media jornada');
let errorConvertida = false;
try { await llamar('recepcion_extension_cobrar', { p_clave: CLAVE_RECEPCION, p_extension: mj.id, p_monto: 1000, p_medio_pago: 2 }); }
catch (e) { errorConvertida = String(e?.message).includes('media_jornada_convertida'); }
ok(errorConvertida, 'el servidor impide cobrar de nuevo la media jornada convertida');
const after = (await back.sql('select e.monto::numeric m,e.pago_hotel::numeric p,e.noches,private.estadia_salida(e.id)::text salida,private.estadia_hora_salida(e.id)::text hora from private.estadias e where id=$1', [reserva.id]))[0];
ok(Number(after.m) === Number(original.m) && Number(after.p) === Number(original.p) && after.noches === original.noches && after.salida === manana(hoy) && after.hora === '10:00:00', 'no cambia pago ni noches base; la salida se extiende un día a las 10:00');
ok((await back.sql('select count(*)::int n from private.estadia_cobros where estadia_id=$1 and extension_id is null', [reserva.id]))[0].n === pagosOriginal, 'el upgrade no toca los cobros originales');
r = await llamar('admin_extension_anular', { p_clave: CLAVE_ADMIN, p_id: convertido.extension.id, p_anular: true });
ok(r.ok && (await back.sql('select private.estadia_hora_salida($1)::text hora', [reserva.id]))[0].hora === '16:00:00', 'al deshacer la noche, la media jornada original vuelve a ser la hora vigente');
r = await llamar('admin_extension_anular', { p_clave: CLAVE_ADMIN, p_id: convertido.extension.id, p_anular: false });
ok(r.ok && (await back.sql('select private.estadia_hora_salida($1)::text hora', [reserva.id]))[0].hora === '10:00:00', 'al restaurar la noche, vuelve a ser el checkout vigente');

console.log('\n== Factura aparte y conflicto');
const os = await nueva('702', checkEn(anoche), obra);
await huesped(os.id, '702');
let aparte = await llamar('recepcion_media_jornada', { p_clave: CLAVE_RECEPCION, p_id: os.id, p_hora: '16:00', p_monto: 0, p_moneda: 'ARS' });
ok(aparte.ok && aparte.cobertura === 'factura_aparte' && Number(aparte.monto) === 0, 'obra social queda como Factura aparte / Sin cobro, no como cobro a $0');
ok((await back.sql('select count(*)::int n from private.estadia_cobros where extension_id=$1', [aparte.id]))[0].n === 0, 'factura aparte no crea transacción en caja');
const aparteUpgrade = await llamar('recepcion_media_jornada_noche', { p_clave: CLAVE_RECEPCION, p_jornada_id: aparte.id, p_precio_noche: null, p_moneda: 'ARS', p_nota: 'upgrade obra social sintético' });
const filaAparte = aparteUpgrade.ok ? (await back.sql('select tipo,cobertura,monto::numeric monto from private.estadia_extensiones where id=$1', [aparteUpgrade.extension.id]))[0] : null;
ok(aparteUpgrade.ok && aparteUpgrade.extension.cobertura === 'factura_aparte' && Number(filaAparte?.monto) === 0,
  'el upgrade de obra social conserva «Factura aparte / Sin cobro» en la línea de noche');
ok((await back.sql('select count(*)::int n from private.estadia_cobros where estadia_id=$1', [os.id]))[0].n === 0,
  'el upgrade de obra social tampoco crea una transacción de $0');
const antes = (await back.sql("select count(*)::int n from private.estadia_extensiones where estadia_id=$1", [choque.id]))[0].n;
r = await llamar('recepcion_media_jornada', { p_clave: CLAVE_RECEPCION, p_id: choque.id, p_hora: '16:00', p_monto: 20000, p_moneda: 'ARS' });
ok(r.error === 'jornada_reserva_conflicto', 'bloquea media jornada que se cruza con otra reserva en esa habitación');
ok((await back.sql('select count(*)::int n from private.estadia_extensiones where estadia_id=$1', [choque.id]))[0].n === antes, 'el conflicto no deja escritura parcial');

console.log('\n== Validación de fechas legadas y ventana siguiente');
const limiteUpgrade = await back.sql(`select
  private.media_jornada_upgrade_vigente('2026-12-15','2026-12-15 16:00:00'::timestamp) antes_de_la_salida,
  private.media_jornada_upgrade_vigente('2026-12-15','2026-12-16 09:59:59'::timestamp) antes_de_las_diez,
  private.media_jornada_upgrade_vigente('2026-12-15','2026-12-16 10:00:00'::timestamp) exacto_a_las_diez,
  private.media_jornada_upgrade_vigente('2026-12-15','2026-12-16 10:00:01'::timestamp) despues_de_las_diez`);
ok(limiteUpgrade[0].antes_de_la_salida && limiteUpgrade[0].antes_de_las_diez && !limiteUpgrade[0].exacto_a_las_diez && !limiteUpgrade[0].despues_de_las_diez,
  'el upgrade sigue disponible tras las 16:00 y bloquea exactamente a las 10:00 del día siguiente');
r = await llamar('recepcion_media_jornada', { p_clave: CLAVE_RECEPCION, p_id: desconocida.id, p_hora: '16:00', p_monto: 20000, p_moneda: 'ARS' });
ok(r.error === 'jornada_fecha_desconocida', 'no inventa fecha libre ante una estadía legada sin salida verificable');
const dosNoches = await nueva('705', ahoraIso, directo, 100000, 2); await huesped(dosNoches.id, '705');
// La función de fecha se fija dentro del DB efímero para probar el segundo checkout sin esperar al día siguiente.
await back.sql(`create or replace function private.media_jornada_hoy() returns date language sql stable security definer set search_path='' as $$ select '${manana(hoy)}'::date $$`);
r = await llamar('recepcion_media_jornada', { p_clave: CLAVE_RECEPCION, p_id: dosNoches.id, p_hora: '16:00', p_monto: 20000, p_moneda: 'ARS' });
ok(r.ok && r.salida === manana(hoy), 'permite la siguiente media jornada en la nueva fecha de salida prevista');
ok((await back.sql('select noches from private.estadias where id=$1', [dosNoches.id]))[0].noches === 2, 'la media jornada siguiente no cambia las dos noches pactadas');
const texto = extensionesTexto({ moneda: 'ARS', saldo_extensiones: 30000, extensiones: [
  { tipo: 'media_jornada', noches: 0, monto: 25000, cobertura: 'cobro', saldo: 0, cobrado: 10000, reemplazada: true },
  { tipo: 'noche', noches: 1, monto: 40000, cobertura: 'cobro', saldo: 30000, cobrado: 10000 }
] }, (m) => `ARS ${m}`);
ok(texto.includes('+1 noche') && !texto.includes('+0 noches') && !texto.includes('ARS 65000'), 'el resumen no duplica el importe de la media jornada convertida');
await back.cerrar();
console.log(`\n${fallas ? `${fallas} fallas` : 'Todas las comprobaciones pasaron.'}`);
if (fallas) process.exitCode = 1;
