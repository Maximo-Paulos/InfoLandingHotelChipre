import { rpc } from '../data/api.js';

// Todo pasa por funciones de la base que revisan quién llama (ver supabase/checkin.sql).
// Cada una devuelve { ok, error?, ... }.

// Huésped
export const estadoCheckin = () => rpc('checkin_estado', {});
export const canjearCodigo = (codigo) => rpc('checkin_canjear', { p_codigo: codigo });
export const sesionCheckin = (token) => rpc('checkin_sesion', { p_token: token });
export const enviarCheckin = (token, datos, idioma, acepta) =>
  rpc('checkin_enviar', { p_token: token, p_datos: datos, p_idioma: idioma, p_acepta: acepta });

// Recepción
export const recepcionEntrar = (clave) => rpc('recepcion_entrar', { p_clave: clave });
export const recepcionEstado = (clave) => rpc('recepcion_estado', { p_clave: clave });
export const recepcionCodigoNuevo = (clave) => rpc('recepcion_codigo_nuevo', { p_clave: clave });
// El medio de pago (el id) viaja dentro de los datos; si no se manda, la base deja el que ya tenía.
const conMedio = (datos, medioPago) => (medioPago ? { ...datos, medio_pago: medioPago } : datos);
export const recepcionEditar = (clave, id, datos, habitacion, medioPago) =>
  rpc('recepcion_editar', { p_clave: clave, p_id: id, p_datos: conMedio(datos, medioPago), p_habitacion: habitacion || null });
// Fotos del documento desde recepción: ve las de un huésped y agrega otra. No hay forma de quitar ni cambiar las que ya están.
export const recepcionFotos = (clave, id) => rpc('recepcion_fotos', { p_clave: clave, p_id: id });
export const recepcionFotoPermiso = (clave, id) => rpc('recepcion_foto_permiso', { p_clave: clave, p_id: id });

// Reservas: habitación, categoría, noches, cantidad de huéspedes, canal de venta + valor total + lo pagado en el hotel, antes de dar el código.
// `r` = { habitacion, monto (total), moneda, medioPago, fecha, pagoHotel, fechaSena, noches, canal, categoria, huespedes } (sin pagoHotel se toma como cobrado todo en el hotel;
// con un canal que no cobra, como la obra social, la base ignora el monto y lo deja en 0). `huespedes` = cuántos van a hacer el check-in en la habitación:
// la reserva queda abierta hasta que entren todos.
const deReserva = (r) => ({
  p_habitacion: r.habitacion, p_monto: r.monto, p_moneda: r.moneda, p_medio_pago: r.medioPago, p_fecha: r.fecha, p_pago_hotel: r.pagoHotel ?? null, p_fecha_sena: r.fechaSena ?? null,
  p_noches: r.noches ?? null, p_canal: r.canal ?? null, p_categoria: r.categoria ?? null, p_huespedes: r.huespedes ?? null,
  p_llegada_real: r.llegadaReal ?? null
});
export const recepcionReservaNueva = (clave, r) => rpc('recepcion_reserva_nueva', { p_clave: clave, ...deReserva(r) });
// Apaga el código que se ve (no cierra la reserva: si faltan huéspedes sigue abierta) o, con extender, le da más minutos.
export const recepcionReservaCerrar = (clave, extender = false) => rpc('recepcion_reserva_cerrar', { p_clave: clave, p_extender: extender });
// Le vuelve a dar código a una reserva abierta (el huésped que llegó después). Recepción NO elimina ni anula reservas: eso es solo del dueño (adminReservaAnular).
export const recepcionReservaAbrir = (clave, id) => rpc('recepcion_reserva_abrir', { p_clave: clave, p_id: id });
// Reservas anotadas (por adelantado): las carga, corrige y cancela el dueño; recepción las ve en «Llegadas» y hace el check-in eligiendo cómo paga.
// `r` = { titular, ingreso, habitacion, noches, categoria, canal, huespedes, efectivo, transferencia?, usd?, sena?, fechaSena?, nota? } (precios en pesos, salvo usd; seña en pesos).
const deAnotada = (r) => ({
  p_titular: r.titular, p_ingreso: r.ingreso, p_habitacion: r.habitacion, p_noches: r.noches ?? null, p_categoria: r.categoria ?? null, p_canal: r.canal ?? null, p_huespedes: r.huespedes ?? null,
  p_efectivo: r.efectivo ?? null, p_transferencia: r.transferencia ?? null, p_usd: r.usd ?? null, p_sena: r.sena ?? 0, p_fecha_sena: r.fechaSena ?? null, p_nota: r.nota ?? null
});
export const adminAnotadas = (clave) => rpc('admin_anotadas', { p_clave: clave });
export const adminAnotadaGuardar = (clave, id, r) => rpc('admin_anotada_guardar', { p_clave: clave, p_id: id, ...deAnotada(r) });
// Recepción también anota y corrige (por ejemplo, al que llega de la calle sin reserva: a su nombre, con el monto, y sigue con el check-in). Cancelar es solo del dueño.
export const recepcionAnotadaGuardar = (clave, id, r) => rpc('recepcion_anotada_guardar', { p_clave: clave, p_id: id, ...deAnotada(r) });
// Recambio owner-only y atómico: registra la salida real y crea una anotada sin huéspedes/check-in.
export const adminEstadiaCheckoutYAnotar = (clave, estadia, motivo, r) => rpc('admin_estadia_checkout_y_anotar', { p_clave: clave, p_estadia_id: estadia, p_motivo: motivo, ...deAnotada(r) });
// «Próximas reservas» de recepción: todas las anotadas que esperan al huésped (cerca o lejos), cada una con si ya se puede hacer su check-in.
export const recepcionProximas = (clave) => rpc('recepcion_proximas', { p_clave: clave });
// Cierra a mano una reserva a la que ya ingresó al menos un huésped y el resto no va a venir. Reabrirla es solo del dueño.
export const recepcionEstadiaCerrar = (clave, id) => rpc('recepcion_estadia_cerrar', { p_clave: clave, p_id: id });
export const adminEstadiaReabrir = (clave, id) => rpc('admin_estadia_reabrir', { p_clave: clave, p_id: id });
// Une una reserva anotada que espera con la reserva donde el huésped ya hizo el check-in (arregla las duplicadas).
// Unifica dos reservas que son la misma cargada dos veces (solo el dueño). a / b: 'a41' (anotada 41) o 'e55' (armada 55); conservar: cuál se queda, cuando hay que elegir.
export const adminReservasUnificar = (clave, a, b, conservar = null) => rpc('admin_reservas_unificar', { p_clave: clave, p_a: a, p_b: b, p_conservar: conservar });
// El dueño dice «no son la misma»: esa sugerencia de «parecen repetidas» deja de mostrarse.
export const adminRepetidaDescartar = (clave, a, b) => rpc('admin_repetida_descartar', { p_clave: clave, p_a: a, p_b: b });
export const adminAnotadaCancelar = (clave, id, cancelar = true) => rpc('admin_anotada_cancelar', { p_clave: clave, p_id: id, p_cancelar: cancelar });
// Hace el check-in de una reserva anotada: arma la reserva con el cobro que se eligió (mismos datos que «Nueva reserva») y da el primer código.
// «Llegada anotada» usa una firma distinta de reserva rápida: el RPC de check-in no acepta p_llegada_real.
const deReservaLlegadaAnotada = (r) => {
  const { p_llegada_real: _llegadaReal, ...campos } = deReserva(r);
  return campos;
};
export const recepcionLlegadaIniciar = (clave, id, r) => rpc('recepcion_llegada_iniciar', { p_clave: clave, p_id: id, ...deReservaLlegadaAnotada(r) });
// El dueño elimina una reserva (con huéspedes también: se van con ella) o la restaura. Nunca borra: queda guardada y se puede restaurar.
export const adminReservaAnular = (clave, id, anular = true) => rpc('admin_reserva_anular', { p_clave: clave, p_id: id, p_anular: anular });
// El dueño corrige el estado del check-in. El servidor aplica ventana, rol y motivo; se conserva el registro previo.
export const adminHuespedQuitar = (clave, id, quitar = true, motivo = null) => rpc('admin_huesped_quitar_con_motivo', { p_clave: clave, p_id: id, p_quitar: quitar, p_motivo: motivo });
export const adminHuespedesQuitados = (clave) => rpc('admin_huespedes_quitados', { p_clave: clave });
const deReservaEdicion = (r) => { const { p_llegada_real, ...campos } = deReserva(r); return campos; };
// La llegada real pertenece al alta rápida; el RPC de edición no acepta ese campo y nunca debe sobrescribirlo.
export const recepcionEstadiaEditar = (clave, id, r) => rpc('recepcion_estadia_editar', { p_clave: clave, p_id: id, ...deReservaEdicion(r) });
export const adminEstadiaEditar = (clave, id, r) => rpc('admin_estadia_editar', { p_clave: clave, p_id: id, ...deReservaEdicion(r) });
// Corrección de habitación de una estadía: operación del servidor que no recibe ni escribe otros campos.
export const recepcionEstadiaHabitacionCorregir = (clave, id, habitacion) =>
  rpc('recepcion_estadia_habitacion_corregir', { p_clave: clave, p_id: id, p_habitacion: habitacion });
