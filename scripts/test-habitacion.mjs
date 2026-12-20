// Corrección de habitación sobre estadías sintéticas; no conecta con servicios externos.
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import fs from 'node:fs';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
const back = await iniciarBackend({ puerto: 54471, estadias: true });
await back.exec(fs.readFileSync(new URL('../supabase/migrations/20261222020000_corregir_habitacion_reserva_anotada.sql', import.meta.url), 'utf8'));
await back.sql(`update private.checkin_config set activo = true, dias_recepcion = 10, edicion_activa = true, edicion_min = 10 where id = 1`);
await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
const llamar = (n, a) => back.llamar(n, a);
const rec = (await llamar('sesion_entrar', { p_clave: CLAVE_RECEPCION })).token;
const dueno = (await llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
const idDe = async (tipo, nombre) => (await back.sql(`select id from private.catalogo where tipo=$1 and nombre=$2`, [tipo, nombre]))[0].id;
const canal = await idDe('canal', 'Directo');
const categoria = await idDe('categoria', 'Doble');
const medio = (await back.sql(`select id from private.medios_pago where nombre='Efectivo'`))[0].id;
const nueva = async (habitacion, quien = rec) => {
  const r = await llamar('recepcion_reserva_nueva', {
    p_clave: quien, p_habitacion: habitacion, p_monto: 120000, p_moneda: 'ARS', p_medio_pago: medio,
    p_fecha: hoy, p_pago_hotel: 90000, p_fecha_sena: hoy, p_noches: 3, p_canal: canal, p_categoria: categoria, p_huespedes: 2
  });
  if (!r.ok) throw new Error(`reserva sintética falló: ${r.error}`);
  return r.id;
};
const corregir = (id, habitacion, quien = rec) => llamar('recepcion_estadia_habitacion_corregir', { p_clave: quien, p_id: id, p_habitacion: habitacion });
const crono = (id, quien = dueno) => llamar('recepcion_cronologia', { p_clave: quien, p_tipo: 'e', p_id: id });
const e105 = await nueva('105');
await nueva('106'); // destino ocupado sintético: la corrección no debe bloquearse por el solape
const anotadaE105 = (await back.sql(`insert into private.reservas_anotadas
  (cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo,sena,estadia_id)
  values ('Fixture','Reserva anotada vinculada sintética','${hoy}',3,'105',$1,$2,2,120000,90000,$3) returning id`, [categoria, canal, e105]))[0].id;

// Crea un huésped sintético y una extensión/cobro para comprobar que no se tocan.
await back.sql(`insert into private.checkins (grupo, idioma, datos, consentimiento, habitacion, estadia_id)
  values (81001, 'es', '{"nombre":"Huesped","apellido":"Sintetico"}', '{"acepta":true}', '105', $1)`, [e105]);
const cobroMedio = (await back.sql(`select id from private.medios_pago where nombre='Transferencia'`))[0].id;
const extension = (await back.sql(`insert into private.estadia_extensiones (estadia_id, noches, monto, moneda, cobertura, cargado_por, salida_anterior)
  values ($1, 1, 25000, 'ARS', 'cobro', 'Prueba', $2::date) returning id`, [e105, hoy]))[0].id;
await back.sql(`insert into private.estadia_cobros (extension_id, estadia_id, monto, moneda, medio_pago_id, cargado_por)
  values ($1, $2, 25000, 'ARS', $3, 'Prueba')`, [extension, e105, cobroMedio]);
const antes = (await back.sql(`select e.id, e.habitacion, e.monto, e.pago_hotel, e.medio_pago_id, e.fecha_cobro, e.fecha_sena, e.noches,
  (select array_agg(c.id order by c.id)::text from private.checkins c where c.estadia_id=e.id) checkins,
  (select string_agg(x.id || ':' || x.noches || ':' || x.monto || ':' || x.cobertura, ',' order by x.id) from private.estadia_extensiones x where x.estadia_id=e.id) extensiones,
  (select string_agg(c.id || ':' || c.extension_id || ':' || c.monto || ':' || c.medio_pago_id, ',' order by c.id) from private.estadia_cobros c where c.estadia_id=e.id) cobros from private.estadias e where e.id=$1`, [e105]))[0];

let r = await corregir(e105, '106');
ok(r.ok === true, 'recepción corrige 105 → 106 cuando está libre y dentro de los 10 minutos');
let despues = (await back.sql(`select e.id, e.habitacion, e.monto, e.pago_hotel, e.medio_pago_id, e.fecha_cobro, e.fecha_sena, e.noches,
  (select array_agg(c.id order by c.id)::text from private.checkins c where c.estadia_id=e.id) checkins,
  (select string_agg(x.id || ':' || x.noches || ':' || x.monto || ':' || x.cobertura, ',' order by x.id) from private.estadia_extensiones x where x.estadia_id=e.id) extensiones,
  (select string_agg(c.id || ':' || c.extension_id || ':' || c.monto || ':' || c.medio_pago_id, ',' order by c.id) from private.estadia_cobros c where c.estadia_id=e.id) cobros from private.estadias e where e.id=$1`, [e105]))[0];
ok(despues.id === antes.id && despues.habitacion === '106' && ['monto','pago_hotel','medio_pago_id','fecha_cobro','fecha_sena','noches','checkins','extensiones','cobros'].every((k) => String(despues[k]) === String(antes[k])), 'solo cambia habitación: identidad, fechas, pago original, check-in, extensión y cobro siguen iguales');
const anotadaTrasCorregir = (await back.sql(`select habitacion,fecha_ingreso,noches,precio_efectivo,sena,estadia_id,editado_por
  from private.reservas_anotadas where id=$1`, [anotadaE105]))[0];
ok(anotadaTrasCorregir.habitacion === '106' && new Date(anotadaTrasCorregir.fecha_ingreso).toISOString().slice(0, 10) === hoy
  && anotadaTrasCorregir.noches === 3 && Number(anotadaTrasCorregir.precio_efectivo) === 120000
  && Number(anotadaTrasCorregir.sena) === 90000 && Number(anotadaTrasCorregir.estadia_id) === e105
  && typeof anotadaTrasCorregir.editado_por === 'string' && anotadaTrasCorregir.editado_por.trim() !== '',
  'la corrección sincroniza solo habitación y actor en la reserva anotada ligada');
const ch = await crono(e105);
const ev = ch.eventos.find((x) => x.tipo === 'estadia_editar' && x.detalle?.habitacion_anterior);
ok(ev && ev.detalle.habitacion_anterior === '105' && ev.detalle.habitacion_nueva === '106' && ev.detalle.campos?.join() === 'habitacion' && /Recepción/.test(ev.actor ?? ''), 'Cronología registra habitación anterior/nueva y actor/rol');

// La edición general no puede utilizarse como atajo para mover habitación.
const editarGeneral = await llamar('recepcion_estadia_editar', { p_clave: rec, p_id: e105, p_habitacion: '108', p_monto: 120000, p_moneda: 'ARS', p_medio_pago: medio, p_fecha: hoy,
  p_pago_hotel: 90000, p_fecha_sena: hoy, p_noches: 3, p_canal: canal, p_categoria: categoria, p_huespedes: 2 });
ok(editarGeneral.error === 'usar_corregir_habitacion' && (await back.sql(`select habitacion from private.estadias where id=$1`, [e105]))[0].habitacion === '106', 'la edición general devuelve el flujo dedicado y no cambia la habitación');

// La corrección no bloquea por solapes; el alta conserva su validación de disponibilidad.
const objetivo = await nueva('110');
await nueva('111');
r = await corregir(objetivo, '111');
ok(r.ok === true && (await back.sql(`select habitacion from private.estadias where id=$1`, [objetivo]))[0].habitacion === '111', 'la corrección permite destino ocupado y conserva la misma reserva');
const anotada = await llamar('admin_anotada_guardar', { p_clave: dueno, p_id: null, p_titular: 'Prueba sintética', p_ingreso: hoy, p_habitacion: '112', p_noches: 3,
  p_categoria: categoria, p_canal: canal, p_huespedes: 1, p_efectivo: 1000, p_transferencia: null, p_usd: null, p_sena: 0, p_fecha_sena: null, p_nota: null });
r = await corregir(objetivo, '112');
ok(r.ok === true && (await back.sql(`select habitacion from private.estadias where id=$1`, [objetivo]))[0].habitacion === '112', 'la corrección tampoco se bloquea por una reserva anotada vigente');
await llamar('admin_anotada_cancelar', { p_clave: dueno, p_id: anotada.id, p_cancelar: true });
r = await corregir(objetivo, '112');
ok(r.ok === true, 'una reserva anotada cancelada tampoco bloquea');

// Cierre administrativo no es salida efectiva y no bloquea la corrección. Check-in y efectivo permanecen intactos.
const cerrada = await nueva('113');
await back.sql(`insert into private.checkins (grupo, idioma, datos, consentimiento, habitacion, estadia_id)
  values (81002, 'es', '{"nombre":"Huesped","apellido":"Sintetico"}', '{"acepta":true}', '113', $1)`, [cerrada]);
await llamar('recepcion_estadia_cerrar', { p_clave: rec, p_id: cerrada });
r = await corregir(cerrada, '114');
ok(r.ok === true, 'un registro de huéspedes cerrado administrativamente se puede corregir');
const completa = await nueva('132');
await back.sql(`update private.estadias set creado=now()-interval '11 minutes', huespedes_esperados=1 where id=$1`, [completa]);
await back.sql(`insert into private.checkins (grupo, idioma, datos, consentimiento, habitacion, estadia_id)
  values (81003, 'es', '{"nombre":"Huesped","apellido":"Sintetico"}', '{"acepta":true}', '132', $1)`, [completa]);
ok((await corregir(completa, '133', dueno)).ok === true, 'dueño puede corregir después de 10 minutos con check-in completo');

// Ventana autoritativa del servidor: exactamente 10 min está habilitado, después bloquea; el dueño no tiene límite.
const borde = await nueva('115');
await back.exec(`do $$ declare r json; begin
  update private.estadias set creado=now()-interval '10 minutes' where id=${borde};
  r := private.estadia_habitacion_corregir('Recepción sintética', false, ${borde}, '116');
  if not coalesce((r->>'ok')::boolean, false) then raise exception 'borde exacto denegado: %', r; end if;
end $$;`);
ok(true, 'recepción puede corregir exactamente en el límite de 10:00 según el reloj del servidor');
const sqlNuevo = fs.readFileSync(new URL('../supabase/estadias.sql', import.meta.url), 'utf8');
const rpcHabitacion = sqlNuevo.slice(sqlNuevo.indexOf('create or replace function private.estadia_habitacion_corregir'), sqlNuevo.indexOf('create or replace function public.recepcion_estadia_habitacion_corregir'));
ok(rpcHabitacion.includes("now() > e.creado + make_interval(mins => cfg.edicion_min)"), 'el borde exacto sigue habilitado por comparación estricta en el servidor (no >=)');
await back.sql(`update private.estadias set creado=now()-interval '10 minutes 1 second' where id=$1`, [borde]);
ok((await corregir(borde, '117')).error === 'fuera_de_tiempo', 'servidor bloquea recepción al pasar el límite exacto');
ok((await corregir(borde, '117', dueno)).ok === true, 'dueño puede corregir después del límite');
const cerradaVieja = await nueva('118');
await back.sql(`update private.estadias set creado=now()-interval '20 minutes' where id=$1`, [cerradaVieja]);
ok((await corregir(cerradaVieja, '119')).error === 'fuera_de_tiempo', 'ventana de recepción sí se aplica a reserva rápida');
const invalid = await corregir(cerradaVieja, 'no habitación', dueno);
ok(invalid.error === 'datos_invalidos' || invalid.error === 'habitacion_invalida', 'habitación malformada es rechazada');

// Cierre efectivo, anulación y datos insuficientes nunca se interpretan como una plaza libre.
const salida = await nueva('120');
await back.sql(`update private.estadias set salio_en=now() where id=$1`, [salida]);
ok((await corregir(salida, '121', dueno)).error === 'habitacion_estadia_salio', 'salida efectiva impide cambiar habitación aunque sea el dueño');
const anulada = await nueva('122');
await llamar('admin_reserva_anular', { p_clave: dueno, p_id: anulada, p_anular: true });
ok((await corregir(anulada, '123', dueno)).error === 'reserva_anulada', 'reserva anulada no se puede mover');
const yaSalio = await nueva('127');
await back.sql(`update private.estadias set salio_en=(now() at time zone 'America/Argentina/Buenos_Aires')::date - 1 where id=$1`, [yaSalio]);
const futura = await nueva('128');
ok((await corregir(futura, '127', dueno)).ok === true, 'una estadía con salida efectiva anterior no bloquea el destino');
const ocupanteIncierto = await nueva('130');
await back.sql(`update private.estadias set noches=null, salida_conocida=null where id=$1`, [ocupanteIncierto]);
const paraIncierto = await nueva('131');
ok((await corregir(paraIncierto, '130', dueno)).ok === true, 'fechas destino desconocidas no bloquean la corrección manual de habitación');
const desconocida = await nueva('124');
await back.sql(`update private.estadias set noches=null, salida_conocida=null where id=$1`, [desconocida]);
ok((await corregir(desconocida, '125', dueno)).ok === true, 'la corrección permite el cambio aunque no haya fechas propias para evaluar solape');

// La autorización la evalúa el servidor aunque alguien invoque directamente el RPC.
ok((await llamar('recepcion_estadia_habitacion_corregir', { p_clave: 'clave incorrecta', p_id: e105, p_habitacion: '126' })).ok === false, 'clave inválida no puede usar el endpoint');

const reservasUi = fs.readFileSync(new URL('../src/checkin/Reservas.jsx', import.meta.url), 'utf8');
const panelUi = fs.readFileSync(new URL('../src/checkin/Recepcion.jsx', import.meta.url), 'utf8');
const planillaUi = fs.readFileSync(new URL('../src/checkin/Planilla.jsx', import.meta.url), 'utf8');
const movilUi = fs.readFileSync(new URL('../src/checkin/ListaHuespedes.jsx', import.meta.url), 'utf8');
const editorUi = fs.readFileSync(new URL('../src/checkin/ReservaForm.jsx', import.meta.url), 'utf8');
const apiUi = fs.readFileSync(new URL('../src/checkin/checkinApi.js', import.meta.url), 'utf8');
ok(reservasUi.includes('Corregir reserva') && !reservasUi.includes('Corregir habitación') && panelUi.includes('onGuardarSoloHabitacion'), 'Reservas tiene una sola acción; el editor evita guardar habitación y otros campos parcialmente');
ok(planillaUi.includes('onEditarReserva') && !planillaUi.includes('onCorregirHabitacionReserva') && movilUi.includes('Corregir reserva') && !movilUi.includes('Corregir habitación'), 'Huéspedes expone una sola acción de corrección en desktop y móvil');
ok(editorUi.includes('Guardar solo habitación') && apiUi.includes("p_habitacion: habitacion"), 'el editor conserva los demás cambios visibles y usa la RPC dedicada para habitación');
ok(editorUi.includes('inicial?.noche_operativa || inicial?.fecha_ingreso || v.fecha'), 'el selector de habitación al editar parte de la noche operativa, no de una fecha de cobro distinta');
ok(editorUi.includes('Medio de pago guardado (no disponible)') && editorUi.includes('RpcHttpError') && editorUi.includes('No se pudo confirmar el guardado'), 'el editor no muestra un medio undefined y distingue fallos HTTP de resultado no confirmado');
ok(apiUi.includes('deReservaEdicion') && apiUi.includes('p_llegada_real') && apiUi.includes('recepcion_estadia_editar'), 'los RPC de edición excluyen la hora de llegada que solo acepta el RPC de alta');

await back.cerrar();
if (fallas) { console.log(`\n${fallas} FALLA(S)`); process.exit(1); }
console.log('\nTodo bien.');
