// Verifica la configuración inicial atómica y el tablero diario en PGlite efímero.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';

process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let checks = 0;
let fallas = 0;
const ok = (value, description) => {
  checks++;
  console.log(`${value ? 'OK    ' : 'FALLA '}${description}`);
  if (!value) fallas++;
};
const sql1 = async (sql, params = []) => (await b.sql(sql, params))[0];

async function crearEstadia(habitacion, grupo, canal, categoria, dia) {
  const id = (await sql1(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,
       noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values ($1,125000,'ARS',2,$2::date-5,'Fixture',81000,1,3,$3,$4,$2::date-5,
      ($2::date-5+time '15:00') at time zone 'America/Argentina/Buenos_Aires') returning id`,
  [habitacion, dia, canal, categoria])).id;
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values ($1,'{"nombre":"Fixture","apellido":"Sintético"}'::jsonb,
      '{"aceptado":true}'::jsonb,$2,$3)`, [grupo, habitacion, id]);
  return id;
}

function cambio(room, estado, motivo, extra = {}) {
  return {
    habitacion_id: room.id,
    estado,
    motivo,
    actualizado: room.actualizado,
    ...(estado === 'ocupada' ? { estadia_id: extra.estadia_id, solicitud: extra.solicitud } : {})
  };
}

try {
  await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = (await sql1("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d")).d;
  const canal = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1")).id;
  const categoria = (await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,creado_por,actualizado_por)
    values ('1','por_verificar','Fixture','Fixture'),('2','por_verificar','Fixture','Fixture'),
      ('3','por_verificar','Fixture','Fixture'),('4','por_verificar','Fixture','Fixture'),
      ('9','por_verificar','Fixture','Fixture');
    update private.inventario_config set habilitado=false,padron_confirmado=false,reservas_revisadas=false,
      vinculacion_inicial_cerrada=false where id=1;`);
  const stay1 = await crearEstadia('1', 94101, canal, categoria, hoy);
  const stay2 = await crearEstadia('2', 94102, canal, categoria, hoy);
  const stay3 = await crearEstadia('3', 94103, canal, categoria, hoy);
  const stay9 = await crearEstadia('9', 94109, canal, categoria, hoy);
  await b.sql(`insert into private.estadia_extensiones
    (estadia_id,noches,monto,moneda,cobertura,cargado_por,nota,tipo)
    values ($1,4,15000,'ARS','cobro','Fixture','Extensión preservada','noche')`, [stay9]);

  const first = await b.llamar('admin_inventario_tablero_datos', { p_clave: CLAVE_ADMIN });
  ok(first.ok && first.abierto && first.piloto_apagado && first.habitaciones.length === 5,
    'la pantalla del dueño carga el padrón en modo configuración con el piloto apagado');
  ok(first.candidatas.some((c) => c.estadia_id === stay9 && c.habitacion_origen === '9'
    && c.destinos.some((d) => d.habitacion === '9')),
    'el mismo número de habitación aparece como candidato seleccionable para adopción explícita');
  ok(!JSON.stringify(first).includes('Sintético') && !JSON.stringify(first).includes('Fixture'),
    'la lista de check-ins no incluye datos de huéspedes');

  const receptionAttempt = await b.llamar('admin_inventario_tablero_config_guardar', {
    p_clave: CLAVE_RECEPCION, p_cambios: []
  });
  ok(!receptionAttempt.ok && receptionAttempt.error === 'clave_incorrecta'
    && (await sql1('select vinculacion_inicial_cerrada from private.inventario_config where id=1')).vinculacion_inicial_cerrada === false,
    'recepción no puede cerrar ni cambiar la configuración owner-only');

  const roomByNumber = Object.fromEntries(first.habitaciones.map((r) => [r.habitacion, r]));
  const stale = [
    cambio(roomByNumber['1'], 'lista', 'Estado revisado'),
    cambio(roomByNumber['2'], 'falta_limpiar', 'Pendiente de limpieza')
  ];
  await b.sql("update private.habitaciones_fisicas set actualizado=actualizado+interval '1 second' where id=$1", [roomByNumber['2'].id]);
  const staleResult = await b.llamar('admin_inventario_tablero_config_guardar', {
    p_clave: CLAVE_ADMIN, p_cambios: stale
  });
  const room1AfterStale = await sql1("select estado_operativo from private.habitaciones_fisicas where habitacion='1'");
  ok(!staleResult.ok && staleResult.error === 'inventario_config_cambio_concurrente'
    && room1AfterStale.estado_operativo === 'por_verificar'
    && (await sql1('select vinculacion_inicial_cerrada from private.inventario_config where id=1')).vinculacion_inicial_cerrada === false,
    'un cambio concurrente rechaza el lote completo antes de escribir estados o cerrar la configuración');

  const malformed = await b.llamar('admin_inventario_tablero_config_guardar', {
    p_clave: CLAVE_ADMIN, p_cambios: [{ ...cambio(roomByNumber['1'], 'lista', 'Estado revisado'), habitacion_id: 'not-a-number' }]
  });
  ok(!malformed.ok && malformed.error === 'inventario_config_lista_invalida',
    'un id malformado vuelve por el error JSON controlado y no sale como excepción SQL');

  const staleRefresh = await b.llamar('admin_inventario_tablero_datos', { p_clave: CLAVE_ADMIN });
  const rooms = Object.fromEntries(staleRefresh.habitaciones.map((r) => [r.habitacion, r]));
  const beforeStay9 = await sql1(`select e.habitacion,e.monto::numeric monto,e.pago_hotel::numeric pago,e.moneda,
      e.fecha_cobro,e.noche_operativa,e.noches,e.llegada_real,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id and c.quitado_en is null) checkins,
      (select count(*)::int from private.estadia_extensiones x where x.estadia_id=e.id) extensiones
    from private.estadias e where e.id=$1`, [stay9]);
  const save = await b.llamar('admin_inventario_tablero_config_guardar', {
    p_clave: CLAVE_ADMIN,
    p_cambios: [
      cambio(rooms['1'], 'lista', 'Libre observada en inspección'),
      cambio(rooms['2'], 'falta_limpiar', 'En limpieza verificada'),
      cambio(rooms['3'], 'fuera_servicio', 'Bloqueo administrativo'),
      cambio(rooms['9'], 'ocupada', 'Check-in verificado', {
        estadia_id: stay9, solicitud: 'd4acfa88-0d63-4c0d-91c2-111111111009'
      })
    ]
  });
  const afterStay9 = await sql1(`select e.habitacion,e.monto::numeric monto,e.pago_hotel::numeric pago,e.moneda,
      e.fecha_cobro,e.noche_operativa,e.noches,e.llegada_real,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id and c.quitado_en is null) checkins,
      (select count(*)::int from private.estadia_extensiones x where x.estadia_id=e.id) extensiones,
      (select count(*)::int from private.inventario_vinculaciones_iniciales v where v.estadia_id=e.id) vinculos
    from private.estadias e where e.id=$1`, [stay9]);
  const actualStates = await b.sql(`select habitacion,estado_operativo from private.habitaciones_fisicas order by habitacion_key`);
  const stateByNumber = Object.fromEntries(actualStates.map((r) => [r.habitacion, r.estado_operativo]));
  const cfg = await sql1('select habilitado,vinculacion_inicial_cerrada from private.inventario_config where id=1');
  ok(save.ok && save.cerrada && save.vinculos === 1 && cfg.vinculacion_inicial_cerrada && !cfg.habilitado,
    'el guardado global cierra la configuración de forma persistente sin activar el piloto');
  ok(stateByNumber['1'] === 'lista' && stateByNumber['2'] === 'falta_limpiar'
    && stateByNumber['3'] === 'fuera_servicio' && stateByNumber['9'] === 'por_verificar'
    && stateByNumber['4'] === 'por_verificar',
    'los estados manuales se guardan, el vínculo deja la base Por verificar y lo no configurado no se marca como libre');
  const savedBoard = await b.llamar('admin_inventario_tablero_datos', { p_clave: CLAVE_ADMIN });
  const linkedStay9 = savedBoard.vinculadas.find((v) => v.estadia_id === stay9);
  ok(savedBoard.ok && linkedStay9?.habitacion === '9' && Number(linkedStay9.checkins) === 1
    && linkedStay9.llegada && linkedStay9.salida_prevista,
    'el vínculo activo cuenta como Ocupada configurada y conserva la reserva con ingreso y salida prevista');
  ok(['habitacion','monto','pago','moneda','fecha_cobro','noche_operativa','noches','llegada_real','checkins','extensiones']
    .every((k) => String(beforeStay9[k]) === String(afterStay9[k])) && afterStay9.vinculos === 1,
    'vincular 9→9 preserva la reserva, fechas, cobros, extensiones y filas de check-in');

  const closedAfterReload = await b.llamar('admin_inventario_tablero_datos', { p_clave: CLAVE_ADMIN });
  ok(closedAfterReload.ok && !closedAfterReload.abierto && closedAfterReload.piloto_apagado
    && closedAfterReload.habitaciones.find((r) => r.habitacion === '4').estado === 'por_verificar',
    'la configuración cerrada sigue cerrada al recargar y los estados pendientes se conservan');
  const repeatClose = await b.llamar('admin_inventario_tablero_config_guardar', { p_clave: CLAVE_ADMIN, p_cambios: [] });
  ok(!repeatClose.ok && repeatClose.error === 'inventario_configuracion_cerrada',
    'la configuración no se reabre ni se sobreescribe desde el guardado global');

  const added = await b.llamar('admin_inventario_habitacion_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion: '999', p_estado: 'por_verificar', p_motivo: null
  });
  const afterAdd = await b.llamar('admin_inventario_tablero_datos', { p_clave: CLAVE_ADMIN });
  const newRoom = afterAdd.habitaciones.find((r) => r.habitacion === '999');
  const unlistedStay = await crearEstadia('LEGACY-X', 94199, canal, categoria, hoy);
  const withNewCandidate = await b.llamar('admin_inventario_tablero_datos', { p_clave: CLAVE_ADMIN });
  const newCandidate = withNewCandidate.candidatas.find((c) => c.estadia_id === unlistedStay);
  const newRoomLink = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: 'd4acfa88-0d63-4c0d-91c2-111111111999',
    p_estadia_id: unlistedStay, p_habitacion_destino: '999', p_motivo: 'Configurar habitación nueva'
  });
  ok(added.ok && newRoom?.estado === 'por_verificar' && newCandidate?.destinos.some((d) => d.habitacion === '999')
    && newRoomLink.ok && !withNewCandidate.abierto,
    'una habitación agregada después se configura individualmente sin reabrir el asistente ni activar inventario');
  ok((await sql1('select habilitado from private.inventario_config where id=1')).habilitado === false,
    'todos los escenarios preservan el piloto apagado');
} finally {
  await b.cerrar();
}

console.log(`Pruebas sintéticas de configuración y tablero: ${checks - fallas}/${checks}`);
process.exit(fallas ? 1 : 0);