export const adminHuespedEstadia = (clave, id, estadia) => rpc('admin_huesped_estadia', { p_clave: clave, p_id: id, p_estadia: estadia });
export const adminEstadisticas = (clave, desde = null, hasta = null) => rpc('admin_estadisticas', { p_clave: clave, p_desde: desde, p_hasta: hasta });
// Avisos en el celular (notificaciones push): cada celular activa los suyos; el dueño decide si el aviso lleva el nombre y si el check-in le llega también a recepción.
export const pushSuscribir = (clave, endpoint, llave, auth, agente) => rpc('push_suscribir', { p_clave: clave, p_endpoint: endpoint, p_llave: llave, p_auth: auth, p_agente: agente ?? null });
export const pushDesuscribir = (clave, endpoint) => rpc('push_desuscribir', { p_clave: clave, p_endpoint: endpoint });
export const pushEstado = (clave, endpoint) => rpc('push_estado', { p_clave: clave, p_endpoint: endpoint ?? null });
export const pushPrueba = (clave, endpoint) => rpc('push_prueba', { p_clave: clave, p_endpoint: endpoint });
export const adminPushConfig = (clave, nombre = null, checkinRecepcion = null) => rpc('admin_push_config', { p_clave: clave, p_nombre: nombre, p_checkin_recepcion: checkinRecepcion });
// Salidas: las reservas con gente adentro y cuándo salen (llegada + noches), con sus extensiones. Recepción ve los días que fija el dueño; el dueño, 60 días para cada lado.
export const recepcionSalidas = (clave) => rpc('recepcion_salidas', { p_clave: clave });
export const recepcionSalidasResponsables = (clave) => rpc('recepcion_salidas_responsables', { p_clave: clave });
export const recepcionSalidaOcupar = (clave, estadia, reasignar = false) => rpc('recepcion_salida_ocupar', { p_clave: clave, p_estadia_id: estadia, p_reasignar: reasignar });
export const recepcionSalidaLiberar = (clave, estadia) => rpc('recepcion_salida_liberar', { p_clave: clave, p_estadia_id: estadia });
export const adminSalidasRecordatoriosConfig = (clave, habilitado) => rpc('admin_salidas_recordatorios_config', { p_clave: clave, p_habilitado: habilitado });
// Extiende una estadía: suma `noches` y corre la salida. NO toca el pago original de la reserva: la plata de la extensión son COBROS propios de la extensión.
//   monto: lo que cuesta la extensión (con el precio por noche que sea: puede ser distinto del de la reserva) · opciones: { cobertura: 'cobro' | 'cubierta' (a $0, ya cubierta), cobrar: true (registrar enseguida
//   el cobro) | false (queda pendiente), cobradoEn: fecha/hora real del cobro (solo el dueño; recepción solo «ahora») }. En obra social (canal sin cobro) la base la deja como «factura aparte» y no genera cobros.
export const recepcionEstadiaExtender = (clave, id, noches, monto, medioPago = null, nota = null, { cobertura = 'cobro', cobrar = true, cobradoEn = null, moneda = 'ARS' } = {}) =>
  rpc('recepcion_estadia_extender_moneda', { p_clave: clave, p_id: id, p_noches: noches, p_monto: monto, p_medio_pago: medioPago, p_nota: nota || null, p_cobertura: cobertura, p_cobrar: cobrar, p_cobrado_en: cobradoEn, p_moneda: moneda });
