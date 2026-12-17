// Selección de habitaciones para el intervalo completo y activación protegida en PGlite desechable.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW='1'; const b=await iniciarBackend({puerto:0,estadias:true}); let n=0;
const ok=(v,m)=>{console.log(`${v?'OK    ':'FALLA '}${m}`);if(!v)n++};
try{
  await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const day=(await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
  const cat=(await b.sql("select id from private.catalogo where tipo='categoria' and activo order by orden limit 1"))[0].id;
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por,categoria_referencia_id)
    values('SEL-LIBRE','lista',now(),'fixture',${cat}),('SEL-OCUPADA','ocupada',now(),'fixture',null),('SEL-FUERA','fuera_servicio',now(),'fixture',null);
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
      values('SEL-OCUPADA',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}',now());
    insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
      values('fixture','bloqueo intervalo',('${day}'::date+5),1,'SEL-LIBRE',1,1,0,0);
    update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,cobertura_desde='${day}',cobertura_hasta_exclusiva='${day}'::date+90 where id=1;`);
  const unconfirmed=await b.llamar('admin_inventario_config_guardar',{p_clave:CLAVE_ADMIN,p_habilitado:true,p_padron_confirmado:true,p_reservas_revisadas:true,p_cobertura_desde:day,p_cobertura_hasta_exclusiva:`${day.slice(0,4)}-${day.slice(5,7)}-${day.slice(8,10)}`});
  // Invalid end date/interval must never enable; use a syntactically valid but empty range for explicit rejection.
  ok(!unconfirmed.ok && (await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado===false,'no se puede activar con intervalo de cobertura inválido');
  const next=(await b.sql(`select to_char('${day}'::date+90,'YYYY-MM-DD') d`))[0].d;
  const active=await b.llamar('admin_inventario_config_guardar',{p_clave:CLAVE_ADMIN,p_habilitado:true,p_padron_confirmado:true,p_reservas_revisadas:true,p_cobertura_desde:day,p_cobertura_hasta_exclusiva:next});
  ok(active.ok && active.habilitado,'el dueño puede habilitar solo después de revisar padrón, reservas y cobertura; categorías físicas siguen opcionales');
  const roomId=(await b.sql("select id from private.habitaciones_fisicas where habitacion='SEL-OCUPADA'"))[0].id;
  const tagged=await b.llamar('admin_inventario_categoria_guardar',{p_clave:CLAVE_ADMIN,p_id:roomId,p_categoria_id:cat,p_motivo:'Referencia física fixture'});
  const taggedLabel=(await b.sql("select c.nombre from private.habitaciones_fisicas h join private.catalogo c on c.id=h.categoria_referencia_id where h.id=$1",[roomId]))[0].nombre;
  ok(tagged.ok&&taggedLabel,'el dueño puede asignar una categoría física de referencia independiente de categoría vendida');
  const staffTag=await b.llamar('admin_inventario_categoria_guardar',{p_clave:CLAVE_RECEPCION,p_id:roomId,p_categoria_id:null,p_motivo:'Cambio sintético'});
  ok(!staffTag.ok,'recepción no puede modificar la categoría de referencia del padrón');
  const available=await b.llamar('inventario_selector_habitaciones',{p_clave:CLAVE_ADMIN,p_desde:`${day.slice(0,4)}-${day.slice(5,7)}-${day.slice(8,10)}`,p_noches:1});
  ok(available.ok&&available.habilitado&&available.habitaciones[0].habitacion==='SEL-LIBRE'&&available.habitaciones[0].disponible,'selector devuelve libre primero y expone categoría física solo como etiqueta');
  const free=(await b.sql(`select to_char('${day}'::date+3,'YYYY-MM-DD') d`))[0].d;
  const interval=await b.llamar('inventario_selector_habitaciones',{p_clave:CLAVE_ADMIN,p_desde:free,p_noches:4});
  ok(!interval.habitaciones.find(x=>x.habitacion==='SEL-LIBRE').disponible,'selector valida todos los días de la estadía y rechaza un cruce al final del intervalo');
  const own=(await b.sql("select id from private.reservas_anotadas where titular='bloqueo intervalo'"))[0].id;
  const edited=await b.llamar('inventario_selector_habitaciones',{p_clave:CLAVE_ADMIN,p_desde:(await b.sql(`select to_char('${day}'::date+4,'YYYY-MM-DD') d`))[0].d,p_noches:2,p_excluir_anotada:own});
  ok(edited.habitaciones.find(x=>x.habitacion==='SEL-LIBRE').disponible,'al editar una reserva, el selector excluye solo esa misma identidad para que no se bloquee a sí misma');
  const future=(await b.sql(`select to_char('${day}'::date+2,'YYYY-MM-DD') d`))[0].d;
  const occupied=await b.llamar('inventario_selector_habitaciones',{p_clave:CLAVE_ADMIN,p_desde:future,p_noches:1});
  ok(occupied.habitaciones.find(x=>x.habitacion==='SEL-OCUPADA').disponible,'habitación ocupada hoy puede reservarse para fecha futura no superpuesta');
  const staff=await b.llamar('inventario_selector_habitaciones',{p_clave:CLAVE_RECEPCION,p_desde:future,p_noches:1});
  ok(staff.ok,'recepción puede consultar opciones; el guardado vuelve a validar server-side por intervalo');
  const off=await b.llamar('admin_inventario_config_guardar',{p_clave:CLAVE_ADMIN,p_habilitado:false,p_padron_confirmado:true,p_reservas_revisadas:true,p_cobertura_desde:day,p_cobertura_hasta_exclusiva:next});
  ok(off.ok&&!off.habilitado,'dueño puede apagar el inventario sin borrar padrón, categorías o reservas');
  const rollback=await(await import('node:fs/promises')).readFile(new URL('../supabase/migrations/20261217020000_inventario_selector_activacion.rollback.sql',import.meta.url),'utf8');
  await b.exec(rollback);
  const rollbackState=(await b.sql(`select to_regprocedure('public.inventario_selector_habitaciones(text,date,integer,bigint,bigint,boolean)') is null selector_removed,
    exists(select 1 from information_schema.columns where table_schema='private' and table_name='habitaciones_fisicas' and column_name='categoria_referencia_id') category_retained,
    (select count(*)::int from private.habitaciones_fisicas) room_count`))[0];
  ok(rollbackState.selector_removed&&rollbackState.category_retained&&rollbackState.room_count===3,'rollback retira endpoints nuevos solo con el switch apagado y conserva etiquetas/padrón');
}catch(e){console.error('ERROR prueba selector/activación:',e.message);n++}finally{await b.cerrar()}
if(n)process.exit(1);console.log('Pruebas sintéticas selector/activación: OK');
