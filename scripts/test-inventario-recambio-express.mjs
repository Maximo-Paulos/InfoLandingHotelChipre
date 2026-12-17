// Recambio mismo día: solo owner confirma checkout y crea reserva anotada en PGlite desechable.
import {iniciarBackend,CLAVE_ADMIN,CLAVE_RECEPCION,SQL_RECEPCION} from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW='1';const b=await iniciarBackend({puerto:0,estadias:true});let errors=0;
const ok=(v,m)=>{console.log(`${v?'OK    ':'FALLA '}${m}`);if(!v)errors++};
try{
 await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
 const rec=(await b.llamar('sesion_entrar',{p_clave:CLAVE_RECEPCION})).token;
 const owner=(await b.llamar('sesion_entrar',{p_clave:CLAVE_ADMIN})).token;
 const day=(await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
 const prev=(await b.sql(`select to_char('${day}'::date-1,'YYYY-MM-DD') d`))[0].d;
 const next=(await b.sql(`select to_char('${day}'::date+30,'YYYY-MM-DD') d`))[0].d;
 const cat=(await b.sql("select min(id) id from private.catalogo where tipo='categoria'"))[0].id;
 await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values ('RX-1','lista',now(),'Fixture');
 update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,cobertura_desde='${prev}'::date,cobertura_hasta_exclusiva='${next}' where id=1;
 update private.inventario_config set habilitado=true where id=1;
 insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
 values('RX-1',120000,'ARS',1,current_date,'Fixture',120000,1,1,1,'${prev}',now()-interval '1 day');
 insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
 select 62010,'{"nombre":"Fixture"}'::jsonb,'{"aceptado":true}'::jsonb,'RX-1',id from private.estadias where habitacion='RX-1';`);
 const stay=(await b.sql("select id from private.estadias where habitacion='RX-1'"))[0].id;
 const payload={p_estadia_id:stay,p_motivo:'Confirmo que el huésped ya se retiró',p_titular:'Reserva posterior',p_ingreso:day,p_habitacion:'RX-1',p_noches:1,p_categoria:cat,p_canal:1,p_huespedes:1,p_efectivo:50000,p_transferencia:null,p_usd:null,p_sena:0,p_fecha_sena:null,p_nota:'Recambio fixture'};
 const denied=await b.llamar('admin_estadia_checkout_y_anotar',{p_clave:rec,...payload});
 const before=(await b.sql('select salio_en from private.estadias where id=$1',[stay]))[0];
 ok(!denied.ok&&!before.salio_en,'recepción no confirma el checkout ni crea reserva stage');
 const done=await b.llamar('admin_estadia_checkout_y_anotar',{p_clave:owner,...payload});
 const after=(await b.sql('select salio_en,salio_por from private.estadias where id=$1',[stay]))[0];
 const staged=(await b.sql('select id,estadia_id,habitacion,fecha_ingreso,cancelada_en from private.reservas_anotadas where titular=$1',['Reserva posterior']))[0];
 const guests=(await b.sql('select count(*)::int n from private.checkins where estadia_id=$1 and quitado_en is null',[stay]))[0].n;
 const state=(await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='RX-1'"))[0].estado_operativo;
 ok(done.ok&&done.checkout_registrado&&done.checkin_realizado===false&&!!after.salio_en&&!!after.salio_por,'el dueño registra checkout real y auditoría');
 ok(staged&&Number(staged.id)===Number(done.reserva_anotada_id)&&staged.estadia_id==null&&staged.habitacion==='RX-1'&&(staged.fecha_ingreso instanceof Date?staged.fecha_ingreso.toISOString():String(staged.fecha_ingreso)).slice(0,10)===day,'la nueva reserva queda anotada/asignada, no como check-in');
 ok(guests===1&&state==='falta_limpiar','se conserva el huésped anterior y el cuarto queda pendiente de limpieza');
 const twice=await b.llamar('admin_estadia_checkout_y_anotar',{p_clave:owner,...payload});
 ok(!twice.ok&&twice.error==='salida_no_disponible'&&(await b.sql("select count(*)::int n from private.reservas_anotadas where titular='Reserva posterior'"))[0].n===1,'reintento no duplica checkout ni reserva');
 const cat2=cat;
 await b.exec(`update private.inventario_config set habilitado=false where id=1;
 insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values ('RX-2','lista',now(),'Fixture');
 insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo,sena)
 values('Fixture','Conflicto previo','${day}',1,'RX-2',${cat2},1,1,60000,0);
 insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
 values('RX-2',60000,'ARS',1,current_date,'Fixture',60000,1,1,1,'${prev}',now()-interval '1 day');
 insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
 select 62011,'{"nombre":"Fixture2"}'::jsonb,'{"aceptado":true}'::jsonb,'RX-2',id from private.estadias where id=(select max(id) from private.estadias where habitacion='RX-2');
 update private.inventario_config set habilitado=true where id=1;`);
 const second=(await b.sql("select id from private.estadias where habitacion='RX-2' and salio_en is null"))[0].id;
 let fail; try { fail=await b.llamar('admin_estadia_checkout_y_anotar',{p_clave:owner,...payload,p_estadia_id:second,p_habitacion:'RX-2',p_titular:'Debe fallar'}); } catch(e) { fail={error:e.codigo||e.message}; }
 const still=(await b.sql('select salio_en from private.estadias where id=$1',[second]))[0].salio_en;
 ok(!fail.ok&&!still&&(await b.sql("select count(*)::int n from private.reservas_anotadas where titular='Debe fallar'"))[0].n===0,'si hay colisión no se registra checkout ni reserva parcial');
}catch(e){console.error('ERROR recambio express:',e.message);errors++}finally{await b.cerrar()}
if(errors)process.exit(1);console.log('Pruebas sintéticas recambio express: OK');