export const recepcionMediaJornadaEstado = (clave, id = null) => rpc('recepcion_media_jornada_estado', { p_clave: clave, p_id: id });
export const adminMediaJornadaConfig = (clave, habilitada = null) => rpc('admin_media_jornada_config', { p_clave: clave, p_habilitada: habilitada });
export const recepcionMediaJornada = (clave, id, hora, monto, moneda, nota = null) =>
  rpc('recepcion_media_jornada', { p_clave: clave, p_id: id, p_hora: hora, p_monto: monto, p_moneda: moneda, p_nota: nota || null });
export const recepcionMediaJornadaNoche = (clave, jornada, precioNoche, moneda, nota = null) =>
  rpc('recepcion_media_jornada_noche', { p_clave: clave, p_jornada_id: jornada, p_precio_noche: precioNoche, p_moneda: moneda, p_nota: nota || null });
// When the opt-in inventory blocks a normal extension, only the owner can inspect
// anonymous conflict context and choose a fully verified destination.
export const adminInventarioExtensionContexto = (clave, estadia, noches) =>
  rpc('admin_inventario_extension_contexto', { p_clave: clave, p_estadia_id: estadia, p_noches: noches });
export const adminEstadiaExtenderReubicar = (clave, solicitud, estadia, anotada, destino, extension, motivo) =>
  rpc('admin_estadia_extender_reubicar', {
    p_clave: clave, p_solicitud: solicitud, p_estadia_id: estadia, p_anotada_id: anotada,
    p_habitacion_destino: destino, p_noches: extension.noches, p_monto: extension.monto,
    p_medio_pago: extension.medioPago, p_nota: extension.nota || null,
    p_cobertura: extension.cobertura, p_cobrar: extension.cobrar,
    p_cobrado_en: null, p_motivo: motivo, p_moneda: extension.moneda
  });
// Registra un cobro de una extensión (varios por extensión: de a partes, otro día, otro medio). Recepción solo «ahora»; el dueño puede indicar la fecha/hora real (ISO) de un cobro de antes.
export const recepcionExtensionCobrar = (clave, extension, monto, medioPago, cobradoEn = null, nota = null) =>
  rpc('recepcion_extension_cobrar', { p_clave: clave, p_extension: extension, p_monto: monto, p_medio_pago: medioPago, p_cobrado_en: cobradoEn, p_nota: nota || null });
// Anula un cobro de una extensión (o lo vuelve a poner): solo el dueño. No se borra.
export const adminCobroAnular = (clave, id, anular = true) => rpc('admin_cobro_anular', { p_clave: clave, p_id: id, p_anular: anular });
// El dueño completa el dato conocido de una reserva vieja sin noches: las noches O la fecha de salida (una sola). Queda en el registro de movimientos con su nombre.
export const adminEstadiaCompletar = (clave, id, { noches = null, salida = null } = {}) => rpc('admin_estadia_completar', { p_clave: clave, p_id: id, p_noches: noches, p_salida: salida });
// La cronología de una reserva (cada cosa por separado, con fecha/hora y actor cuando constan). tipo: 'e' (armada) | 'a' (anotada).
export const recepcionCronologia = (clave, tipo, id) => rpc('recepcion_cronologia', { p_clave: clave, p_tipo: tipo, p_id: id });
// El historial único del dueño, con filtros: estados (lista), fechaTipo ('alta' | 'llegada' | 'ingreso' | 'salida') con desde/hasta, buscar, registroAbierto (solo los que falta cerrar).
export const adminReservasHistorial = (clave, { estados = [], fechaTipo = 'alta', desde = null, hasta = null, buscar = '', registroAbierto = false, limite = 50, desplazar = 0 } = {}) =>
  rpc('admin_reservas_historial', { p_clave: clave, p_estados: estados.length ? estados : null, p_fecha_tipo: fechaTipo, p_desde: desde || null, p_hasta: hasta || null, p_buscar: buscar.trim() || null, p_registro_abierto: !!registroAbierto, p_limite: limite, p_desplazar: desplazar });
