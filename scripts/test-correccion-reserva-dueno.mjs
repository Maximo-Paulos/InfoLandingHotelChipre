import assert from 'node:assert/strict';
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
import { esquemaAnterior, migrarEditor, historialDestino } from './fixture-edicion-reservas.mjs';

process.env.INVENTARIO_PREVIEW = '1';
const db = await iniciarBackend({ puerto: 0, estadias: true });
const one = async (q, p = []) => (await db.sql(q, p))[0];
try {
  await esquemaAnterior(db);
  await db.exec("update private.checkin_config set activo=true where id=1");
  await db.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const owner = 'otro-admin-sintetico';
  await db.sql("insert into private.usuarios(alias,rol,hash_clave) values('Otro dueño','admin',extensions.crypt($1,extensions.gen_salt('bf')))", [owner]);
  const { hoy, canal, categoria } = await one(`select
    to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') hoy,
    (select id from private.catalogo where tipo='canal' and nombre='Directo') canal,
    (select id from private.catalogo where tipo='categoria' and nombre='Doble') categoria`);
  await historialDestino(db, canal, categoria, hoy);
  const nueva = { p_habitacion:'9', p_monto:1000, p_moneda:'ARS', p_medio_pago:2, p_fecha:hoy, p_noches:1,
    p_canal:canal, p_categoria:categoria, p_huespedes:1 };
  const crear = async () => {
    const r = await db.llamar('recepcion_reserva_nueva', { ...nueva, p_clave:CLAVE_RECEPCION });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.id;
  };
  const id = await crear();
  await db.sql('update private.estadias set noche_operativa=$1::date where id=$2',[hoy,id]);
  const mover = (p_id, p_clave=owner, p_habitacion='112') => db.llamar('recepcion_estadia_habitacion_corregir',{ p_clave,p_id,p_habitacion });
  const editar = (p_id, cambios={}, p_clave=owner, rpc='recepcion_estadia_editar') =>
    db.llamar(rpc,{ ...nueva,p_clave,p_id,p_habitacion:'112',p_monto:1200,...cambios });
  const estado = (id) => one('select to_jsonb(e) as datos from private.estadias e where id=$1',[id]).then(r=>r.datos);
  const flags = () => one('select habilitado,habilitada from private.inventario_config cross join private.media_jornada_config');
  assert.deepEqual(await flags(), {habilitado:false,habilitada:false});
  assert.equal((await mover(id)).error,'inventario_reserva_conflicto');
  assert.equal((await editar(id)).error,'usar_corregir_habitacion');
  console.log('Reproducido en el esquema anterior: salidas tardías y bloqueo de edición conjunta');
  await migrarEditor(db);
  const antes = await estado(id);
  for (const clave of [CLAVE_RECEPCION,'invalida',null]) {
    assert.equal((await mover(id,clave)).ok,false);
    assert.equal((await editar(id,{},clave)).ok,false);
    assert.equal((await editar(id,{},clave,'admin_estadia_editar')).ok,false);
  }
  assert.equal((await editar(id,{p_monto:-1})).error,'datos_invalidos');
  assert.deepEqual(await estado(id),antes);
  assert.equal((await mover(id)).ok,true);
  const despues = await estado(id);
  assert.equal(despues.habitacion,'112');
  for (const k of Object.keys(antes)) if (!['habitacion','editado_por','editado_en'].includes(k)) assert.deepEqual(despues[k],antes[k],k);
  const aviso = (p_habitacion, p_clave=owner) => db.llamar('admin_habitacion_salida_hoy',{p_clave,p_habitacion});
  assert.deepEqual(await aviso(' 112 '), {ok:true,salida_hoy:true});
  assert.equal((await aviso('112',CLAVE_RECEPCION)).error,'sin_permiso');
  assert.equal((await aviso('9')).salida_hoy,false);
  const viejo = (await one("select min(id) id from private.estadias where salio_en is not null")).id;
  await db.sql(`update private.estadias set habitacion='Ayer',
    salio_en=($1::date-1+time '23:59') at time zone 'America/Argentina/Buenos_Aires' where id=$2`, [hoy,viejo]);
  assert.equal((await aviso('Ayer')).salida_hoy,false);
  await db.sql(`update private.estadias set salio_en=($1::date+time '00:00') at time zone 'America/Argentina/Buenos_Aires' where id=$2`,[hoy,viejo]);
  assert.equal((await aviso('Ayer')).salida_hoy,true);
  console.log('Solo Dueño puede consultar el aviso. Se usa la medianoche argentina');

  const cerrada = await estado(viejo);
  const ficha = () => one('select to_jsonb(c) datos from private.checkins c where estadia_id=$1',[viejo]);
  const original = await ficha();
  const medio = (await one('select id from private.medios_pago where activo and id<>2 order by id limit 1')).id;
  const categoria2 = (await one("select id from private.catalogo where tipo='categoria' and activo and id<>$1 limit 1",[categoria])).id;
  const canal2 = (await one("select id from private.catalogo where tipo='canal' and activo and cobra and id<>$1 limit 1",[canal])).id;
  const cambios = {p_habitacion:'114', p_noches:3, p_monto:140, p_moneda:'USD', p_medio_pago:medio,
    p_pago_hotel:120,p_fecha_sena:hoy,p_categoria:categoria2,p_canal:canal2,p_huespedes:2};
  assert.equal((await mover(viejo,CLAVE_RECEPCION)).error,'sin_permiso');
  assert.equal((await mover(viejo)).ok,true);
  assert.equal((await editar(viejo,cambios,CLAVE_ADMIN,'admin_estadia_editar')).ok,true);
  const corregida = await estado(viejo);
  for (const k of ['habitacion','llegada_real','noche_operativa','salio_en','reabierta_en','cerrada_en']) assert.equal(corregida[k],cerrada[k],k);
  assert.deepEqual(await ficha(),original);
  for (const [k,v] of Object.entries({ monto:140, moneda:'USD', medio_pago_id:medio, pago_hotel:120, fecha_sena:hoy,
    fecha_cobro:hoy, categoria_id:categoria2, canal_id:canal2, huespedes_esperados:2, noches:3 })) assert.equal(corregida[k],v,k);
  assert.equal((await one('select habitacion_nueva from private.reserva_habitacion_historica where estadia_id=$1 order by id desc limit 1',[viejo])).habitacion_nueva,'114');
  const datosAdmin = await db.llamar('admin_huespedes',{p_clave:CLAVE_ADMIN});
  const visible = datosAdmin.huespedes.find(h => h.estadia?.id===viejo);
  assert.equal(visible.estadia.habitacion,'114');
  assert.equal(visible.estadia.habitacion_historica,'114');
  assert.equal(visible.habitacion,original.datos.habitacion);
  console.log('Una cerrada admite todos los campos del editor y conserva la ficha, el checkout y las fechas reales');

  const mixto = await crear();
  await db.sql('update private.estadias set noches=null,noche_operativa=null,llegada_real=null,salida_conocida=null where id=$1',[mixto]);
  await db.sql(`insert into private.inventario_vinculaciones_iniciales(solicitud,estadia_id,habitacion_id,habitacion_anterior,habitacion_nueva,actor,motivo)
    select 'a56b2fb3-f0c3-4822-9a3e-000000000051',$1,id,'9','9','Fixture','Prueba de edición' from private.habitaciones_fisicas where habitacion='9'`,[mixto]);
  await db.sql(`insert into private.inventario_ocupaciones_fechadas(habitacion_id,desde,hasta)
    select id,$1::date-1,$1::date+2 from private.habitaciones_fisicas where habitacion='112'`,[hoy]);
  const stock = () => one(`select (select jsonb_agg(to_jsonb(h) order by h.id) from private.habitaciones_fisicas h) habitaciones,
    (select jsonb_agg(to_jsonb(o)) from private.inventario_ocupaciones_fechadas o) ocupaciones,
    (select jsonb_agg(to_jsonb(v)) from private.inventario_vinculaciones_iniciales v) vinculos,
    (select count(*) from private.habitaciones_limpiezas) limpiezas`);
  const inventario = await stock();
  assert.equal((await editar(mixto,{p_noches:null})).ok,true);
  const legado = await estado(mixto);
  assert.equal(legado.habitacion,'112');
  assert.equal(legado.monto,1200);
  assert.equal(legado.noches,null);
  assert.equal(legado.noche_operativa,null);
  assert.equal(legado.llegada_real,null);
  assert.equal((await editar(mixto,{p_noches:4})).ok,true);
  assert.equal((await editar(mixto,{p_noches:null})).error,'datos_invalidos');
  const sinMarcas = async () => assert.equal((await one('select count(*)::int n from private.correccion_dueno_en_curso')).n,0);
  await sinMarcas();
  await assert.rejects(db.sql('update private.estadias set noches=6 where id=$1',[mixto]),/inventario_ocupada_por_fechas/);
  assert.equal((await estado(mixto)).noches,4);
  const anotada = {p_clave:CLAVE_RECEPCION,p_id:null,p_titular:'Prueba',p_ingreso:hoy,p_habitacion:'8',
    p_noches:1,p_categoria:categoria,p_canal:canal,p_huespedes:1,p_efectivo:5000};
  const alta = await db.llamar('recepcion_anotada_guardar',anotada);
  assert.equal(alta.ok,true);
  const corregir = {...anotada,p_id:alta.id,p_habitacion:'112',p_noches:2};
  assert.equal((await db.llamar('recepcion_anotada_guardar',corregir)).error,'sin_permiso');
  assert.equal((await db.llamar('recepcion_anotada_guardar',{...corregir,p_clave:owner})).ok,true);
  assert.equal((await db.llamar('admin_anotada_guardar',{...corregir,p_clave:CLAVE_ADMIN,p_noches:-1})).ok,false);
  await sinMarcas();
  const vinculada = await db.llamar('recepcion_anotada_guardar',{...anotada,p_habitacion:'8',p_titular:'Vinculada'});
  const ajena = await db.llamar('recepcion_anotada_guardar',{...anotada,p_habitacion:'8',p_titular:'Ajena'});
  const asociada = await crear();
  await db.sql('update private.reservas_anotadas set estadia_id=$1 where id=$2',[asociada,vinculada.id]);
  const extension = await one(`insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cargado_por)
    values($1,1,150,'ARS','Fixture') returning id`,[asociada]);
  await db.sql(`insert into private.inventario_reubicaciones_pendientes
    (reserva_anotada_id,estadia_id,extension_id,habitacion_origen,fecha_ingreso,noches)
    values ($1,$2,$3,'8',$4,1)`,[vinculada.id,asociada,extension.id,hoy]);
  const snapshot = () => one(`select to_jsonb(a) ajena, to_jsonb(x) extension, to_jsonb(p) pendiente
    from private.reservas_anotadas a, private.estadia_extensiones x, private.inventario_reubicaciones_pendientes p
    where a.id=$1 and x.id=$2 and p.extension_id=x.id`, [ajena.id,extension.id]);
  const previo = await snapshot();
  assert.equal((await mover(asociada)).ok,true);
  assert.equal((await one('select habitacion from private.reservas_anotadas where id=$1',[vinculada.id])).habitacion,'112');
  assert.deepEqual(await snapshot(),previo);
  await assert.rejects(db.sql("update private.reservas_anotadas set habitacion='112' where id=$1",[ajena.id]),/inventario_ocupada_por_fechas/);
  assert.deepEqual(await snapshot(),previo);
  console.log('Con ocupación fechada y pendiente se sincroniza solo la anotada vinculada, sin modificar extensión ni otra fila');
  assert.deepEqual(await stock(),inventario);
  await sinMarcas();
  for (const rol of ['anon','authenticated']) {
    const {permitido} = await one(`select bool_or(has_function_privilege($1,p.oid,'execute')) permitido
      from pg_proc p where p.pronamespace='private'::regnamespace
      and proname in ('estadia_editar','estadia_habitacion_corregir','correccion_dueno_iniciar','correccion_dueno_activa','correccion_dueno_finalizar')`, [rol]);
    assert.equal(permitido,false);
    assert.equal((await one(`select has_table_privilege($1,'private.correccion_dueno_en_curso',
      'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') permitido`,[rol])).permitido,false);
  }
  console.log('Sin fechas, con vínculo y ocupación fechada, solo el editor autorizado corrige sin alterar inventario ni limpieza');
  assert.deepEqual(await flags(), {habilitado:false,habilitada:false});
} finally { await db.cerrar(); }
