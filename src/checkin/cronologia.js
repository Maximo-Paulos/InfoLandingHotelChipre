// La cronología de una reserva: cuentas de texto puras (sin pantalla ni red), así se prueban con node. La base entrega cada evento con { tipo, etiqueta, en, fecha, actor, detalle }:
//   en = fecha y hora (null si solo se sabe el día) · fecha = el día (cuando no hay hora) · actor = null si no consta. Acá NO se inventa nada: lo que falta se dice «sin hora registrada» o «sin dato».
//   Las horas se muestran siempre en hora de Buenos Aires.
const ZONA = 'America/Argentina/Buenos_Aires';
// «mar 01/12»: el día de la semana, el día y el mes (armado a mano para que se vea igual en todos los navegadores).
const corto = (fecha, zona) => {
  const partes = Object.fromEntries(new Intl.DateTimeFormat('es-AR', { timeZone: zona, weekday: 'short', day: '2-digit', month: '2-digit' }).formatToParts(fecha).map((x) => [x.type, x.value]));
  return `${String(partes.weekday).replace('.', '')} ${partes.day}/${partes.month}`;
};
const dia = (iso) => corto(new Date(iso), ZONA);
const hora = (iso) => new Intl.DateTimeFormat('es-AR', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
// Un día suelto («2026-12-01», sin hora) como «mar 01/12».
export const diaTexto = (f) => (f ? corto(new Date(`${String(f).slice(0, 10)}T12:00:00Z`), 'UTC') : '');
// Fecha y hora real: «mar 01/12 15:00».
export const momentoAR = (iso) => (iso ? `${dia(iso)} ${hora(iso)}` : '');

// Cuándo pasó un evento: con hora «mar 01/12 15:00»; si solo se sabe el día «mar 01/12 · sin hora registrada».
export const momentoTexto = (ev) => (ev.en ? momentoAR(ev.en) : ev.fecha ? `${diaTexto(ev.fecha)} · sin hora registrada` : 'sin fecha');
// Quién: «por Lucía» o, si no consta, «quién: sin dato» (nunca se inventa).
export const actorTexto = (ev) => (ev.actor ? `por ${ev.actor}` : 'quién: sin dato');

const miles = (n) => Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 });
const plata = (m, mon) => `${mon ?? 'ARS'} ${miles(m)}`;
const noches = (n) => `${n} ${Number(n) === 1 ? 'noche' : 'noches'}`;
export const COBERTURA = { cobro: 'a cobrar', cubierta: 'a $0, ya cubierta', factura_aparte: 'factura aparte (sin cobro)' };

// Las líneas de detalle de un evento (texto simple, una por línea).
export function detalleTexto(ev) {
  const d = ev.detalle ?? {};
  switch (ev.tipo) {
    case 'llegada_prevista': return d.noches ? [`${noches(d.noches)} anotadas`] : [];
    case 'anotada_creada': return [d.titular ? `A nombre de ${d.titular}` : null, d.numero != null ? `N.º ${d.numero}` : null].filter(Boolean);
    case 'estadia_alta': return [d.numero != null ? `N.º ${d.numero}` : null, d.esperados ? `Se esperan ${d.esperados} ${Number(d.esperados) === 1 ? 'huésped' : 'huéspedes'}` : null].filter(Boolean);
    case 'sena': return [`Seña ${plata(d.monto, d.moneda)}`];
    case 'cobro_original': return [`${plata(d.monto, d.moneda)} en el hotel${d.medio_pago ? ` · ${d.medio_pago}` : ''}`, Number(d.total) !== Number(d.monto) ? `Total de la reserva ${plata(d.total, d.moneda)} (la diferencia es la seña)` : null].filter(Boolean);
    case 'sin_cobro': return ['No se cobra acá: se factura aparte'];
    case 'ingreso_real': case 'ingreso_a_mano': return [d.huesped ?? 'Sin nombre', d.quitado ? 'ELIMINADO (solo lo ve el dueño)' : null, ev.tipo === 'ingreso_real' && d.habilito ? `Código dado por ${d.habilito}` : null].filter(Boolean);
    case 'huesped_quitado': return [d.huesped ?? 'Sin nombre'];
    case 'extension': if (d.noches == null) return []; return [`+${noches(d.noches)} · ${d.cobertura === 'cobro' ? plata(d.monto, d.moneda) : COBERTURA[d.cobertura] ?? d.cobertura}`,
      d.salida_anterior && d.salida_nueva ? `Salía ${diaTexto(d.salida_anterior)} · ahora sale ${diaTexto(d.salida_nueva)}` : null, d.nota ? `«${d.nota}»` : null, d.anulada ? 'DESHECHA' : null].filter(Boolean);
    case 'extension_deshecha': return [`Se deshizo la extensión de ${noches(d.noches)}`];
    case 'cobro_extension': if (d.monto == null) return []; return [`${plata(d.monto, d.moneda)}${d.medio_pago ? ` · ${d.medio_pago}` : ''}`, d.registrado_en && ev.en && Math.abs(new Date(d.registrado_en) - new Date(ev.en)) > 120000 ? `Registrado el ${momentoAR(d.registrado_en)}` : null,
      d.nota ? `«${d.nota}»` : null, d.anulado ? 'ANULADO' : null].filter(Boolean);
    case 'cobro_anulado': return [`Se anuló el cobro de ${plata(d.monto, d.moneda)}`];
    case 'cierre_admin': return [d.esperados ? `Se esperaban ${d.esperados}; ya no se espera a los que faltan` : null].filter(Boolean);
    case 'completado': return [d.salida_conocida ? `Salida conocida: ${diaTexto(d.salida_conocida)}` : null, d.noches ? `Noches: ${d.noches}` : null].filter(Boolean);
    case 'eliminada': return d.unificada_con != null ? [`Unificada con la N.º ${d.unificada_con}`] : [];
    case 'estadia_editar': return d.habitacion_anterior != null && d.habitacion_nueva != null
      ? [`Habitación: ${d.habitacion_anterior} → ${d.habitacion_nueva}`]
      : d.campos?.length ? [`Cambió: ${d.campos.join(', ')}`] : [];
    case 'salida_original': return [d.nuevo?.salio_en ? `Salida registrada: ${momentoAR(d.nuevo.salio_en)}` : null].filter(Boolean);
    case 'correccion_salida': return [
      d.anterior?.salio_en ? `Antes: salida marcada ${momentoAR(d.anterior.salio_en)}` : 'Antes: no había una salida marcada',
      d.nuevo?.salio_en ? `Ahora: salida marcada ${momentoAR(d.nuevo.salio_en)}` : 'Ahora: sin salida marcada',
      d.motivo ? `Motivo: ${d.motivo}` : null
    ].filter(Boolean);
    case 'correccion_checkin': return [
      d.anterior?.activo === true ? 'Antes: check-in activo' : d.anterior?.activo === false ? 'Antes: check-in quitado' : null,
      d.nuevo?.activo === true ? 'Ahora: check-in activo' : d.nuevo?.activo === false ? 'Ahora: check-in quitado' : null,
      d.motivo ? `Motivo: ${d.motivo}` : null
    ].filter(Boolean);
    case 'reserva_completar': return [d.campo ? `${d.campo === 'noches' ? 'Noches' : 'Salida'}: ${d.campo === 'salida' ? diaTexto(d.valor) : d.valor}` : null].filter(Boolean);
    default: return [];
  }
}