// Registra o corrige la salida; el servidor valida rol y antigüedad con su propio reloj.
export const recepcionSalidaMarcar = (clave, id, salio = true, motivo = null) => rpc('recepcion_salida_corregir', { p_clave: clave, p_id: id, p_salio: salio, p_motivo: motivo });
// Deshace una extensión (o la vuelve a poner): solo el dueño. No se borra.
export const adminExtensionAnular = (clave, id, anular = true) => rpc('admin_extension_anular', { p_clave: clave, p_id: id, p_anular: anular });
// CHECK-IN A MANO (solo el dueño): cuando en el apuro no se llegó a hacer el check-in, el dueño carga a los huéspedes con los datos que tenga (ninguno es obligatorio). Quedan marcados
// como «cargados a mano». `huespedes` = lista de 1 a 12 con { nombre, apellido, email, telefono, doc_tipo, doc_numero, nacionalidad, localidad, domicilio, anio_nac } (los que haya).
export const adminCheckinManual = (clave, estadia, huespedes) => rpc('admin_checkin_manual', { p_clave: clave, p_estadia: estadia, p_huespedes: huespedes });
// Lo mismo en una reserva anotada que todavía no tiene check-in: arma la reserva con lo anotado. `cobro` = { forma: 'efectivo' | 'transferencia', medio } (el medio de pago es opcional).
export const adminCheckinManualAnotada = (clave, anotada, huespedes, cobro = null) =>
  rpc('admin_checkin_manual_anotada', { p_clave: clave, p_anotada: anotada, p_huespedes: huespedes, p_forma: cobro?.forma ?? 'efectivo', p_medio_pago: cobro?.medio ?? null });
// Completa o corrige los datos de uno ya cargado a mano.
export const adminCheckinManualEditar = (clave, id, datos) => rpc('admin_checkin_manual_editar', { p_clave: clave, p_id: id, p_datos: datos });
export const adminReservaMin = (clave, minutos) => rpc('admin_reserva_min', { p_clave: clave, p_min: minutos });

// Admin general
export const adminConfig = (clave) => rpc('admin_checkin_config', { p_clave: clave });
export const adminConfigGuardar = (clave, config) => rpc('admin_checkin_config_guardar', { p_clave: clave, p_config: config });
export const adminClaveRecepcion = (clave, nueva) => rpc('admin_checkin_clave_recepcion', { p_clave: clave, p_nueva: nueva });
export const adminHuespedes = (clave, buscar, limite = 50, antes = null) =>
  rpc('admin_huespedes', { p_clave: clave, p_buscar: buscar || null, p_limite: limite, p_antes: antes });
export const adminHuespedEditar = (clave, id, datos, habitacion, medioPago) =>
  rpc('admin_huesped_editar', { p_clave: clave, p_id: id, p_datos: conMedio(datos, medioPago), p_habitacion: habitacion || null });
// Medios de pago que elige recepción: el dueño los ve todos (también los quitados) y guarda la lista completa.
export const adminMediosPago = (clave) => rpc('admin_medios_pago', { p_clave: clave });
export const adminMediosPagoGuardar = (clave, lista) => rpc('admin_medios_pago_guardar', { p_clave: clave, p_lista: lista });
// Categorías de habitación y canales de venta: el dueño ve las dos listas (también lo quitado) y guarda una lista completa (tipo = 'categoria' o 'canal').
export const adminCatalogos = (clave) => rpc('admin_catalogos', { p_clave: clave });
export const adminCatalogoGuardar = (clave, tipo, lista) => rpc('admin_catalogo_guardar', { p_clave: clave, p_tipo: tipo, p_lista: lista });
// Equipo (solo el dueño): cada persona tiene un alias y su propia clave. Con id se cambia lo que se mande (alias, rol, clave nueva, activo);
// sin id se crea. Nada se borra: dar de baja deja a la persona inactiva.
export const adminEquipo = (clave) => rpc('admin_equipo', { p_clave: clave });
export const adminEquipoGuardar = (clave, { id = null, alias = null, rol = null, claveNueva = null, activo = null }) =>
  rpc('admin_equipo_guardar', { p_clave: clave, p_id: id, p_alias: alias, p_rol: rol, p_clave_usuario: claveNueva, p_activo: activo });
export const adminAuditoria = (clave, limite = 40) => rpc('admin_checkin_auditoria', { p_clave: clave, p_limite: limite });
// Padrón físico preliminar: solo el dueño; no habilita ni altera la disponibilidad de Reservas.
export const adminInventarioHabitaciones = (clave) => rpc('admin_inventario_habitaciones', { p_clave: clave });
export const adminInventarioReconciliar = (clave) => rpc('admin_inventario_reconciliar', { p_clave: clave });
export const adminInventarioOcupadasInicialAplicar = (clave, motivo) => rpc('admin_inventario_ocupadas_inicial_aplicar', { p_clave: clave, p_motivo: motivo });
export const adminInventarioVinculacionesIniciales = (clave) => rpc('admin_inventario_vinculaciones_iniciales', { p_clave: clave });
export const adminInventarioVinculacionInicialCerrar = (clave) => rpc('admin_inventario_vinculacion_inicial_cerrar', { p_clave: clave });
export const adminInventarioVincularEstadiaInicial = (clave, solicitud, estadia, destino, motivo) => rpc('admin_inventario_vincular_estadia_inicial', {
  p_clave: clave, p_solicitud: solicitud, p_estadia_id: estadia, p_habitacion_destino: destino, p_motivo: motivo
});
// Las entradas desplazadas por una extensión permanecen pendientes hasta una decisión explícita del dueño.
export const adminInventarioReubicacionesPendientes = (clave) => rpc('admin_inventario_reubicaciones_pendientes', { p_clave: clave });
export const adminInventarioReubicacionResolver = (clave, solicitud, id, destino, motivo) => rpc('admin_inventario_reubicacion_resolver', {
  p_clave: clave, p_solicitud: solicitud, p_reubicacion_id: id, p_habitacion_destino: destino, p_motivo: motivo
});
// Recepción solo recibe un conteo sin datos personales para explicar qué pasó tras extender.
export const recepcionExtensionReubicacionesPendientes = (clave, estadia) => rpc('recepcion_extension_reubicaciones_pendientes', { p_clave: clave, p_estadia_id: estadia });
export const adminInventarioConfigGuardar = (clave, habilitado, padron, reservas, desde, hasta, porVerificarRevisado = false) => rpc('admin_inventario_config_guardar', {
  p_clave: clave, p_habilitado: habilitado, p_padron_confirmado: padron, p_reservas_revisadas: reservas,
  p_cobertura_desde: desde || null, p_cobertura_hasta_exclusiva: hasta || null,
  p_por_verificar_revisado: porVerificarRevisado
});
export const adminInventarioCategoriaGuardar = (clave, id, categoria, motivo) => rpc('admin_inventario_categoria_guardar', {
  p_clave: clave, p_id: id, p_categoria_id: categoria === '' ? null : Number(categoria), p_motivo: motivo || 'Etiqueta física descriptiva'
});
export const inventarioSelectorHabitaciones = (clave, desde, noches, excluirAnotada = null, excluirEstadia = null, reservaFutura = true) => rpc('inventario_selector_habitaciones', {
  p_clave: clave, p_desde: desde, p_noches: Number(noches), p_excluir_estadia: excluirEstadia,
  p_excluir_anotada: excluirAnotada, p_reserva_futura: Boolean(reservaFutura)
});
export const adminEstadiaHabitacionMover = (clave, estadia, habitacion, motivo) => rpc('admin_estadia_habitacion_mover', {
  p_clave: clave, p_estadia_id: estadia, p_habitacion_destino: habitacion, p_motivo: motivo
});
export const adminInventarioHabitacionGuardar = (clave, habitacion, estado = 'por_verificar', motivo = null) =>
  rpc('admin_inventario_habitacion_guardar', { p_clave: clave, p_habitacion: habitacion, p_estado: estado, p_motivo: motivo });
