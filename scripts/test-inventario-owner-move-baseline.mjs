// Movimiento de habitación owner-only y primer corte de inspección en PGlite desechable.
import {iniciarBackend,CLAVE_ADMIN,CLAVE_RECEPCION,SQL_RECEPCION} from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW='1';const b=await iniciarBackend({puerto:0,estadias:true});let errors=0;
const ok=(v,m)=>{console.log(`${v?'OK    ':'FALLA '}${m}`);if(!v)errors++};
try{
 await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
 const duenoToken=(await b.llamar('sesion_entrar',{p_clave:CLAVE_ADMIN})).token;
 const day=(await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
 const next=(await b.sql(`select to_char('${day}'::date+60,'YYYY-MM-DD') d`))[0].d;
 await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values
  ('MV-OLD','lista',now(),'fixture'),('MV-DEST','lista',now(),'fixture'),('MV-CONF','lista',now(),'fixture');
 update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,cobertura_desde='${day}'::date-2,cobertura_hasta_exclusiva='${next}' where id=1;
 update private.inventario_config set habilitado=true where id=1;
 insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
 values('MV-OLD',90000,'ARS',1,current_date,'Fixture',50000,2,2,1,'${day}',now());
 insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
 select 62001,'{}'::jsonb,'{"aceptado":true}'::jsonb,'MV-OLD',id from private.estadias where habitacion='MV-OLD';`);
 const stay=(await b.sql("select id from private.estadias where habitacion='MV-OLD'"))[0].id;
 const evBefore=(await b.sql(`select estado_operativo from private.habitaciones_fisicas where habitacion='MV-OLD'`))[0].estado_operativo;
 ok(evBefore==='ocupada','el estado inicial se sincroniza desde estadía con check-in real');
 const directCorrection=await b.llamar('recepcion_estadia_habitacion_corregir',{p_clave:duenoToken,p_id:stay,p_habitacion:'MV-DEST'});
 ok(directCorrection.error==='inventario_movimiento_requiere_operacion_owner'&&(await b.sql('select habitacion from private.estadias where id=$1',[stay]))[0].habitacion==='MV-OLD','con inventario activo, la RPC de corrección no evita el movimiento owner-only ni deja cambios parciales');
 const denied=await b.llamar('admin_estadia_habitacion_mover',{p_clave:CLAVE_RECEPCION,p_estadia_id:stay,p_habitacion_destino:'MV-DEST',p_motivo:'Cambio por necesidad'});
 ok(!denied.ok&&(await b.sql('select habitacion from private.estadias where id=$1',[stay]))[0].habitacion==='MV-OLD','recepción no mueve estadías existentes ni deja cambios parciales');
 const moved=await b.llamar('admin_estadia_habitacion_mover',{p_clave:CLAVE_ADMIN,p_estadia_id:stay,p_habitacion_destino:'MV-DEST',p_motivo:'Ajuste operativo fixture'});
 ok(moved.ok&&moved.habitacion==='MV-DEST','el dueño mueve la estadía activa después de validar destino y motivo');
 const stayAfter=(await b.sql('select habitacion,monto,pago_hotel,noches from private.estadias where id=$1',[stay]))[0];
 ok(stayAfter.habitacion==='MV-DEST'&&Number(stayAfter.monto)===90000&&Number(stayAfter.pago_hotel)===50000&&stayAfter.noches===2,'el movimiento conserva identidad, tarifa, pago y noches');
 const guestAfter=(await b.sql('select habitacion from private.checkins where estadia_id=$1',[stay]))[0].habitacion;
 const statuses=Object.fromEntries((await b.sql("select habitacion,estado_operativo from private.habitaciones_fisicas where habitacion in ('MV-OLD','MV-DEST')")).map(x=>[x.habitacion,x.estado_operativo]));
 ok(guestAfter==='MV-DEST'&&statuses['MV-OLD']==='falta_limpiar'&&statuses['MV-DEST']==='ocupada','los huéspedes siguen en la misma estadía; habitación anterior queda para limpiar y destino ocupada');
 const aud=(await b.sql("select count(*)::int n from private.habitaciones_eventos where tipo='reserva' and nuevo->>'estadia_id'=$1",[String(stay)]))[0].n;
 ok(aud===2,'las dos habitaciones conservan auditoría cruzada del movimiento');
 const oldBefore=(await b.sql('select habitacion from private.estadias where id=$1',[stay]))[0].habitacion;
 await b.exec(`insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
 values('MV-CONF',40000,'ARS',1,current_date,'Fixture',40000,1,2,1,'${day}',now());
 insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
 select 62002,'{}'::jsonb,'{"aceptado":true}'::jsonb,'MV-CONF',id from private.estadias where habitacion='MV-CONF';`);
 const conflict=await b.llamar('admin_estadia_habitacion_mover',{p_clave:CLAVE_ADMIN,p_estadia_id:stay,p_habitacion_destino:'MV-CONF',p_motivo:'Prueba de conflicto'});
 ok(!conflict.ok&&(await b.sql('select habitacion from private.estadias where id=$1',[stay]))[0].habitacion===oldBefore,'un destino no disponible bloquea el movimiento sin modificar la estadía');
 const preview=await b.llamar('admin_inventario_reconciliar',{p_clave:CLAVE_ADMIN});
 ok(preview.ok&&preview.inspeccion_inicial_desde&&preview.habitaciones.some(h=>h.habitacion==='MV-OLD'&&h.estado_derivado==='falta_limpiar'),'el preview distingue estado actual post-corte y conserva la fecha de primera inspección');
 // Checkout before the recorded first-inspection cut is treated as unknown historical state, not auto-dirty.
 await b.exec(`update private.estadias set salio_en=(select inspeccion_inicial_desde from private.inventario_config where id=1)-interval '1 second',salio_por='Fixture' where id=${stay};`);
 const historic=await b.llamar('admin_inventario_reconciliar',{p_clave:CLAVE_ADMIN});
 ok(historic.habitaciones.find(h=>h.habitacion==='MV-DEST')?.estado_derivado==='revision_inicial','una salida previa al primer corte pide inspección inicial, no afirma que la habitación siga sucia');
 // Salida vigente incluye noches extendidas; movimiento no debe sumarlas dos veces.
 await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values ('MV-EXT-OLD','lista',now(),'fixture'),('MV-EXT-DEST','lista',now(),'fixture');
 insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
 values('MV-EXT-OLD',50000,'ARS',1,current_date,'Fixture',50000,1,1,1,'${day}',now());
 insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
 select 62003,'{}'::jsonb,'{"aceptado":true}'::jsonb,'MV-EXT-OLD',id from private.estadias where habitacion='MV-EXT-OLD';`);
 const extStay=(await b.sql("select id from private.estadias where habitacion='MV-EXT-OLD'"))[0].id;
 const baseOut=(await b.sql("select private.estadia_salida($1)::text d",[extStay]))[0].d;
 await b.exec(`insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por,nota,salida_anterior)
 values(${extStay},1,0,'ARS','cubierta','Fixture','Extensión sintética','${baseOut}');
 insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
 values('Fixture','Reserva después de extensión','${baseOut}'::date+1,1,'MV-EXT-DEST',1,1,0,0);`);
 const extOut=(await b.sql("select private.estadia_salida($1)::text d",[extStay]))[0].d;
 ok(extOut===`${baseOut.slice(0,8)}${String(Number(baseOut.slice(8))+1).padStart(2,'0')}`,'la salida prevista ya incluye exactamente una noche extendida');
 const extMove=await b.llamar('admin_estadia_habitacion_mover',{p_clave:CLAVE_ADMIN,p_estadia_id:extStay,p_habitacion_destino:'MV-EXT-DEST',p_motivo:'Mover fixture extendido'});
 ok(extMove.ok&&extMove.habitacion==='MV-EXT-DEST','movimiento permite checkout a las 10 antes de la reserva que entra a las 14, sin sumar dos veces la extensión');
}catch(e){console.error('ERROR movimiento/primer corte:',e.message);errors++}finally{await b.cerrar()}
if(errors)process.exit(1);console.log('Pruebas sintéticas movimiento/corte: OK');
