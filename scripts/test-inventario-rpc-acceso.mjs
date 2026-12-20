// Allowlist y autorización defensiva de las RPC nuevas de inventario.
// Solo PGlite desechable; no conecta a Supabase ni envía notificaciones.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let fallas = 0;
const ok = (v, m) => { console.log(`${v ? 'OK    ' : 'FALLA '}${m}`); if (!v) fallas++; };
let ipSequence = 100;
const call = (fn, payload) => b.llamar(fn, payload, `198.51.100.${ipSequence++}`);
const names = [
  'admin_estadia_checkout_y_anotar',
  'admin_estadia_habitacion_mover',
  'admin_inventario_categoria_guardar',
  'admin_inventario_config_guardar',
  'admin_inventario_reconciliar',
  'admin_inventario_reubicacion_resolver',
  'admin_inventario_reubicaciones_pendientes',
  'admin_inventario_vincular_estadia_inicial',
  'admin_inventario_vinculaciones_iniciales',
  'recepcion_extension_reubicaciones_pendientes',
  'inventario_selector_habitaciones'
];
const args = {
  admin_estadia_checkout_y_anotar: { p_estadia_id: 999999, p_motivo: 'Prueba sintética de auth', p_titular: 'Fixture', p_ingreso: '2026-12-17', p_habitacion: 'RPC-AUTH', p_noches: 1, p_categoria: 1, p_canal: 1, p_huespedes: 1, p_efectivo: 100 },
  admin_estadia_habitacion_mover: { p_estadia_id: 999999, p_habitacion_destino: 'RPC-AUTH', p_motivo: 'Prueba sintética de auth' },
  admin_inventario_categoria_guardar: { p_id: 1, p_categoria_id: null, p_motivo: 'Prueba sintética de auth' },
  admin_inventario_config_guardar: { p_habilitado: false, p_padron_confirmado: false, p_reservas_revisadas: false, p_cobertura_desde: null, p_cobertura_hasta_exclusiva: null },
  admin_inventario_reconciliar: {},
  admin_inventario_reubicacion_resolver: { p_solicitud: '20000000-0000-4000-8000-000000000102', p_reubicacion_id: 999999, p_habitacion_destino: 'RPC-AUTH', p_motivo: 'Prueba sintética de auth' },
  admin_inventario_reubicaciones_pendientes: {},
  admin_inventario_vincular_estadia_inicial: { p_solicitud: '20000000-0000-4000-8000-000000000101', p_estadia_id: 999999, p_habitacion_destino: 'RPC-AUTH', p_motivo: 'Prueba sintética de auth' },
  admin_inventario_vinculaciones_iniciales: {},
  recepcion_extension_reubicaciones_pendientes: { p_estadia_id: 999999 },
  inventario_selector_habitaciones: { p_desde: '2026-12-17', p_noches: 1 }
};
try {
  await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await b.exec("insert into private.usuarios(alias,rol,hash_clave) values('Admin no dueño','admin',extensions.crypt('admin-equipo-test-123',extensions.gen_salt('bf')))");
  const hoy = (await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
  const hasta = (await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date+45,'YYYY-MM-DD') d"))[0].d;
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values('RPC-AUTH','lista',now(),'fixture');
    update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,cobertura_desde='${hoy}',cobertura_hasta_exclusiva='${hasta}',habilitado=true where id=1;`);

  const actual = (await b.sql(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prosecdef and has_function_privilege('anon',p.oid,'execute') order by p.proname`)).map(x => x.proname);
  const nuevas = actual.filter(x => names.includes(x)).sort();
  ok(JSON.stringify(nuevas) === JSON.stringify([...names].sort()), `allowlist contiene exactamente las once RPC de inventario: ${nuevas.join(', ')}`);

  for (const fn of names) {
    const bad = await call(fn, { p_clave: 'clave-invalida', ...args[fn] });
    ok(bad?.ok === false && bad.error === 'clave_incorrecta', `${fn}: rechaza clave incorrecta`);
    let missing = false;
    try { await call(fn, {}); } catch { missing = true; }
    ok(missing, `${fn}: RPC rechaza llamada sin clave/argumentos obligatorios`);
  }

  const ownerReconcile = await call('admin_inventario_reconciliar', { p_clave: CLAVE_ADMIN });
  const receptionReconcile = await call('admin_inventario_reconciliar', { p_clave: CLAVE_RECEPCION });
  ok(ownerReconcile.ok && ownerReconcile.solo_lectura === true && receptionReconcile.error === 'clave_incorrecta', 'reconciliación es solo lectura; la clave de recepción se rechaza en la puerta owner-only');
  const receptionConfig = await call('admin_inventario_config_guardar', { p_clave: CLAVE_RECEPCION, ...args.admin_inventario_config_guardar });
  const receptionCategory = await call('admin_inventario_categoria_guardar', { p_clave: CLAVE_RECEPCION, ...args.admin_inventario_categoria_guardar });
  const receptionInitialList = await call('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_RECEPCION });
  const receptionInitialMove = await call('admin_inventario_vincular_estadia_inicial', { p_clave: CLAVE_RECEPCION, ...args.admin_inventario_vincular_estadia_inicial });
  const receptionPendingList = await call('admin_inventario_reubicaciones_pendientes', { p_clave: CLAVE_RECEPCION });
  const receptionPendingMove = await call('admin_inventario_reubicacion_resolver', { p_clave: CLAVE_RECEPCION, ...args.admin_inventario_reubicacion_resolver });
  const receptionPendingCount = await call('recepcion_extension_reubicaciones_pendientes', { p_clave: CLAVE_RECEPCION, p_estadia_id: 999999 });
  ok(receptionConfig.error === 'clave_incorrecta' && receptionCategory.error === 'clave_incorrecta'
    && receptionInitialList.error === 'clave_incorrecta' && receptionInitialMove.error === 'clave_incorrecta'
    && receptionPendingList.error === 'clave_incorrecta' && receptionPendingMove.error === 'clave_incorrecta'
    && receptionPendingCount.ok && receptionPendingCount.cantidad === 0,
    'la clave de recepción no autoriza configuración, categorías ni reubicación; solo obtiene un conteo mínimo');
  const receptionMove = await call('admin_estadia_habitacion_mover', { p_clave: CLAVE_RECEPCION, ...args.admin_estadia_habitacion_mover });
  const receptionRecambio = await call('admin_estadia_checkout_y_anotar', { p_clave: CLAVE_RECEPCION, ...args.admin_estadia_checkout_y_anotar });
  ok(receptionMove.error === 'clave_incorrecta' && receptionRecambio.error === 'clave_incorrecta', 'la clave de recepción no autoriza mover estadías ni confirmar recambio owner-only');
  const receptionSelector = await call('inventario_selector_habitaciones', { p_clave: CLAVE_RECEPCION, ...args.inventario_selector_habitaciones });
  ok(receptionSelector.ok && receptionSelector.habilitado, 'recepción puede consultar el selector, con revalidación de escritura en servidor');
  const teamAdmin = await call('sesion_entrar', { p_clave: 'admin-equipo-test-123', p_etiqueta: 'Fixture QA' });
  const teamAdminConfig = await call('admin_inventario_config_guardar', { p_clave: teamAdmin.token, ...args.admin_inventario_config_guardar });
  const teamAdminCategory = await call('admin_inventario_categoria_guardar', { p_clave: teamAdmin.token, ...args.admin_inventario_categoria_guardar });
  const teamAdminReconcile = await call('admin_inventario_reconciliar', { p_clave: teamAdmin.token });
  const teamAdminMove = await call('admin_estadia_habitacion_mover', { p_clave: teamAdmin.token, ...args.admin_estadia_habitacion_mover });
  const teamAdminRecambio = await call('admin_estadia_checkout_y_anotar', { p_clave: teamAdmin.token, ...args.admin_estadia_checkout_y_anotar });
  const teamAdminInitialList = await call('admin_inventario_vinculaciones_iniciales', { p_clave: teamAdmin.token });
  const teamAdminInitialMove = await call('admin_inventario_vincular_estadia_inicial', { p_clave: teamAdmin.token, ...args.admin_inventario_vincular_estadia_inicial });
  const teamAdminPendingList = await call('admin_inventario_reubicaciones_pendientes', { p_clave: teamAdmin.token });
  const teamAdminPendingMove = await call('admin_inventario_reubicacion_resolver', { p_clave: teamAdmin.token, ...args.admin_inventario_reubicacion_resolver });
  const teamAdminSelector = await call('inventario_selector_habitaciones', { p_clave: teamAdmin.token, ...args.inventario_selector_habitaciones });
  ok([teamAdminConfig, teamAdminCategory, teamAdminReconcile, teamAdminMove, teamAdminRecambio, teamAdminInitialList, teamAdminInitialMove, teamAdminPendingList, teamAdminPendingMove].every(x => x.error === 'sin_permiso') && teamAdminSelector.ok,
    'usuario con rol admin pero sin identidad de dueño solo consulta selector; todas las mutaciones owner-only quedan denegadas');
  const ownerCategory = await call('admin_inventario_categoria_guardar', { p_clave: CLAVE_ADMIN, ...args.admin_inventario_categoria_guardar });
  const ownerMove = await call('admin_estadia_habitacion_mover', { p_clave: CLAVE_ADMIN, ...args.admin_estadia_habitacion_mover });
  const ownerRecambio = await call('admin_estadia_checkout_y_anotar', { p_clave: CLAVE_ADMIN, ...args.admin_estadia_checkout_y_anotar });
  const ownerInitialList = await call('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN });
  const ownerInitialMove = await call('admin_inventario_vincular_estadia_inicial', { p_clave: CLAVE_ADMIN, ...args.admin_inventario_vincular_estadia_inicial });
  ok(ownerCategory.ok && ownerMove.error === 'estadia_cerrada' && ownerRecambio.error === 'salida_no_disponible'
    && ownerInitialList.ok && ownerInitialList.abierto === false && ownerInitialMove.error === 'inventario_vinculacion_inicial_cerrada', 'dueño pasa autenticación; vínculo inicial bloqueado cuando la revisión ya se cerró');

  const ip = '198.51.100.240';
  let attempt;
  for (let i = 0; i < 8; i++) attempt = await b.llamar('admin_inventario_reconciliar', { p_clave: 'clave-incorrecta' }, ip);
  const limited = await b.llamar('admin_inventario_reconciliar', { p_clave: 'clave-incorrecta' }, ip);
  ok(attempt.error === 'clave_incorrecta' && limited.error === 'demasiados_intentos', 'las RPC owner-only usan el limitador compartido de clave del dueño');
  const selectorIp = '198.51.100.241';
  for (let i = 0; i < 8; i++) await b.llamar('inventario_selector_habitaciones', { p_clave: 'clave-incorrecta', ...args.inventario_selector_habitaciones }, selectorIp);
  const limitedSelector = await b.llamar('inventario_selector_habitaciones', { p_clave: 'clave-incorrecta', ...args.inventario_selector_habitaciones }, selectorIp);
  ok(limitedSelector.error === 'demasiados_intentos', 'el selector aplica también el limitador de accesos de recepción');
} catch (e) {
  console.error('ERROR prueba RPC allowlist/acceso:', e.message);
  fallas++;
} finally { await b.cerrar(); }
if (fallas) process.exit(1);
console.log('Pruebas sintéticas RPC allowlist/acceso: OK');