export const adminInventarioHabitacionEstado = (clave, id, estado, motivo) =>
  rpc('admin_inventario_habitacion_estado', { p_clave: clave, p_id: id, p_estado: estado, p_motivo: motivo });
// Tablero simple del dueño: ocupada solo se confirma vinculando un check-in existente.
export const adminInventarioTableroEstadoGuardar = (clave, id, estado, motivo) =>
  rpc('admin_inventario_tablero_estado_guardar', { p_clave: clave, p_habitacion_id: id, p_estado: estado, p_motivo: motivo });
export const adminInventarioTableroDatos = (clave) => rpc('admin_inventario_tablero_datos', { p_clave: clave });
export const adminInventarioTableroConfigGuardar = (clave, cambios) =>
  rpc('admin_inventario_tablero_config_guardar_checkins', { p_clave: clave, p_cambios: cambios });
export const operacionesHabitaciones = (clave) => rpc('operaciones_habitaciones', { p_clave: clave });
export const operacionLimpiezaConfirmar = (clave, estadia, nota = null) =>
  rpc('operacion_habitacion_limpieza_confirmar', { p_clave: clave, p_estadia_id: estadia, p_nota: nota });
export const operacionMantenimientoGuardar = (clave, solicitud, habitacion, gravedad, dias, detalle) =>
  rpc('operacion_habitacion_mantenimiento_guardar', { p_clave: clave, p_solicitud: solicitud, p_habitacion_id: habitacion, p_gravedad: gravedad, p_dias: dias, p_detalle: detalle });
export const adminMantenimientoPrevisualizar = (clave, habitacion, dias) =>
  rpc('admin_mantenimiento_previsualizar', { p_clave: clave, p_habitacion_id: habitacion, p_dias: dias });
export const adminMantenimientoResolver = (clave, id, resolucion) =>
  rpc('admin_habitacion_mantenimiento_resolver', { p_clave: clave, p_id: id, p_resolucion: resolucion });
// Fotos del documento: el dueño ve todas las de un huésped (también las quitadas), pide permiso para subir una y quita o vuelve a poner.
// Quitar nunca borra: la foto sigue en Drive y en la base.
export const adminFotos = (clave, id) => rpc('admin_fotos', { p_clave: clave, p_id: id });
export const adminFotoPermiso = (clave, id) => rpc('admin_foto_permiso', { p_clave: clave, p_id: id });
export const adminFotoQuitar = (clave, fotoId, quitar = true) => rpc('admin_foto_quitar', { p_clave: clave, p_foto: fotoId, p_quitar: quitar });

