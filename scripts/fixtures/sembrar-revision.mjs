// Datos SINTÉTICOS (inventados) para ver la revisión de Reservas, Salidas y extensiones. Se usan para `npm run demo:revision` y para scripts/e2e-revision.mjs.
// Todas las fechas son relativas a HOY (hora de Buenos Aires), así que la demo siempre se ve "de hoy". No hay ningún dato real.
//   S1  Familia Pérez ......... pago original en EFECTIVO (llegó hace 4 días, 3 noches) + extensión de 2 noches cobrada por TRANSFERENCIA otro día (ayer 14:00)
//   S2  Carla Cubierta ........ extensión a $0 «ya cubierta» (ya estaba paga o incluida)
//   S3  Gómez Obra Social ..... extensión de obra social: «Factura aparte / Sin cobro» (no genera cobro, ni uno de $0)
//   S4  Viejo Sin Dato ........ histórico sin noches y SIN salida conocida (se muestra, no se inventa)
//   S5  Viejo Con Salida ...... histórico sin noches CON salida conocida (se puede extender)
//   S6  Los Faltan ............ se esperaban 3 y entró 1: «Falta cerrar el registro»
//   S7  Los Cerrados .......... registro cerrado administrativamente, pero siguen en la habitación (cierre ≠ salida)
//   S8  Salió Temprano ........ salida efectiva marcada
//   + una reserva próxima, una que falta llegar hoy y una eliminada.
// Recibe: { back, llamar, dueno (token de sesión del dueño), AR (fecha de Buenos Aires con desplazamiento en días) }.
export async function sembrarRevision({ back, llamar, dueno, AR }) {
  const hoy = AR();
  const idDe = async (tipo, nombre) => (await back.sql(`select id from private.catalogo where tipo = $1 and nombre = $2`, [tipo, nombre]))[0].id;
  const DIRECTO = await idDe('canal', 'Directo');
  const DOBLE = await idDe('categoria', 'Doble');
  const OBRA = (await back.sql(`select id from private.catalogo where tipo = 'canal' and not cobra limit 1`))[0].id;
  const medio = async (nombre) => (await back.sql(`select id from private.medios_pago where nombre = $1`, [nombre]))[0].id;
  const EFECTIVO = await medio('Efectivo');
  const TRANSFER = await medio('Transferencia');

  let hab = 300;
  const anotar = (extra) => llamar('admin_anotada_guardar', { p_clave: dueno, p_id: null, p_titular: 'Titular', p_ingreso: hoy, p_habitacion: String(++hab), p_noches: 2, p_categoria: DOBLE, p_canal: DIRECTO, p_huespedes: 1, p_efectivo: 100000, p_transferencia: null, p_usd: null, p_sena: 0, p_fecha_sena: null, p_nota: null, ...extra });
  const estadia = async (titular, ingreso, noches, precio, canal = DIRECTO, huespedes = [{ nombre: 'Ana', apellido: titular.split(' ').pop() }]) => {
    const a = await anotar({ p_titular: titular, p_ingreso: ingreso, p_noches: noches, p_efectivo: precio, p_canal: canal, p_huespedes: huespedes.length });
    const r = await llamar('admin_checkin_manual_anotada', { p_clave: dueno, p_anotada: a.id, p_huespedes: huespedes, p_forma: 'efectivo', p_medio_pago: EFECTIVO });
    if (!r.ok) throw new Error(`no se armó ${titular}: ${JSON.stringify(r)}`);
    await back.sql(`update private.estadias set creado = ($2 || 'T15:00:00-03:00')::timestamptz where id = $1`, [r.estadia, ingreso]);
    return { id: r.estadia, anotada: a.id, hab: String(hab), numero: r.numero };
  };
  const extender = (id, noches, monto, extra = {}) => llamar('recepcion_estadia_extender', { p_clave: dueno, p_id: id, p_noches: noches, p_monto: monto, p_medio_pago: null, p_nota: null, ...extra });

  // ----- Datos sintéticos -----
  // S1: pago original en EFECTIVO (llegó hace 4 días, 3 noches) + extensión de 2 noches cobrada por TRANSFERENCIA otro día (ayer 14:00)
  const s1 = await estadia('Familia Pérez', AR(-4), 3, 300000);
  await extender(s1.id, 2, 100000, { p_cobrar: false, p_nota: 'Se quedan por el fin de semana' });
  const x1 = (await back.sql(`select id from private.estadia_extensiones where estadia_id = $1`, [s1.id]))[0].id;
  await llamar('recepcion_extension_cobrar', { p_clave: dueno, p_extension: x1, p_monto: 100000, p_medio_pago: TRANSFER, p_cobrado_en: `${AR(-1)}T14:00:00-03:00`, p_nota: null });
  // S2: extensión $0 ya cubierta
  const s2 = await estadia('Carla Cubierta', AR(-1), 2, 110000);
  await extender(s2.id, 1, 0, { p_cobertura: 'cubierta' });
  // S3: obra social: extensión = factura aparte, sin cobro
  const s3 = await estadia('Gómez Obra Social', AR(-1), 2, 0, OBRA);
  await extender(s3.id, 3, null, {});
  // S4: histórico sin noches y sin salida conocida · S5: histórico sin noches con salida conocida
  const s4 = await estadia('Viejo Sin Dato', AR(-30), 2, 80000);
  await back.sql(`update private.estadias set noches = null where id = $1`, [s4.id]);
  const s5 = await estadia('Viejo Con Salida', AR(-3), 2, 90000);
  await back.sql(`update private.estadias set noches = null, salida_conocida = $2 where id = $1`, [s5.id, AR(-1)]);
  // S6: falta cerrar el registro (se esperaban 3, entró 1) · S7: registro cerrado administrativamente pero siguen en la habitación
  const s6 = await estadia('Los Faltan', AR(-1), 3, 150000);
  await back.sql(`update private.estadias set huespedes_esperados = 3 where id = $1`, [s6.id]);
  const s7 = await estadia('Los Cerrados', AR(-1), 1, 200000);
  await back.sql(`update private.estadias set huespedes_esperados = 3 where id = $1`, [s7.id]);
  const cerr = await llamar('recepcion_estadia_cerrar', { p_clave: dueno, p_id: s7.id });
  // S8: ya salió (salida efectiva marcada) y cierre administrativo posterior es otra cosa
  const s8 = await estadia('Salió Temprano', AR(-3), 2, 90000);
  await llamar('recepcion_salida_marcar', { p_clave: dueno, p_id: s8.id, p_salio: true });
  // Próxima, falta llegar, eliminada
  await anotar({ p_titular: 'Próxima Ramírez', p_ingreso: AR(3), p_noches: 2 });
  await anotar({ p_titular: 'Falta Llegar Hoy', p_ingreso: hoy, p_noches: 1 });
  const elim = await anotar({ p_titular: 'Eliminada Torres', p_ingreso: AR(2), p_noches: 1 });
  await llamar('admin_anotada_cancelar', { p_clave: dueno, p_id: elim.id, p_cancelar: true });
  return { s1, s2, s3, s4, s5, s6, s7, s8, cerrado: cerr };
}
