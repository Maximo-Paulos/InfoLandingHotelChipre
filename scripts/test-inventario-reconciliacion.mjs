// Vista de conciliación owner-only y estrictamente de solo lectura, con datos sintéticos.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let fails = 0;
const ok = (v, m) => { console.log(`${v ? 'OK    ' : 'FALLA '}${m}`); if (!v) fails++; };
try {
  await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await b.exec(`insert into private.habitaciones_fisicas(habitacion) values ('R-OCUPADA'),('R-SUCIA'),('R-LIMPIA'),('R-CONFLICTO'),('R-VACIA');`);
  const day = (await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
  await b.exec(`insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('R-OCUPADA',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}',now()),
      ('R-SUCIA',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}'::date-1,now()-interval '1 day'),
      ('R-LIMPIA',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}'::date-1,now()-interval '1 day'),
      ('R-CONFLICTO',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}',now()),
      ('R-CONFLICTO',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}',now());
    update private.estadias set salio_en=now()-interval '2 hours' where habitacion in ('R-SUCIA','R-LIMPIA');
    insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      select id,'{}'::jsonb,'{"aceptado":true}'::jsonb,habitacion,id from private.estadias where habitacion in ('R-OCUPADA','R-CONFLICTO');
    insert into private.habitaciones_limpiezas(habitacion_id,estadia_id,salida_verificada_en,limpiada_en,limpiada_por)
      select h.id,e.id,e.salio_en,e.salio_en+interval '1 hour','Fixture' from private.estadias e join private.habitaciones_fisicas h on h.habitacion=e.habitacion where e.habitacion='R-LIMPIA';
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa)
      values('NO-EN-PADRON',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}');
    insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
      values('fixture','Anotada sintética','${day}',1,'T-NOPAD',1,1,0,0);`);
  const owner = await b.llamar('admin_inventario_reconciliar', { p_clave: CLAVE_ADMIN });
  ok(owner.ok && owner.solo_lectura && owner.habilitado === false, 'dueño recibe preview explícitamente de solo lectura y piloto apagado');
  const state = Object.fromEntries(owner.habitaciones.map(h => [h.habitacion, h.estado_derivado]));
  ok(state['R-OCUPADA'] === 'ocupada', 'check-in real sin checkout deriva Ocupada');
  ok(state['R-SUCIA'] === 'falta_limpiar', 'checkout nuevo sin limpieza verificada deriva Falta limpiar');
  ok(state['R-LIMPIA'] === 'limpia_verificada', 'solo limpieza ligada al último checkout deriva Limpieza verificada');
  ok(state['R-CONFLICTO'] === 'conflicto' && owner.habitaciones.find(h=>h.habitacion==='R-CONFLICTO').estadias_activas===2, 'dos estadías activas en la misma habitación quedan como conflicto, no se elige una');
  ok(state['R-VACIA'] === 'sin_evidencia', 'una habitación sin registros no se declara libre sin evidencia');
  ok(owner.codigos_sin_habitacion.some(x=>x.habitacion_registrada==='NO-EN-PADRON'), 'estadia con código desconocido se señala sin asignarla a otra habitación');
  ok(owner.reservas_sin_habitacion.some(x=>x.habitacion_registrada==='T-NOPAD'), 'reserva anotada desconocida también se señala');
  const rec = await b.llamar('admin_inventario_reconciliar', { p_clave: CLAVE_RECEPCION });
  ok(!rec.ok, 'una clave de recepción no puede consultar esta conciliación owner-only');
  ok((await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado===false, 'consulta no guarda estados ni activa piloto');
} catch(e) { console.error('ERROR prueba de conciliación:',e.message); fails++; }
finally { await b.cerrar(); }
if(fails) process.exit(1);
console.log('Pruebas sintéticas de conciliación: OK');