export const MENSAJES = {
  clave_incorrecta: 'Clave incorrecta.',
  demasiados_intentos: 'Demasiados intentos. Esperá un minuto y probá de nuevo.',
  no_disponible: 'El check-in digital está apagado.',
  sesion_invalida: 'La sesión venció.',
  datos_invalidos: 'Hay datos que no son válidos. Revisalos.',
  habitacion_invalida: 'La habitación puede tener hasta 12 letras o números.',
  fuera_de_tiempo: 'Ya pasó el tiempo para editar. Pedile al administrador que lo corrija.',
  no_existe: 'Ese huésped ya no está en la lista. Actualizá la pantalla.',
  clave_corta: 'La clave tiene que tener al menos 8 caracteres.',
  config_invalida: 'Algún valor de la configuración no es válido.',
  consentimiento: 'Tenés que aceptar para poder enviar.',
  foto_requerida: 'Falta la foto del documento.',
  sin_drive: 'Para subir fotos primero hay que conectar Drive (más arriba, en «Conectar Drive para las fotos»).',
  alias_invalido: 'El nombre tiene que tener entre 1 y 30 letras.',
  alias_repetido: 'Ya hay otra persona activa con ese nombre. Elegí otro.',
  clave_repetida: 'Esa clave ya la usa otra persona. Elegí una distinta.',
  rol_invalido: 'Elegí qué puede hacer esta persona.',
  sin_permiso: 'Esto lo puede hacer solamente el dueño.',
  habitacion_invalida: 'Revisá el número de habitación e intentá de nuevo.',
  habitacion_duplicada: 'Ese número ya está en el padrón.',
  estado_invalido: 'Elegí un estado válido.',
  motivo_obligatorio: 'Contá brevemente por qué confirmás este estado (al menos 5 caracteres).',
  estado_derivado_requiere_evidencia: 'La ocupación y la falta de limpieza se derivan de movimientos registrados; no se cambian al dar de alta la habitación ni con un estado manual.',
  inventario_ocupada_requiere_checkin: 'Para marcar Ocupada, elegí y vinculá un check-in existente que siga activo.',
  inventario_checkin_real_requiere_salida: 'Hay un check-in real sin salida registrada. La habitación no se puede marcar libre ni volver a Por verificar.',
  inventario_activo_requiere_estado: 'Con el inventario activo, una habitación nueva no puede quedar Por verificar.',
  inventario_reserva_conflicto: 'El intervalo de la habitación se superpone con otra reserva. No se guardó ningún cambio.',
  inventario_vinculacion_inicial_cerrada: 'La conciliación inicial ya terminó; no se puede usar el vínculo inicial ahora.',
  inventario_inicial_sin_checkin: 'No hay un check-in existente y activo para vincular.',
  inventario_inicial_ya_vinculada: 'Esta estadía ya coincide con una habitación del padrón. No se cambió nada.',
  inventario_inicial_origen_ambiguo: 'Hay más de una estadía activa con ese código de habitación. Revisalo antes de vincular.',
  inventario_limpieza_pendiente: 'La habitación todavía requiere una salida confirmada y limpieza posterior. Recepción debe verificarla antes de continuar.',
  inventario_pendientes_sin_confirmar: 'Antes de activar, revisá y reconocé las habitaciones que seguirán “Por verificar”; no se podrán asignar ni entregar.',
  inventario_mantenimiento: 'La habitación tiene un bloqueo de mantenimiento para esas fechas.',
  inventario_config_checkin_no_disponible: 'El check-in elegido cambió o ya no está activo. Actualizá y elegilo de nuevo.',
  destino_estado: 'La habitación de destino no está disponible. Revisá su estado.',
  destino_vinculado_activo: 'La habitación de destino ya tiene un vínculo físico activo.',
  fechas_no_verificables: 'Faltan fechas verificables de la reserva.',
  fechas_destino_no_verificables: 'Hay una reserva del destino con fechas incompletas.',
  conflicto_salida_real: 'La estadía se cruza con una salida real registrada en el destino.',
  conflicto_reserva_destino: 'Las fechas se cruzan con una reserva del destino.',
  salida_real: 'Esta reserva tiene una salida real registrada y no puede ocupar hoy.',
  sin_checkin_activo: 'La reserva ya no tiene un check-in activo.',
  ya_vinculada: 'La reserva ya tiene un vínculo físico. Revisalo antes de cambiarlo.',
  estadia_anulada: 'La reserva está anulada y no puede vincularse.',
  mantenimiento: 'Hay un bloqueo de mantenimiento sin resolver en el destino.',
  inventario_vinculo_activo_revisar: 'Esta reserva tiene un vínculo físico activo. Revisá el vínculo antes de corregir la habitación; no se cambió ni se registró una salida.',
  inventario_movimiento_requiere_operacion_owner: 'Con el inventario activo, el cambio de habitación se hace con «Mover habitación» desde Salidas. No se guardó ningún cambio.',
  inventario_cobertura_desconocida: 'No se puede verificar la disponibilidad fuera del período conciliado.',
  inventario_estado_desconocido: 'El estado de la habitación todavía no está confirmado.',
  inventario_fecha_desconocida: 'Hay fechas de otra reserva sin confirmar; no se puede verificar el cruce.',
  inventario_habitacion_desconocida: 'La habitación no figura en el padrón conciliado.',
  inventario_habitacion_invalida: 'El número de habitación no es válido.',
  inventario_estado_no_disponible: 'La habitación no está disponible para el intervalo solicitado.',
  inventario_fuera_servicio: 'La habitación figura fuera de servicio para esas fechas.',
  inventario_intervalo_invalido: 'No se pudo validar el intervalo solicitado.',
  inventario_apagado: 'El piloto de inventario está apagado. No se registró ningún cambio.',
  inventario_mantenimiento_abierto: 'Hay un mantenimiento grave abierto. Resolverlo no confirma la limpieza.',
  inventario_ocupada_por_fechas: 'La habitación está ocupada por fechas en ese período. Revisá Inventario.',
  inventario_ocupacion_ingreso_bloqueado: 'La habitación quedó bloqueada. Revisá el estado en Inventario antes de registrar el ingreso.',
  inventario_ocupacion_limpieza_pendiente: 'Confirmá la limpieza en Inventario antes de registrar el ingreso.',
  inventario_ocupacion_reserva_conflicto: 'Ese período cruza una reserva existente. Revisá sus fechas antes de continuar.',
  inventario_ocupacion_conflicto: 'La habitación tiene otra ocupación o limpieza pendiente. Revisala en Inventario.',
  inventario_ocupacion_fechas_invalidas: 'Revisá las fechas y el estado de la habitación. La salida debe ser posterior al inicio.',
  inventario_ocupacion_reserva_preparada: 'Ya cargaste una reserva para esta ocupación. Continuá su check-in desde Reservas.',
  inventario_ocupacion_reserva_fechas: 'La habitación y la cantidad de noches deben coincidir con la ocupación de Inventario.',
  inventario_ocupacion_preparar_piloto: 'Cargá la reserva con el circuito de Inventario activo.',
  inventario_ocupacion_ya_empezo: 'La ocupación ya empezó. Si la habitación se desocupó, confirmá el fin de la ocupación temporal.',
  inventario_ocupacion_reserva_conservar: 'Hay una reserva real preparada. Revisala en Reservas. Si hicieron check-in, vinculalo y registrá la salida real desde Salidas.',
  inventario_ocupacion_ya_terminada: 'El fin de esta ocupación ya está registrado. Falta confirmar la limpieza.',
  inventario_ocupacion_no_en_curso: 'Esta ocupación no está en curso. Revisá el estado de la habitación.',
  inventario_ocupacion_no_vencida: 'La limpieza se puede confirmar después de la fecha y hora de salida.',
  inventario_ocupacion_checkin_incompatible: 'Elegí un check-in abierto con fechas vigentes durante esta ocupación.',
  inventario_reintentar_actividad: 'Hay otro movimiento de habitaciones en curso. No se hicieron cambios; volvé a intentar en unos segundos.',
  inventario_requiere_reconciliacion: 'No se puede activar todavía: revisá el padrón, las reservas y la cobertura, y resolvé los cruces o números desconocidos.',
  inventario_habitaciones_pendientes: 'Antes de activar, confirmá el estado de todas las habitaciones.',
  inventario_intervalo_invalido: 'Elegí fechas y una estadía válida para revisar habitaciones.',
  categoria_invalida: 'Elegí una categoría activa de Configuración o dejá la habitación sin categoría.',
  limpieza_salida_no_confirmada: 'La salida todavía no está registrada. No se puede confirmar la limpieza.',
  limpieza_habitacion_no_coincide: 'La habitación no coincide con la estadía.',
  limpieza_anterior_a_salida: 'La limpieza debe registrarse después de la salida.',
  limpieza_ya_registrada: 'La limpieza de esta salida ya está registrada.',
  mantenimiento_datos_invalidos: 'Revisá el tipo, plazo y detalle del mantenimiento.',
  mantenimiento_no_existe: 'No se encontró ese mantenimiento.',
  mantenimiento_ya_resuelto: 'Este mantenimiento ya está resuelto.',
  resolucion_obligatoria: 'Contá qué se resolvió (al menos 5 caracteres).',
  solicitud_reutilizada: 'Esta solicitud ya se usó con otros datos. Actualizá la pantalla antes de volver a intentarlo.',
  inventario_reubicacion_atomica_no_disponible: 'La habitación no se puede cambiar durante esta operación. No se guardaron cambios.',
  extension_requiere_dueno: 'La extensión se cruza con una reserva. Requiere dueño; recepción no puede reubicarla. No se guardó ningún cambio.',
  reubicacion_ya_resuelta: 'Esta tarea ya cambió o se resolvió. Actualizá Inventario antes de volver a intentar.',
  reubicacion_datos_cambiaron: 'La reserva o sus fechas cambiaron desde la vista previa. Actualizá Inventario y revisá el destino de nuevo.',
  inventario_reubicacion_pendiente: 'Esta reserva quedó pendiente de reubicar. El dueño debe asignarle otra habitación antes del check-in.',
  inventario_reubicaciones_pendientes: 'No se puede apagar el piloto mientras haya reservas pendientes de reubicar. Resolvelas en Inventario y volvé a intentar.',
  media_jornada_apagada: 'La media jornada todavía no está habilitada para este piloto.',
  media_jornada_ya_registrada: 'Ya hay una media jornada registrada para esta salida.',
  media_jornada_no_activa: 'La media jornada cambió o ya no está activa. Actualizá Salidas.',
  media_jornada_vencida: 'Ya pasó la hora de salida de la media jornada. Actualizá Salidas.',
  media_jornada_convertida: 'Esta media jornada ya forma parte de una noche completa; revisá esa extensión antes de corregir el cobro.',
  moneda_jornada_distinta: 'La noche completa debe conservar la moneda de la media jornada.',
  jornada_solo_checkout_hoy: 'La media jornada solo se puede registrar para una salida prevista hoy en Buenos Aires.',
  jornada_reserva_conflicto: 'El horario se superpone con otra reserva. No se guardó ningún cambio.',
  jornada_fecha_desconocida: 'No se puede verificar el horario porque hay fechas de reserva sin confirmar.',
  jornada_hora_invalida: 'Elegí una hora de salida válida, posterior a las 10:00.',
  inventario_media_jornada_incompatible: 'La media jornada no se puede usar mientras el piloto de inventario está activo. No se guardó ningún cambio.',
  conflicto_no_confirmado: 'El cruce ya no está vigente. Actualizá Salidas y revisá la extensión antes de guardar.',
  anotada_no_es_conflicto: 'La reserva ya no se cruza con esta extensión. Actualizá Salidas y volvé a revisar.',
  anotada_no_disponible: 'La reserva de llegada ya cambió. Actualizá Salidas; no se guardó la operación.',
  destinos_no_disponibles: 'No hay otra habitación verificada y libre para todo el tramo. No se guardó ningún cambio.',
  operacion_no_completada: 'No se pudo completar la operación. No se guardaron cambios; actualizá Salidas antes de reintentar.' ,
  solicitud_reutilizada: 'La solicitud ya se usó con otros datos. Actualizá Salidas y volvé a consultar el cruce.',
  habitacion_no_existe: 'No se encontró esa habitación. Actualizá la pantalla.',
  config_no_disponible: 'No se pudo cargar la configuración del inventario. Actualizá la pantalla.',
  usar_equipo: 'Las claves ahora se manejan desde «Equipo».',
  limite_fotos: 'Este huésped ya tiene 10 fotos. Quitá alguna para poder agregar otra.',
  base_obligatoria: 'Ese canal no se puede quitar ni dejar sin cobro: lo usan las reservas de antes.',
  canal_en_uso: 'Ese canal ya tiene reservas: no se puede cambiar si cobra o no. Creá otro canal si hace falta.',
  nombre_repetido: 'Hay dos opciones con el mismo nombre.',
  nombre_invalido: 'Algún nombre no es válido: hasta 40 letras o números, sin símbolos raros.',
  lista_invalida: 'La lista no es válida. Actualizá la pantalla y probá de nuevo.',
  reserva_anulada: 'Esa reserva está anulada. Solo el dueño la puede restaurar.',
  reserva_completa: 'Esa reserva ya tiene a todos sus huéspedes. Si falta alguien más, el dueño puede subir la cantidad de huéspedes.',
  reserva_vencida: 'Esa reserva ya pasó el tiempo en que recepción la ve. Pedile al dueño que la reabra.',
  reserva_cerrada: 'Esa reserva se cerró. Actualizá la pantalla.',
  sesion_requerida: 'Para activar los avisos tenés que entrar con tu clave (no con una sesión vieja). Salí y volvé a entrar.',
  anotada_cancelada: 'Esa reserva anotada está cancelada. Solo el dueño la puede restaurar.',
  anotada_ya_empezo: 'Esa reserva ya empezó el check-in. Actualizá la pantalla.',
  llegada_fuera_de_fecha: 'Esa reserva llega fuera de los días que ve recepción. Pedile al dueño que haga el check-in.',
  tiene_huespedes: 'Esa reserva ya tiene huéspedes: no se puede anular.',
  sin_huespedes: 'Esa reserva todavía no tiene ningún huésped: no se cierra, se anula.',
  estadia_ya_unida: 'Esa reserva ya está unida a otra reserva anotada.',
  habitacion_distinta: 'Tienen que ser la misma habitación.',
  fechas_lejanas: 'Las fechas están muy lejos una de otra (más de 10 días): no parecen ser la misma reserva.',
  ambas_con_anotada: 'Las dos reservas salen de reservas anotadas distintas: no se pueden unificar.',
  conservar_invalido: 'Esa no se puede conservar: tiene que quedar la que sale de una reserva anotada.',
  misma_reserva: 'Elegiste la misma reserva dos veces.',
  demasiados_huespedes: 'Una reserva puede tener hasta 12 huéspedes. Con esos ya se pasa.',
  ya_salio: 'Esa reserva ya está marcada como salida. Si se queda, destildá «Ya salió» y extendela.',
  habitacion_estadia_salio: 'La reserva tiene una salida efectiva; no se cambió la habitación.',
  habitacion_ocupada: 'No se puede guardar: las fechas se superponen con otra reserva o una estadía anterior no tiene salida efectiva confirmada. Revisá Próximas y Salidas; no se guardó ningún cambio.',
  disponibilidad_desconocida: 'No se puede confirmar que esté libre: faltan fechas o una salida efectiva. No se guardó ningún cambio.',
  usar_corregir_habitacion: 'No se guardó ningún cambio. Desde «Corregir reserva», guardá primero solo la habitación; los demás cambios quedan para un guardado aparte.',
  salida_desconocida: 'No se sabe cuándo sale esa reserva (es una reserva vieja sin noches). El dueño puede completar la salida que conoce.',
  salida_no_pendiente: 'La salida ya no está pendiente. Actualizá Salidas.',
  salida_ya_asignada: 'Otra persona ya se ocupa de esta salida. Si hace falta reasignarla, pedile al dueño que la tome.',
  salida_sin_responsable: 'Esta salida ya no tiene responsable asignado. Actualizá Salidas.',
  programador_no_disponible: 'No se pudo verificar el programador. Los avisos siguen apagados.',
  excede_saldo: 'Ese cobro es más de lo que falta cobrar de la extensión.',
  extension_sin_cobro: 'Esa extensión no se cobra acá (ya está cubierta o se factura aparte).',
  ya_tiene_salida: 'Esa reserva ya tiene la salida cargada: no se pisa.',
  sin_noches: 'Esa reserva no tiene cargadas las noches: corregila primero (cuántas noches se queda).',
  no_se_puede_deshacer: 'No se puede deshacer: la reserva se corrigió a mano y ya no alcanza para restarle esta extensión. Corregí la reserva.',
  no_es_manual: 'Ese huésped hizo su propio check-in: se corrige desde «Huéspedes», no desde acá.'
};