// Las fechas de la reserva, TODAS por separado (la llegada prevista, el alta y el ingreso real no son lo mismo), para el encabezado.
//   fila: la reserva (private.reserva_fila_json). Devuelve [{ titulo, valor, nota? }].
export function fechasReserva(fila) {
  const f = fila ?? {};
  const out = [];
  out.push({ titulo: 'Llegada prevista', valor: f.llegada_prevista ? diaTexto(f.llegada_prevista) : 'No consta (reserva abierta sin anotar antes)' });
  out.push({ titulo: 'Alta en la app', valor: f.alta ? momentoAR(f.alta) : 'No consta', nota: f.alta_por ? `por ${f.alta_por}` : 'quién: sin dato' });
  if (f.llegada_real) out.push({ titulo: 'Llegada real (recepción)', valor: momentoAR(f.llegada_real), nota: f.llegada_real_por ? `por ${f.llegada_real_por}` : 'quién: sin dato' });
  if (f.noche_operativa) out.push({ titulo: 'Noche operativa', valor: diaTexto(f.noche_operativa), nota: 'Fecha usada para calcular la salida prevista' });
  if (f.tipo !== 'anotada') {
    out.push({ titulo: 'Ingreso real (check-in del huésped)', valor: f.ingreso_real ? momentoAR(f.ingreso_real) : f.ingreso_a_mano ? 'No consta: solo hay check-in cargado a mano' : 'Todavía no ingresó nadie', nota: f.ingreso_a_mano ? `Cargado a mano el ${momentoAR(f.ingreso_a_mano)}` : undefined });
    out.push({ titulo: 'Salida efectiva', valor: f.salio_en ? momentoAR(f.salio_en) : 'Todavía no marcada', nota: f.salio_en ? (f.salio_por ? `por ${f.salio_por}` : 'quién: sin dato') : undefined });
  }
  const fuente = { noches: 'calculada: llegada + noches', conocida: 'dato completado por el dueño', prevista: 'prevista' }[f.salida_fuente];
  out.push({ titulo: 'Salida prevista', valor: f.salida ? diaTexto(f.salida) : 'Desconocida', nota: f.salida ? fuente : 'reserva vieja sin noches: el dueño puede completar el dato' });
  if (f.cerrada_en) out.push({ titulo: 'Cierre administrativo del registro', valor: momentoAR(f.cerrada_en), nota: `${f.cerrada_por ? `por ${f.cerrada_por}` : 'quién: sin dato'} · no es la salida` });
  return out;
}

// Los chips de estado de una reserva: estado y registro de huéspedes por separado.
export const ESTADOS = { pendiente: 'Pendiente de llegar', sin_ingresos: 'Todavía no entró nadie', en_estadia: 'En estadía', salio: 'Salió', cancelada: 'Cancelada', eliminada: 'Eliminada' };
export const REGISTROS = { abierto: 'Falta cerrar el registro', completo: 'Registro completo', cerrado: 'Registro cerrado (administrativo)' };
