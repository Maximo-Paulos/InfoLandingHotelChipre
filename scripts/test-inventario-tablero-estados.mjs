// Pruebas SQL sintéticas del tablero de estados. Backend PGlite efímero, piloto apagado.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let fallas = 0;
let checks = 0;
const ok = (v, m) => { checks++; console.log(`${v ? 'OK    ' : 'FALLA '}${m}`); if (!v) fallas++; };
const sql1 = async (sql, p) => (await b.sql(sql, p))[0];
try {
  await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const day = (await sql1("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d")).d;
  const channel = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1")).id;
  const category = (await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;
  const rooms = ['1','2','3','4','5','6','7','9','10','11','101','102','103','104','105','106','107','109','110','111','112','113','114','115','116','201','202','203','204','205','206','207','208','209','210','211','212'];
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,creado_por,actualizado_por)
    values ${rooms.map((_,i)=>`('${_}','por_verificar','Fixture QA','Fixture QA')`).join(',')};
    update private.inventario_config set habilitado=false,padron_confirmado=false,reservas_revisadas=false,
      vinculacion_inicial_cerrada=false where id=1;`);
  const active = (await sql1(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values ('114',88000,'ARS',2,'${day}'::date-7,'Fixture',61000,1,3,$1,$2,'${day}'::date-7,
      ('${day}'::date-7+time '15:00') at time zone 'America/Argentina/Buenos_Aires') returning id as estadia_id`, [channel, category])).estadia_id;
  const activeCheckin = (await sql1(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (83601,'{"nombre":"Fixture","apellido":"QA"}'::jsonb,'{"aceptado":true}'::jsonb,'114',$1) returning id`, [active])).id;
  await b.sql(`insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por,nota,tipo)
    values ($1,5,0,'ARS','cubierta','Fixture','Extensión sintética','noche')`, [active]);
  const checkoutStay = (await sql1(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values ('111',43000,'ARS',1,'${day}'::date-5,'Fixture',43000,1,2,$1,$2,'${day}'::date-5,
      ('${day}'::date-5+time '15:00') at time zone 'America/Argentina/Buenos_Aires') returning id`, [channel, category])).id;
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (83602,'{}'::jsonb,'{"aceptado":true}'::jsonb,'111',$1)`, [checkoutStay]);
  const linkedCheckout = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '99999999-1111-4111-8111-999999999998',
    p_estadia_id: checkoutStay, p_habitacion_destino: '111', p_motivo: 'Vínculo para salida sintética'
  });
  ok(linkedCheckout.ok, 'la estadía de prueba queda vinculada antes del checkout real');
  await b.sql('update private.estadias set salio_en=now()-interval \'1 hour\',salio_por=\'Fixture\' where id=$1', [checkoutStay]);

  const noManualOccupied = await b.llamar('admin_inventario_tablero_estado_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion_id: (await sql1("select id from private.habitaciones_fisicas where habitacion='1'")).id,
    p_estado: 'ocupada', p_motivo: 'Estado sintético'
  });
  ok(!noManualOccupied.ok && noManualOccupied.error === 'inventario_ocupada_requiere_checkin',
    'el servidor no permite marcar Ocupada sin elegir un check-in existente');
  const staff = await b.llamar('admin_inventario_tablero_estado_guardar', {
    p_clave: CLAVE_RECEPCION, p_habitacion_id: (await sql1("select id from private.habitaciones_fisicas where habitacion='1'")).id,
    p_estado: 'lista', p_motivo: 'Estado sintético'
  });
  ok(!staff.ok && staff.error === 'clave_incorrecta'
    && (await sql1("select estado_operativo from private.habitaciones_fisicas where habitacion='1'")).estado_operativo === 'por_verificar',
    'la clave de recepción no autoriza el RPC owner-only ni cambia la habitación');
  const badReason = await b.llamar('admin_inventario_tablero_estado_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion_id: (await sql1("select id from private.habitaciones_fisicas where habitacion='1'")).id,
    p_estado: 'lista', p_motivo: 'x'
  });
  ok(!badReason.ok && badReason.error === 'motivo_obligatorio', 'estado manual requiere motivo de auditoría');
  const room114 = (await sql1("select id,estado_operativo from private.habitaciones_fisicas where habitacion='114'"));
  const legacyStates = await Promise.all(['lista','falta_limpiar','fuera_servicio'].map((estado) =>
    b.llamar('admin_inventario_tablero_estado_guardar', {
      p_clave: CLAVE_ADMIN, p_habitacion_id: room114.id, p_estado: estado,
      p_motivo: `Estado legado ${estado}`
    })));
  ok(legacyStates.every((r) => r.ok)
    && (await sql1('select salio_en from private.estadias where id=$1',[active])).salio_en === null
    && (await sql1('select count(*)::int n from private.inventario_vinculaciones_iniciales where estadia_id=$1',[active])).n === 0,
    'un check-in legado con el mismo número no bloquea Libre, En limpieza o Bloqueada ni se cierra/vincula en el fondo');
  await b.sql("update private.habitaciones_fisicas set estado_operativo='por_verificar',estado_desde=null,estado_por=null,actualizado=now() where id=$1", [room114.id]);
  const linkLegacy = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '99999999-1111-4111-8111-999999999999',
    p_estadia_id: active, p_habitacion_destino: '114', p_motivo: 'Vínculo sintético comprobado'
  });
  ok(linkLegacy.ok && linkLegacy.habitacion === '114',
    'el dueño adopta explícitamente el check-in legado cuando origen y destino coinciden');
  const activeBlocked = await b.llamar('admin_inventario_tablero_estado_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion_id: room114.id, p_estado: 'lista', p_motivo: 'No tocar check-in'
  });
  ok(!activeBlocked.ok && activeBlocked.error === 'inventario_checkin_real_requiere_salida'
    && (await sql1('select estado_operativo from private.habitaciones_fisicas where id=$1',[room114.id])).estado_operativo === 'por_verificar',
    'un check-in físico vinculado sí bloquea un cambio manual de estado');
  const activeBlockAttempt = await b.llamar('admin_inventario_tablero_estado_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion_id: room114.id, p_estado: 'fuera_servicio', p_motivo: 'No bloquear ocupado'
  });
  ok(!activeBlockAttempt.ok && activeBlockAttempt.error === 'inventario_checkin_real_requiere_salida',
    'no se puede bloquear una habitación con un check-in físico activo');
  const noEvidence = await b.llamar('admin_inventario_reconciliar', { p_clave: CLAVE_ADMIN });
  const derived114 = noEvidence.habitaciones.find((h) => h.habitacion === '114');
  const derived111 = noEvidence.habitaciones.find((h) => h.habitacion === '111');
  ok(noEvidence.ok && noEvidence.habilitado === false && derived114.estado_derivado === 'ocupada'
    && derived111.ultima_salida && derived111.estadias.some((e) => e.salio_en && e.limpieza_verificada === false),
    'con el piloto apagado, la reconciliación expone check-in/salida reales para derivar el tablero sin inferir limpieza');
  const noAutoDate = await sql1('select salio_en,estado_operativo from private.estadias e join private.habitaciones_fisicas h on h.habitacion_key=upper(e.habitacion) where e.id=$1',[active]);
  ok(noAutoDate.salio_en === null && noAutoDate.estado_operativo === 'por_verificar'
    && (await sql1('select count(*)::int n from private.inventario_vinculaciones_iniciales where estadia_id=$1',[active])).n === 1,
    'la fecha prevista no fabrica checkout y el vínculo explícito queda registrado sin duplicar la estadía');
  const before = await sql1(`select id,habitacion,monto::numeric monto,pago_hotel::numeric pago,fecha_cobro,noche_operativa,noches,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id) checkins
    from private.estadias e where id=$1`, [checkoutStay]);
  const room111 = (await sql1("select id from private.habitaciones_fisicas where habitacion='111'")).id;
  const markFree = await b.llamar('admin_inventario_tablero_estado_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion_id: room111, p_estado: 'lista', p_motivo: 'Limpieza sintética confirmada'
  });
  const cleanup = await sql1('select estadia_id,habitacion_id,salida_verificada_en,limpiada_en,limpiada_por,nota from private.habitaciones_limpiezas where estadia_id=$1',[checkoutStay]);
  const after = await sql1(`select id,habitacion,monto::numeric monto,pago_hotel::numeric pago,fecha_cobro,noche_operativa,noches,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id) checkins
    from private.estadias e where id=$1`, [checkoutStay]);
  ok(markFree.ok && markFree.limpieza_registrada === true && cleanup.estadia_id === checkoutStay
    && cleanup.limpiada_por === 'Dueño' && cleanup.nota === 'Limpieza sintética confirmada'
    && cleanup.limpiada_en >= cleanup.salida_verificada_en,
    'al elegir Libre tras salida real, el dueño registra limpieza de esa salida con actor/hora, sin depender del piloto');
  ok(JSON.stringify(before) === JSON.stringify(after), 'registrar limpieza no altera la estadía, check-in, fechas, extensión ni cobros');
  const afterClean = await b.llamar('admin_inventario_reconciliar', { p_clave: CLAVE_ADMIN });
  ok(afterClean.habitaciones.find((h) => h.habitacion === '111').estado_derivado === 'limpia_verificada',
    'después de la confirmación de limpieza el tablero refleja Libre');
  const dirtyRoomId = (await sql1("select id from private.habitaciones_fisicas where habitacion='110'")).id;
  const setDirty = await b.llamar('admin_inventario_tablero_estado_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion_id: dirtyRoomId, p_estado: 'falta_limpiar', p_motivo: 'Limpieza sintética'
  });
  ok(setDirty.ok && (await sql1('select estado_operativo from private.habitaciones_fisicas where id=$1',[dirtyRoomId])).estado_operativo === 'falta_limpiar',
    'En limpieza se puede registrar directamente con motivo, sin crear salida ficticia');
  const blockedId = (await sql1("select id from private.habitaciones_fisicas where habitacion='209'")).id;
  await b.sql(`insert into private.habitaciones_mantenimiento(habitacion_id,inicia,termina,gravedad,bloquea_oferta,detalle,creado_por)
    values ($1,now()-interval '2 days',now()-interval '1 day','grave',true,'Mantenimiento sintético no resuelto','Fixture')`,[blockedId]);
  await b.sql("update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_desde=now(),estado_por='Dueño' where id=$1",[blockedId]);
  const blockedFree = await b.llamar('admin_inventario_tablero_estado_guardar', {
    p_clave: CLAVE_ADMIN,p_habitacion_id:blockedId,p_estado:'lista',p_motivo:'No liberar mantenimiento'
  });
  ok(!blockedFree.ok && blockedFree.error === 'inventario_mantenimiento_abierto'
    && (await sql1('select estado_operativo from private.habitaciones_fisicas where id=$1',[blockedId])).estado_operativo === 'fuera_servicio',
    'un mantenimiento grave sin resolver conserva el bloqueo aunque su plazo haya vencido');
  ok((await sql1('select habilitado from private.inventario_config where id=1')).habilitado === false,
    'todos los cambios y transiciones sintéticas mantienen el piloto apagado');
} finally {
  await b.cerrar();
}
console.log(`Pruebas sintéticas de tablero de estados: ${checks - fallas}/${checks}`);
process.exit(fallas ? 1 : 0);