export const textoError = (e) => (e?.codigo ? MENSAJES[e.codigo] ?? e.codigo : 'No se pudo conectar. Revisá tu conexión e intentá de nuevo.');
export const textoCodigo = (codigo) => MENSAJES[codigo] ?? 'No se pudo completar. Intentá de nuevo.';

export const adminInventarioHistorialBuscar = (clave, habitacionId, buscar = '', offset = 0) =>
  rpc('admin_inventario_tablero_historial_buscar', { p_clave: clave, p_habitacion_id: habitacionId, p_buscar: buscar, p_offset: offset, p_limit: 25 });

export const adminReservaHabitacionHistoricaCorregir = (clave, id, habitacion, motivo) =>
  rpc('admin_reserva_habitacion_historica_corregir', { p_clave: clave, p_id: id, p_habitacion: habitacion, p_motivo: motivo });

export const adminInventarioVincularCheckinInicial = (clave, solicitud, checkin, estadia, destino, motivo) =>
  rpc('admin_inventario_vincular_checkin_inicial', { p_clave: clave, p_solicitud: solicitud, p_checkin_id: checkin, p_estadia_id: estadia, p_habitacion_destino: destino, p_motivo: motivo });

export const adminInventarioVinculoCorregir = (clave, solicitud, estadia, origen, registrada, destino, motivo) =>
  rpc('admin_inventario_vinculo_corregir', { p_clave: clave, p_solicitud: solicitud, p_estadia_id: estadia, p_habitacion_origen: origen, p_habitacion_registrada: registrada, p_habitacion_destino: destino, p_motivo: motivo });

export const adminCheckinsHistoricosBuscar = (clave, buscar, offset = 0) =>
  rpc('admin_checkins_historicos_buscar', { p_clave: clave, p_buscar: buscar, p_offset: offset, p_limit: 25 });
export const adminCheckinHabitacionHistoricaCorregir = (clave, checkinId, anterior, habitacion, motivo) =>
  rpc('admin_checkin_habitacion_historica_corregir', { p_clave: clave, p_checkin_id: checkinId, p_anterior: anterior, p_habitacion: habitacion, p_motivo: motivo });
