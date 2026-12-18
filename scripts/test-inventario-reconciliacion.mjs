// Vista de conciliación owner-only y pruebas sintéticas de estados derivados.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let fails = 0;
const ok = (v, m) => { console.log(`${v ? 'OK    ' : 'FALLA '}${m}`); if (!v) fails++; };
try {
  await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await b.exec(`insert into private.habitaciones_fisicas(habitacion) values ('R-OCUPADA'),('R-EXT'),('R-SUCIA'),('R-LIMPIA'),('R-CONFLICTO'),('R-VACIA');`);
  const day = (await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
  await b.exec(`insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('R-OCUPADA',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}',now()),
      ('R-EXT',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}'::date-3,now()-interval '3 days'),
      ('R-SUCIA',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}'::date-1,now()-interval '1 day'),
      ('R-LIMPIA',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}'::date-1,now()-interval '1 day'),
      ('R-CONFLICTO',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}',now()),
      ('R-CONFLICTO',0,'ARS',1,current_date,'fixture',0,1,1,1,'${day}',now());
    update private.estadias set salio_en=clock_timestamp() where habitacion in ('R-SUCIA','R-LIMPIA');
    insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      select id,'{}'::jsonb,'{"aceptado":true}'::jsonb,habitacion,id from private.estadias where habitacion in ('R-OCUPADA','R-EXT','R-CONFLICTO');
    insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por)
      select id,4,0,'ARS','cubierta','fixture' from private.estadias where habitacion='R-EXT';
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
  ok(state['R-EXT'] === 'ocupada'
    && (await b.sql(`select private.estadia_salida(id) >= '${day}'::date ok from private.estadias where habitacion='R-EXT'`))[0].ok,
    'un check-in sin salida sigue ocupado aunque ya se extendió la noche prevista');
  ok(state['R-SUCIA'] === 'falta_limpiar', 'checkout nuevo sin limpieza verificada deriva Falta limpiar');
  ok(state['R-LIMPIA'] === 'limpia_verificada', 'solo limpieza ligada al último checkout deriva Limpieza verificada');
  ok(state['R-CONFLICTO'] === 'conflicto' && owner.habitaciones.find(h=>h.habitacion==='R-CONFLICTO').estadias_activas===2, 'dos estadías activas en la misma habitación quedan como conflicto, no se elige una');
  ok(state['R-VACIA'] === 'sin_evidencia', 'una habitación sin registros no se declara libre sin evidencia');

  const roomId = async (room) => (await b.sql('select id from private.habitaciones_fisicas where habitacion=$1', [room]))[0].id;
  const staysBefore = (await b.sql('select count(*)::int n from private.estadias'))[0].n;
  const fakeOccupied = await b.llamar('admin_inventario_habitacion_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion: 'R-FALSA', p_estado: 'ocupada', p_motivo: 'No hay check-in'
  });
  ok(!fakeOccupied.ok && fakeOccupied.error === 'estado_derivado_requiere_evidencia'
    && (await b.sql("select count(*)::int n from private.habitaciones_fisicas where habitacion='R-FALSA'"))[0].n === 0,
    'el alta no permite crear ocupación sin check-in');
  const emptyId = await roomId('R-VACIA');
  const falseOccupied = await b.llamar('admin_inventario_habitacion_estado', {
    p_clave: CLAVE_ADMIN, p_id: emptyId, p_estado: 'ocupada', p_motivo: 'No hay check-in'
  });
  ok(!falseOccupied.ok && falseOccupied.error === 'estado_derivado_requiere_evidencia'
    && (await b.sql('select estado_operativo from private.habitaciones_fisicas where id=$1', [emptyId]))[0].estado_operativo === 'por_verificar',
    'el dueño no puede marcar ocupada una habitación sin evidencia');

  const occupiedId = await roomId('R-OCUPADA');
  const listOccupied = await b.llamar('admin_inventario_habitacion_estado', {
    p_clave: CLAVE_ADMIN, p_id: occupiedId, p_estado: 'lista', p_motivo: 'Inspección de fixture'
  });
  ok(!listOccupied.ok && listOccupied.error === 'inventario_checkin_real_requiere_salida',
    'una inspección no puede liberar una estadía con check-in sin salida');
  const dirtyId = await roomId('R-SUCIA');
  const listDirty = await b.llamar('admin_inventario_habitacion_estado', {
    p_clave: CLAVE_ADMIN, p_id: dirtyId, p_estado: 'lista', p_motivo: 'Inspección de fixture'
  });
  ok(!listDirty.ok && listDirty.error === 'inventario_limpieza_pendiente',
    'una inspección inicial no reemplaza la limpieza de una salida posterior al corte');
  const falseDirty = await b.llamar('admin_inventario_habitacion_estado', {
    p_clave: CLAVE_ADMIN, p_id: emptyId, p_estado: 'falta_limpiar', p_motivo: 'Sin salida registrada'
  });
  ok(!falseDirty.ok && falseDirty.error === 'estado_derivado_requiere_evidencia',
    'falta limpiar no se puede asignar sin una salida real');
  const staffOccupied = await b.llamar('admin_inventario_habitacion_estado', {
    p_clave: CLAVE_RECEPCION, p_id: emptyId, p_estado: 'ocupada', p_motivo: 'No hay check-in'
  });
  const staffOccupiedRoom = (await b.sql('select estado_operativo from private.habitaciones_fisicas where id=$1', [emptyId]))[0];
  ok(!staffOccupied.ok && staffOccupied.error === 'clave_incorrecta'
    && staffOccupiedRoom.estado_operativo === 'por_verificar',
    'la clave directa de recepción se rechaza como incorrecta y no cambia el estado de la habitación');
  const inspected = await b.llamar('admin_inventario_habitacion_estado', {
    p_clave: CLAVE_ADMIN, p_id: emptyId, p_estado: 'lista', p_motivo: 'Inspección física de fixture'
  });
  const inspectedRoom = (await b.sql('select estado_operativo,estado_origen,estado_por from private.habitaciones_fisicas where id=$1', [emptyId]))[0];
  ok(inspected.ok && inspected.inspeccion_inicial && inspectedRoom.estado_operativo === 'lista'
    && inspectedRoom.estado_origen === 'inspeccion_inicial' && inspectedRoom.estado_por === 'Dueño',
    'la inspección inicial explícita queda auditada como lista sin inventar salida ni check-in');
  ok((await b.sql('select count(*)::int n from private.estadias'))[0].n === staysBefore
    && (await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado === false,
    'la conciliación y la inspección no crean estadías ni activan el piloto');

  const staysBeforeApply = await b.sql('select id,habitacion,monto::text monto,pago_hotel::text pago,noches,noche_operativa,salio_en from private.estadias order by id');
  const checkinsBeforeApply = await b.sql('select id,estadia_id,habitacion from private.checkins order by id');
  const extensionsBeforeApply = await b.sql('select id,estadia_id,noches,monto::text monto,cobertura from private.estadia_extensiones order by id');
  const statesBeforeApply = Object.fromEntries((await b.sql(
    "select habitacion,estado_operativo from private.habitaciones_fisicas where habitacion in ('R-OCUPADA','R-EXT','R-CONFLICTO','R-VACIA','R-SUCIA','R-LIMPIA')"
  )).map(x => [x.habitacion,x.estado_operativo]));
  const initialApply = await b.llamar('admin_inventario_ocupadas_inicial_aplicar', {
    p_clave: CLAVE_ADMIN, p_motivo: 'Conciliación inicial: check-in sin salida'
  });
  const statesAfterApply = Object.fromEntries((await b.sql(
    "select habitacion,estado_operativo from private.habitaciones_fisicas where habitacion in ('R-OCUPADA','R-EXT','R-CONFLICTO','R-VACIA','R-SUCIA','R-LIMPIA')"
  )).map(x => [x.habitacion,x.estado_operativo]));
  ok(initialApply.ok && initialApply.aplicadas === 2
    && initialApply.habitaciones.some(h => h.habitacion === 'R-OCUPADA')
    && initialApply.habitaciones.some(h => h.habitacion === 'R-EXT'),
    'el dueño aplica solo las dos ocupaciones únicas con check-in y salida real pendiente');
  const unchangedRooms = Object.entries(statesBeforeApply)
    .filter(([room]) => !['R-OCUPADA','R-EXT'].includes(room))
    .every(([room,state]) => statesAfterApply[room] === state);
  ok(statesAfterApply['R-OCUPADA'] === 'ocupada' && statesAfterApply['R-EXT'] === 'ocupada'
    && Object.keys(statesBeforeApply).length === 6 && unchangedRooms,
    'solo cambian las dos ocupaciones verificadas; las demás conservan su estado previo');
  ok(JSON.stringify(await b.sql('select id,habitacion,monto::text monto,pago_hotel::text pago,noches,noche_operativa,salio_en from private.estadias order by id')) === JSON.stringify(staysBeforeApply)
    && JSON.stringify(await b.sql('select id,estadia_id,habitacion from private.checkins order by id')) === JSON.stringify(checkinsBeforeApply)
    && JSON.stringify(await b.sql('select id,estadia_id,noches,monto::text monto,cobertura from private.estadia_extensiones order by id')) === JSON.stringify(extensionsBeforeApply)
    && (await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado === false,
    'la inicialización no modifica estadías, check-ins, extensiones ni pagos y deja el piloto apagado');
  const auditApplied = await b.sql(
    "select count(*)::int n from private.checkin_auditoria where quien='admin' and accion='inventario_ocupadas_inicial_aplicar' and detalle->>'motivo'='Conciliación inicial: check-in sin salida'"
  );
  ok(auditApplied[0].n === 2, 'cada ocupación inicial registra actor dueño y motivo sin datos de huéspedes');
  const repeatApply = await b.llamar('admin_inventario_ocupadas_inicial_aplicar', {
    p_clave: CLAVE_ADMIN, p_motivo: 'Revisión repetida de fixtures'
  });
  ok(repeatApply.ok && repeatApply.aplicadas === 0 && repeatApply.omitidas_estado === 2,
    'repetir la inicialización es idempotente y no vuelve a escribir estados confirmados');
  const staffApply = await b.llamar('admin_inventario_ocupadas_inicial_aplicar', {
    p_clave: CLAVE_RECEPCION, p_motivo: 'No debe tener permiso'
  });
  ok(!staffApply.ok && staffApply.error === 'clave_incorrecta'
    && (await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado === false,
    'la clave directa de recepción no puede aplicar ocupaciones ni activar el piloto');

  const activeAddBefore = (await b.sql("select count(*)::int n from private.estadias"))[0].n;
  await b.exec(`update private.inventario_config set habilitado=true,padron_confirmado=true,reservas_revisadas=true,
    cobertura_desde='${day}'::date-1,cobertura_hasta_exclusiva='${day}'::date+3 where id=1;`);
  const activeAdd = await b.llamar('admin_inventario_habitacion_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion: 'RA-ACTIVA', p_estado: 'por_verificar', p_motivo: null
  });
  const blockedActiveApply = await b.llamar('admin_inventario_ocupadas_inicial_aplicar', {
    p_clave: CLAVE_ADMIN, p_motivo: 'No aplicar con control activo'
  });
  ok(!blockedActiveApply.ok && blockedActiveApply.error === 'inventario_activo'
    && (await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado === true,
    'la preparación inicial rechaza el control activo y no lo apaga');
  const activeSelector = await b.llamar('inventario_selector_habitaciones', {
    p_clave: CLAVE_ADMIN, p_desde: day, p_noches: 1, p_reserva_futura: true
  });
  const activeOption = activeSelector.habitaciones.find((x) => x.habitacion === 'RA-ACTIVA');
  ok(activeAdd.ok && activeAdd.estado === 'por_verificar'
    && activeOption?.estado === 'por_verificar' && activeOption.disponible === false
    && activeOption.motivo === 'estado_desconocido',
    'con el piloto activo se puede agregar un cuarto nuevo, pero queda Por verificar y el selector lo bloquea');
  await b.exec('update private.inventario_config set habilitado=false where id=1;');
  ok((await b.sql('select count(*)::int n from private.estadias'))[0].n === activeAddBefore,
    'dar de alta una habitación durante el piloto no crea ni modifica estadías');
  ok(owner.codigos_sin_habitacion.some(x=>x.habitacion_registrada==='NO-EN-PADRON'), 'estadia con código desconocido se señala sin asignarla a otra habitación');
  ok(owner.reservas_sin_habitacion.some(x=>x.habitacion_registrada==='T-NOPAD'), 'reserva anotada desconocida también se señala');
  const rec = await b.llamar('admin_inventario_reconciliar', { p_clave: CLAVE_RECEPCION });
  ok(!rec.ok && rec.error === 'clave_incorrecta', 'el RPC owner-only rechaza la clave de recepción directa según su contrato');
  ok((await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado===false, 'consulta no guarda estados ni activa piloto');
} catch(e) { console.error('ERROR prueba de conciliación:',e.message); fails++; }
finally { await b.cerrar(); }
if(fails) process.exit(1);
console.log('Pruebas sintéticas de conciliación: OK');
