import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from '../data/api.js';
import ReservaForm from '../checkin/ReservaForm.jsx';
import BarraPersonal from '../BarraPersonal.jsx';
import {
  adminCatalogos,
  adminMediosPago,
  adminInventarioHabitacionGuardar,
  adminInventarioHistorialBuscar,
  adminInventarioTableroConfigGuardar,
  adminInventarioTableroDatos,
  adminInventarioTableroEstadoGuardar,
  adminInventarioVincularCheckinInicial,
  adminInventarioVinculoCorregir,
  textoCodigo
} from '../checkin/checkinApi.js';
import { useNoIndexar } from '../personal.js';
import { LoginAdmin, useSesionAdmin } from './sesionAdmin.jsx';

const OPCIONES = [
  ['lista', 'Libre'],
  ['ocupada', 'Ocupada'],
  ['falta_limpiar', 'En limpieza'],
  ['fuera_servicio', 'Bloqueada']
];
const ETIQUETAS = Object.fromEntries(OPCIONES);
const claveHabitacion = (valor) => String(valor ?? '').trim().toUpperCase();
const compararHabitaciones = (a, b) => {
  const aa = String(a ?? '').trim();
  const bb = String(b ?? '').trim();
  const na = /^\d+$/.test(aa);
  const nb = /^\d+$/.test(bb);
  if (na && nb) return Number(aa) - Number(bb) || aa.localeCompare(bb, 'es-AR');
  if (na !== nb) return na ? -1 : 1;
  return aa.localeCompare(bb, 'es-AR', { numeric: true, sensitivity: 'base' });
};
const fechaDia = (iso) => iso ? new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires'
}).format(new Date(`${String(iso).slice(0, 10)}T12:00:00-03:00`)) : 'sin fecha';
const fechaHora = (iso) => iso ? new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires'
}).format(new Date(iso)) : 'sin registrar';

export default function Inventario() {
  useNoIndexar('Inventario');
  const sesion = useSesionAdmin();
  if (sesion.fase !== 'ok') return <LoginAdmin sesion={sesion} />;
  return <Tablero clave={sesion.clave} salir={sesion.salir} />;
}

function Tablero({ clave, salir }) {
  const [datos, setDatos] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [mensaje, setMensaje] = useState('');
  const [borradores, setBorradores] = useState({});
  const [dialogoAlta, setDialogoAlta] = useState(false);
  const [numeroNuevo, setNumeroNuevo] = useState('');
  const [fechadas, setFechadas] = useState(null);
  const [editarFechada, setEditarFechada] = useState(null);
  const pedidoFechadas = useRef(0);

  const cargarFechadas = useCallback(async () => {
    const pedido = ++pedidoFechadas.current;
    const r = await rpc('admin_inventario_ocupaciones_fechadas', { p_clave: clave });
    if (pedido !== pedidoFechadas.current) return;
    if (!r?.ok) throw new Error(textoCodigo(r?.error));
    setFechadas(r);
  }, [clave]);
  useEffect(() => {
    const actualizar = () => cargarFechadas().catch(() => {});
    actualizar();
    const reloj = setInterval(actualizar, 30000);
    return () => clearInterval(reloj);
  }, [cargarFechadas]);

  const guardarFechada = async (datosFechada) => {
    const { room, ocupacion, accion } = editarFechada;
    const r = await rpc('admin_inventario_ocupacion_guardar', {
      p_clave: clave, p_habitacion_id: room.id, p_accion: accion,
      p_id: ocupacion?.id ?? null, p_version: ocupacion?.version ?? null,
      p_desde: datosFechada.desde || null, p_hasta: datosFechada.hasta || null,
      p_checkin_id: datosFechada.checkin || null, p_motivo: datosFechada.motivo
    });
    if (!r?.ok) throw new Error(textoCodigo(r?.error));
    setEditarFechada(null);
    setBorradores((anteriores) => {
      const siguientes = { ...anteriores };
      delete siguientes[String(room.id)];
      return siguientes;
    });
    await Promise.all([cargarFechadas(), cargar()]);
  };

  const prepararReserva = async (formulario) => {
    const o = editarFechada.ocupacion;
    const r = await rpc('admin_inventario_ocupacion_preparar_reserva', {
      p_clave: clave, p_id: o.id, p_version: o.version, p_formulario: formulario
    });
    if (!r?.ok) return { ok: false, mensaje: textoCodigo(r?.error), campos: r?.campos };
    setEditarFechada(null);
    setMensaje('Reserva cargada. Continuá el check-in desde Reservas y después vinculalo acá.');
    await cargarFechadas().catch(() => setFechadas(null));
    return { ok: true };
  };

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    try {
      const r = await adminInventarioTableroDatos(clave);
      if (!r?.ok) throw new Error(textoCodigo(r?.error));
      setDatos(r);
    } catch (e) {
      setDatos(null);
      setError(e?.message || 'No se pudo cargar el estado de habitaciones.');
    } finally {
      setCargando(false);
    }
  }, [clave]);
  useEffect(() => { cargar(); }, [cargar]);

  const habitaciones = useMemo(() => [...(datos?.habitaciones ?? [])]
    .sort((a, b) => compararHabitaciones(a.habitacion, b.habitacion)), [datos]);
  const setupAbierto = datos?.abierto === true;
  const vinculadas = datos?.vinculadas ?? [];

  const linkDe = useCallback((room) => vinculadas.filter((v) =>
    claveHabitacion(v.habitacion) === claveHabitacion(room.habitacion)), [vinculadas]);

  const hechos = useCallback((room) => {
    const links = linkDe(room);
    const activos = links.filter((v) => !v.salio_en && Number(v.checkins) > 0);
    const linkSinCheckin = links.some((v) => !v.salio_en && Number(v.checkins) === 0);
    const ultimaSalidaReal = links.filter((v) => v.salio_en)
      .sort((a, b) => String(b.salio_en).localeCompare(String(a.salio_en)) || Number(b.estadia_id) - Number(a.estadia_id))[0];
    const conflicto = activos.length > 1 || linkSinCheckin;
    if (conflicto) return {
      links, activos, ultimaSalidaReal, conflicto, estado: '',
      detalle: 'Hay un vínculo físico que requiere revisión. No se cambió ni se desvinculó ninguna estadía.'
    };
    if (activos.length === 1) {
      const s = activos[0];
      return {
        links, activos, ultimaSalidaReal, conflicto, estado: 'ocupada',
        detalle: `Check-in vinculado · reserva #${s.estadia_id} · ingreso ${fechaDia(s.llegada)} · salida prevista ${fechaDia(s.salida_prevista)} (incluye extensiones).`
      };
    }
    const estadoManualVigente = ['falta_limpiar', 'fuera_servicio'].includes(room.estado)
      && (!ultimaSalidaReal?.limpiada_en || !room.estado_desde
        || new Date(room.estado_desde).getTime() >= new Date(ultimaSalidaReal.limpiada_en).getTime());
    if (estadoManualVigente) return {
      links, activos, ultimaSalidaReal, conflicto, estado: room.estado,
      detalle: room.estado === 'fuera_servicio'
        ? 'Bloqueada por el dueño.'
        : ultimaSalidaReal
          ? `Salida real registrada ${fechaHora(ultimaSalidaReal.salio_en)} · falta confirmar limpieza.`
          : ''
    };
    if (ultimaSalidaReal && !ultimaSalidaReal.limpiada_en) return {
      links, activos, ultimaSalidaReal, conflicto, estado: 'falta_limpiar',
      detalle: `Salida real registrada ${fechaHora(ultimaSalidaReal.salio_en)} · falta confirmar limpieza.`
    };
    if (ultimaSalidaReal?.limpiada_en) return {
      links, activos, ultimaSalidaReal, conflicto, estado: 'lista', detalle: ''
    };
    if (room.estado === 'ocupada') return {
      links, activos, ultimaSalidaReal, conflicto, estado: '',
      detalle: 'Figura Ocupada, pero no hay un check-in vinculado activo. Revisá el estado; no se inventó una salida.'
    };
    return {
      links, activos, ultimaSalidaReal, conflicto,
      estado: room.estado === 'por_verificar' ? '' : room.estado,
      detalle: ''
    };
  }, [linkDe]);

  const borradorDe = (room) => borradores[String(room.id)] ?? null;
  const estadoElegido = (room, f) => borradorDe(room)?.estado ?? f.estado;
  const cambiarEstado = (room, estado, f) => {
    const id = String(room.id);
    setError('');
    setMensaje('');
    setBorradores((old) => ({
      ...old,
      [id]: {
        estado,
        estadiaId: estado === 'ocupada' ? (old[id]?.estadiaId ?? '') : '',
        motivo: '',
        solicitud: old[id]?.solicitud || globalThis.crypto?.randomUUID?.() || '',
        actualizado: room.actualizado,
        estadoBase: room.estado
      }
    }));
  };
  const actualizarBorrador = (room, cambios) => {
    const id = String(room.id);
    setBorradores((old) => ({
      ...old,
      [id]: { ...(old[id] ?? { estado: '', actualizado: room.actualizado, estadoBase: room.estado }), ...cambios }
    }));
  };
  const descartarBorradores = () => setBorradores({});

  const validar = () => {
    const items = Object.values(borradores);
    return items.every((b) => ['lista', 'ocupada', 'falta_limpiar', 'fuera_servicio'].includes(b.estado)
      && String(b.motivo ?? '').trim().length >= 5 && String(b.motivo ?? '').trim().length <= 300
      && (b.estado !== 'ocupada' || (b.estadiaId && b.checkin?.checkin_id && b.solicitud)));
  };

  const guardarTodo = async () => {
    if (!setupAbierto) return;
    if (!validar()) {
      setError('Completá el motivo de cada cambio y elegí un check-in para las habitaciones Ocupadas.');
      return;
    }
    const cambios = Object.entries(borradores).map(([id, b]) => ({
      habitacion_id: Number(id), estado: b.estado,
      estadia_id: b.estado === 'ocupada' ? Number(b.estadiaId) : null,
      checkin_id: b.estado === 'ocupada' ? Number(b.checkin?.checkin_id) : null,
      solicitud: b.estado === 'ocupada' ? b.solicitud : null,
      motivo: String(b.motivo).trim(), actualizado: b.actualizado
    }));
    setGuardando(true);
    setError('');
    setMensaje('');
    try {
      const r = await adminInventarioTableroConfigGuardar(clave, cambios);
      if (!r?.ok) {
        setError(textoCodigo(r?.error) || 'No se guardó la configuración. Actualizá y revisá los cambios.');
        descartarBorradores();
        await cargar();
        return;
      }
      descartarBorradores();
      await cargar();
      setMensaje('Estado de habitaciones guardado. Las que no configuraste siguen Por verificar.');
    } catch (e) {
      setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo confirmar el guardado. Actualizá para verificar el estado antes de volver a intentar.');
      descartarBorradores();
      await cargar();
    } finally {
      setGuardando(false);
    }
  };

  const revisarVinculo = async (room, stay) => {
    const destino = window.prompt(`¿Cuál es la habitación correcta para la reserva #${stay.estadia_id}?`);
    if (destino == null) return;
    const motivo = window.prompt('Explicá qué verificaste para corregir el vínculo (mínimo 5 caracteres).');
    if (motivo == null) return;
    if (!window.confirm(`Confirmás que la reserva ya estaba en Hab. ${destino.trim()} y que Hab. ${room.habitacion} era un dato equivocado. Esta corrección no registra traslado ni salida; revisá el estado del cuarto de origen. ¿Confirmás?`)) return;
    const solicitud = globalThis.crypto?.randomUUID?.();
    if (!solicitud || motivo.trim().length < 5) { setError('Escribí un motivo de al menos 5 caracteres.'); return; }
    setGuardando(true); setError(''); setMensaje('');
    try {
      const r = await adminInventarioVinculoCorregir(clave, solicitud, stay.estadia_id, room.habitacion, stay.habitacion_reserva ?? null, destino.trim(), motivo.trim());
      if (!r?.ok) { setError(textoCodigo(r?.error) || 'No se pudo corregir el vínculo. Revisá y actualizá.'); return; }
      await cargar();
      setMensaje(`Vínculo corregido a Hab. ${r.habitacion}. No se registró una salida.`);
    } catch (e) {
      setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo confirmar la corrección. Actualizá para revisar el vínculo.');
    } finally { setGuardando(false); }
  };

  const guardarUna = async (room, f) => {
    const b = borradorDe(room);
    if (!b || !validar()) {
      setError('Completá el motivo y elegí un check-in si seleccionaste Ocupada.');
      return;
    }
    setGuardando(true);
    setError('');
    setMensaje('');
    try {
      let r;
      if (b.estado === 'ocupada') {
        r = await adminInventarioVincularCheckinInicial(clave, b.solicitud, Number(b.checkin.checkin_id), Number(b.estadiaId), room.habitacion, b.motivo.trim());
      } else {
        r = await adminInventarioTableroEstadoGuardar(clave, room.id, b.estado, b.motivo.trim());
      }
      if (!r?.ok) {
        setError(textoCodigo(r?.error) || 'No se guardó el estado. Actualizá y revisá la habitación.');
        descartarBorradores();
        await cargar();
        return;
      }
      descartarBorradores();
      await cargar();
      setMensaje(r.limpieza_registrada
        ? `Hab. ${room.habitacion}: limpieza confirmada para la salida real registrada.`
        : b.estado === 'ocupada'
          ? `Hab. ${room.habitacion}: check-in existente vinculado, sin crear otra reserva.`
          : `Hab. ${room.habitacion}: estado guardado como ${ETIQUETAS[b.estado]}.`);
    } catch (e) {
      setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo guardar. Actualizá para comprobar el estado antes de volver a intentar.');
      descartarBorradores();
      await cargar();
    } finally {
      setGuardando(false);
    }
  };

  const altaHabitacion = async (event) => {
    event.preventDefault();
    const numero = numeroNuevo.trim();
    if (!numero || numero.length > 12) {
      setError('Ingresá un número o código de habitación válido.');
      return;
    }
    setGuardando(true);
    setError('');
    try {
      const r = await adminInventarioHabitacionGuardar(clave, numero, 'por_verificar', null);
      if (!r?.ok) {
        setError(textoCodigo(r?.error) || 'No se pudo agregar la habitación.');
        return;
      }
      setNumeroNuevo('');
      setDialogoAlta(false);
      await cargar();
      setMensaje(`Hab. ${r.habitacion}: agregada Por verificar. Configurá solo esta tarjeta cuando corresponda.`);
    } catch (e) {
      setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo agregar la habitación.');
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="page personal inv-tablero-page">
      <BarraPersonal titulo="Estado de habitaciones" actual="inventario" salir={salir} />
      <main className="card inv-tablero-card">
        <header className="inv-tablero-header">
          <h1>Habitaciones</h1>
          <button type="button" className="btn mini claro" onClick={() => setDialogoAlta(true)} disabled={guardando}>
            Agregar habitación
          </button>
        </header>
        {setupAbierto && <p className="inv-tablero-intro">Elegí los estados que verificaste. Las que no cambies quedan Por verificar.</p>}
        {error && <p className="ed-error" role="alert">{error}</p>}
        {mensaje && <p className="ed-ok" role="status">{mensaje}</p>}
        {cargando && <p className="intro" role="status">Actualizando habitaciones…</p>}
        {datos && !cargando && (
          <>
            <div className="inv-tablero-tools">
              <span>{habitaciones.length === 1 ? '1 habitación' : `${habitaciones.length} habitaciones`}</span>
              <button type="button" className="btn mini claro" onClick={() => { cargar(); cargarFechadas().catch(() => {}); }} disabled={guardando}>Actualizar</button>
            </div>
            <ul className="inv-tablero-lista" aria-label="Habitaciones en orden numérico">
              {habitaciones.map((room) => {
                const id = String(room.id);
                const f = hechos(room);
                const draft = borradorDe(room);
                const periodos = fechadas?.ocupaciones.filter((o) => Number(o.habitacion_id) === Number(room.id)) ?? [];
                const vigente = periodos.find((o) => o.estado !== 'programada');
                const elegido = f.activos.length ? f.estado : (vigente?.estado ?? estadoElegido(room, f));
                const active = f.activos.length > 0;
                const occupiedSelected = elegido === 'ocupada' && !active && !vigente;
                const mayLink = setupAbierto || room.estado === 'por_verificar';
                const mayEdit = !f.conflicto && !active && !vigente;
                return (
                  <li className="inv-tablero-room" key={room.id} aria-label={`Habitación ${room.habitacion}`}>
                    <div className="inv-tablero-room-head">
                      <h2>Hab. {room.habitacion}</h2>
                      <select
                        aria-label={`Estado Hab. ${room.habitacion}`}
                        value={elegido}
                        disabled={guardando || !mayEdit}
                        onChange={(e) => cambiarEstado(room, e.target.value, f)}
                      >
                        <option value="" disabled>{room.estado === 'por_verificar' ? 'Por verificar' : 'Elegí un estado'}</option>
                        {OPCIONES.map(([key, label]) => (
                          <option key={key} value={key} disabled={key === 'ocupada' && !mayLink}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {fechadas && !active && !f.conflicto && !vigente && !['fuera_servicio', 'falta_limpiar'].includes(f.estado) && <button type="button" className="btn mini claro"
                      disabled={guardando || !!draft} onClick={() => setEditarFechada({ room, accion: 'crear' })}>Ocupada por fechas (sin check-in)</button>}
                    {periodos.map((o) => <div className="inv-tablero-reserva" key={o.id}>
                      <strong>{o.estado === 'programada' ? 'Ocupación programada' : ETIQUETAS[o.estado]} · sin check-in</strong>
                      <span>{fechaDia(o.desde)} a {fechaDia(o.hasta)} · salida prevista a las 10:00</span>
                      {o.terminada_en && <span>Fin de la ocupación temporal confirmado {fechaHora(o.terminada_en)}</span>}
                      {o.estado === 'ocupada' && o.reserva_preparada_abierta && <span>Revisá la reserva desde Reservas. Si ya hicieron check-in, vinculalo primero y usá Salidas para registrar la salida real.</span>}
                      {o.reserva_preparada_id && <span>Reserva #{o.reserva_preparada_id} cargada · Falta vincular el check-in</span>}
                      <div className="inv-tablero-actions">
                        {o.estado === 'ocupada' && !o.reserva_preparada_id && datos.piloto_apagado && <button type="button" className="btn mini claro"
                          onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'preparar' })}>Cargar reserva de esta ocupación</button>}
                        {!o.terminada_en && <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'extender' })}>Extender fecha</button>}
                        {o.estado === 'programada' && !o.reserva_preparada_id && <>
                          <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'corregir' })}>Corregir fechas</button>
                          <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'anular' })}>Anular ocupación programada</button>
                        </>}
                        {o.estado === 'ocupada' && !o.reserva_preparada_abierta &&
                          <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'terminar' })}>Confirmar fin de ocupación temporal</button>}
                        {o.estado === 'ocupada' && <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'vincular' })}>Vincular check-in real</button>}
                        {o.estado === 'falta_limpiar' && <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'limpiar' })}>Confirmar limpieza</button>}
                      </div>
                    </div>)}
                    {f.detalle && <p className="inv-tablero-detail">{f.detalle}</p>}
                    {f.conflicto && <p className="ed-error inv-tablero-inline-error" role="alert">No se puede cambiar el estado hasta revisar el vínculo existente.</p>}
                    {f.conflicto && datos?.piloto_apagado && f.activos.map((stay) => <div className="inv-tablero-reserva" key={stay.estadia_id}>
                      <span>Reserva #{stay.estadia_id} · vínculo activo que requiere revisión{claveHabitacion(stay.habitacion_reserva) !== claveHabitacion(room.habitacion) ? ` · reserva: Hab. ${stay.habitacion_reserva || 'sin dato'}` : ''}</span>
                      <button type="button" className="btn mini claro" disabled={guardando}
                        onClick={() => revisarVinculo(room, stay)}>Revisar y corregir este vínculo</button>
                    </div>)}
                    {active && f.activos.length === 1 && <div className="inv-tablero-reserva" aria-label={`Reserva vinculada a Hab. ${room.habitacion}`}>
                      <strong>Reserva #{f.activos[0].estadia_id}</strong>
                      <span>Ingreso {fechaDia(f.activos[0].llegada)} · salida prevista {fechaDia(f.activos[0].salida_prevista)}</span>
                      {claveHabitacion(f.activos[0].habitacion_reserva) !== claveHabitacion(room.habitacion) && <span>La reserva registra Hab. {f.activos[0].habitacion_reserva || 'sin dato'}; revisá la diferencia con el vínculo físico.</span>}
                      {!datos?.piloto_apagado ? null : <button type="button" className="btn mini claro" disabled={guardando}
                        onClick={() => revisarVinculo(room, f.activos[0])}>Revisar y corregir vínculo</button>}
                    </div>}
                    {occupiedSelected && (
                      <section className="inv-tablero-occupied" aria-label={`Vincular check-in existente a Hab. ${room.habitacion}`}>
                        <h3>Check-in ya realizado</h3>
                        {!mayLink && <p className="ayuda">La configuración general está cerrada. Solo se puede configurar una habitación Por verificar.</p>}
                        {mayLink && <SelectorCheckins clave={clave} room={room} draft={draft}
                          onSelect={(row) => actualizarBorrador(room, { estadiaId: row.estadia_id, checkin: row })}
                          guardando={guardando} />}
                        {mayLink && <label className="campo">
                          <span className="etq">Motivo (para auditoría)</span>
                          <input aria-label={`Motivo para Hab. ${room.habitacion}`} value={draft?.motivo ?? ''}
                            onChange={(e) => actualizarBorrador(room, { motivo: e.target.value })}
                            maxLength={300} autoComplete="off" placeholder="Qué verificaste" disabled={guardando} />
                        </label>}
                      </section>
                    )}
                    {!occupiedSelected && draft && mayEdit && (
                      <div className="inv-tablero-save">
                        {draft.estado === 'lista' && f.estado === 'falta_limpiar' && (
                          <p className="ayuda">Confirmar Libre registra la limpieza de la última salida real, con tu usuario y hora. No cambia la reserva.</p>
                        )}
                        <label className="campo">
                          <span className="etq">Motivo (para auditoría)</span>
                          <input aria-label={`Motivo para Hab. ${room.habitacion}`} value={draft.motivo ?? ''}
                            onChange={(e) => actualizarBorrador(room, { motivo: e.target.value })}
                            maxLength={300} autoComplete="off" placeholder="Qué verificaste" disabled={guardando} />
                        </label>
                      </div>
                    )}
                    {!setupAbierto && draft && mayEdit && <div className="inv-tablero-actions">
                      <button type="button" className="btn" disabled={guardando || !String(draft.motivo ?? '').trim()
                        || String(draft.motivo ?? '').trim().length < 5 || (draft.estado === 'ocupada' && !draft.estadiaId)}
                        onClick={() => guardarUna(room, f)}>{guardando ? 'Guardando…' : `Guardar ${ETIQUETAS[draft.estado]}`}</button>
                      <button type="button" className="btn mini claro" disabled={guardando}
                        onClick={() => setBorradores((old) => { const next = { ...old }; delete next[id]; return next; })}>Cancelar</button>
                    </div>}
                  </li>
                );
              })}
            </ul>
            {setupAbierto && <div className="inv-tablero-finalizar">
              <button type="button" className="btn" disabled={guardando || !validar()} onClick={guardarTodo}>
                {guardando ? 'Guardando…' : 'Guardar estado de habitaciones'}
              </button>
            </div>}
          </>
        )}
      </main>
      {editarFechada?.accion === 'preparar' && <ReservaDeOcupacion clave={clave} contexto={editarFechada}
        onGuardar={prepararReserva} onCerrar={() => setEditarFechada(null)} />}
      {editarFechada && editarFechada.accion !== 'preparar' && <OcupacionFechadaForm key={`${editarFechada.room.id}-${editarFechada.accion}`}
        contexto={{ ...editarFechada, clave }} hoy={fechadas?.hoy} onGuardar={guardarFechada} onCerrar={() => setEditarFechada(null)} />}
      {dialogoAlta && <div className="overlay" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setDialogoAlta(false); }}>
        <section className="modal inv-tablero-alta" role="dialog" aria-modal="true" aria-labelledby="inv-alta-titulo">
          <h2 id="inv-alta-titulo">Agregar habitación</h2>
          <p>Se agrega Por verificar. No se marca como libre ni se activa la disponibilidad.</p>
          <form onSubmit={altaHabitacion}>
            <label className="campo">
              <span className="etq">Número o código de habitación</span>
              <input autoFocus value={numeroNuevo} onChange={(e) => setNumeroNuevo(e.target.value)} maxLength={12}
                required autoComplete="off" aria-label="Número o código de habitación" />
            </label>
            {error && <p className="ed-error" role="alert">{error}</p>}
            <div className="inv-tablero-actions">
              <button type="submit" className="btn" disabled={guardando || !numeroNuevo.trim()}>
                {guardando ? 'Agregando…' : 'Agregar Por verificar'}
              </button>
              <button type="button" className="btn mini claro" disabled={guardando} onClick={() => setDialogoAlta(false)}>Cancelar</button>
            </div>
          </form>
        </section>
      </div>}
    </div>
  );
}

const MOTIVOS_CHECKIN = {
  sin_estadia: 'No tiene reserva vinculada', estadia_no_existe: 'Reserva no encontrada',
  estadia_anulada: 'Reserva anulada', salida_real: 'Salida real registrada',
  sin_checkin_activo: 'Sin check-in activo', checkin_quitado: 'Check-in retirado',
  ya_vinculada: 'Reserva ya vinculada', destino_vinculado_activo: 'Habitación con vínculo activo',
  mantenimiento: 'Mantenimiento pendiente', fechas_no_verificables: 'Fechas no verificables',
  fechas_destino_no_verificables: 'Fechas de destino no verificables',
  conflicto_salida_real: 'Cruce con salida real', conflicto_reserva_destino: 'Cruce con reserva',
  inventario_cerrado: 'Configuración cerrada', destino_estado: 'Estado no disponible'
};
function SelectorCheckins({ clave, room, draft, onSelect, guardando, paraConversion = false }) {
  const [buscar, setBuscar] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const secuencia = useRef(0);
  useEffect(() => {
    let cancelado = false;
    const solicitud = ++secuencia.current;
    setData(null); setError('');
    adminInventarioHistorialBuscar(clave, room.id, buscar, offset)
      .then((r) => { if (!cancelado && solicitud === secuencia.current) { if (r?.ok) setData(r); else setError(textoCodigo(r?.error)); } })
      .catch(() => { if (!cancelado && solicitud === secuencia.current) setError('No se pudo cargar el historial.'); });
    return () => { cancelado = true; };
  }, [clave, room.id, buscar, offset]);
  return <>
    <label className="campo"><span className="etq">Buscar check-in, reserva o habitación</span>
      <input aria-label={`Buscar check-in para Hab. ${room.habitacion}`} value={buscar}
        onChange={(e) => { secuencia.current++; setData(null); setBuscar(e.target.value); setOffset(0); }} /></label>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>Cargando check-ins…</p>}
    {data && <>
      <p>{data.total} check-ins · {data.total ? data.offset + 1 : 0}–{Math.min(data.offset + data.limit, data.total)}</p>
      {data.rows.length === 0 && <p>No hay check-ins con número de habitación para esta búsqueda.</p>}
      <ul>{data.rows.map((row) => <li key={row.checkin_id}>
        <button type="button" className="btn mini claro" disabled={guardando || (paraConversion ? !row.estadia_id || !!row.salio_en || ['checkin_quitado','estadia_anulada'].includes(row.motivo_no_vinculable) : !row.puede_vincular)}
          onClick={() => onSelect(row)}>
          Check-in #{row.checkin_id} · reserva #{row.numero || row.estadia_id || 'sin reserva'} · Hab. {row.habitacion_origen}
        </button>
        {!paraConversion && !row.puede_vincular && <span> · {MOTIVOS_CHECKIN[row.motivo_no_vinculable] || 'Requiere revisión'}</span>}
        {row.salio_en && row.habitacion_operativa !== row.habitacion_origen && <span> · Registro operativo de salida: {row.habitacion_operativa ? `Hab. ${row.habitacion_operativa}` : 'sin dato'}</span>}
      </li>)}</ul>
      <button type="button" disabled={offset === 0} onClick={() => { secuencia.current++; setData(null); setOffset(Math.max(0, offset - 25)); }}>Anterior</button>
      <button type="button" disabled={!data.has_more} onClick={() => { secuencia.current++; setData(null); setOffset(offset + 25); }}>Siguiente</button>
    </>}
    {draft?.checkin && <p>Seleccionado: check-in #{draft.checkin.checkin_id} · reserva #{draft.checkin.numero || draft.checkin.estadia_id} · Hab. {draft.checkin.habitacion_origen}. Se conserva la reserva y sus cobros.</p>}
  </>;
}

const TITULOS_FECHADA = {
  crear: 'Ocupada por fechas (sin check-in)', extender: 'Extender ocupación',
  limpiar: 'Confirmar limpieza', vincular: 'Vincular check-in real',
  corregir: 'Corregir fechas', anular: 'Anular ocupación programada', terminar: 'Confirmar fin de ocupación temporal'
};

function OcupacionFechadaForm({ contexto, hoy, onGuardar, onCerrar }) {
  const { room, accion, ocupacion } = contexto;
  const [desde, setDesde] = useState(ocupacion?.desde ?? hoy ?? '');
  const [hasta, setHasta] = useState(ocupacion?.hasta ?? '');
  const [checkin, setCheckin] = useState('');
  const [motivo, setMotivo] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const guardar = async (event) => {
    event.preventDefault();
    setGuardando(true);
    setError('');
    try { await onGuardar({ desde, hasta, checkin, motivo: motivo.trim() }); }
    catch (e) { setError(e?.message || 'No se pudo guardar.'); }
    finally { setGuardando(false); }
  };
  return <div className="overlay">
    <section className="modal inv-tablero-alta" role="dialog" aria-modal="true" aria-labelledby="inv-fechada-titulo">
      <h2 id="inv-fechada-titulo">{TITULOS_FECHADA[accion]} · Hab. {room.habitacion}</h2>
      <form onSubmit={guardar}>
        {['crear', 'corregir'].includes(accion) && <label className="campo">Desde
          <input type="date" value={desde} min={hoy} required onChange={(e) => setDesde(e.target.value)} />
        </label>}
        {['crear', 'extender', 'corregir'].includes(accion) && <>
          <label className="campo">Hasta (fecha de salida)
            <input type="date" value={hasta} min={desde} required onChange={(e) => setHasta(e.target.value)} />
          </label>
          <p>La habitación pasa a En limpieza a las 10:00 del día de salida (hora argentina).</p>
        </>}
        {accion === 'anular' && <p>Se retira este rango programado de Inventario.</p>}
        {accion === 'terminar' && <p>Confirmá que la habitación se desocupó. Pasará a En limpieza y habrá que confirmar la limpieza por separado.</p>}
        {accion === 'vincular' && <>
          <p>Elegí un check-in ya registrado. Al confirmar, la reserva pasa a respaldar la ocupación de esta habitación.</p>
          <SelectorCheckins clave={contexto.clave} room={room} draft={null} onSelect={(fila) => setCheckin(String(fila.checkin_id))}
            guardando={guardando} paraConversion />
          {checkin && <p>Elegido: check-in #{checkin}</p>}
        </>}
        <label className="campo">Motivo
          <input value={motivo} required minLength={5} maxLength={300} onChange={(e) => setMotivo(e.target.value)} />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="inv-tablero-actions">
          <button type="submit" className="btn" disabled={guardando || (accion === 'vincular' && !checkin)}>Guardar</button>
          <button type="button" className="btn mini claro" disabled={guardando} onClick={onCerrar}>Cancelar</button>
        </div>
      </form>
    </section>
  </div>;
}

function ReservaDeOcupacion({ clave, contexto, onGuardar, onCerrar }) {
  const [catalogos, setCatalogos] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let activo = true;
    Promise.all([adminCatalogos(clave), adminMediosPago(clave)]).then(([catalogo, pago]) => {
      if (!activo) return;
      if (!catalogo?.ok || !pago?.ok) throw new Error('No se pudieron cargar las opciones de la reserva.');
      setCatalogos({ canales: catalogo.canales, categorias: catalogo.categorias, medios: pago.medios });
    }).catch(() => { if (activo) setError('No se pudieron cargar las opciones de la reserva.'); });
    return () => { activo = false; };
  }, [clave]);
  const noches = Math.round((Date.parse(contexto.ocupacion.hasta) - Date.parse(contexto.ocupacion.desde)) / 86400000);
  return <div className="overlay">
    <section className="modal inv-tablero-alta" role="dialog" aria-modal="true" aria-labelledby="inv-reserva-fechada-titulo">
      <h2 id="inv-reserva-fechada-titulo">Cargar reserva · Hab. {contexto.room.habitacion}</h2>
      <p>Usá los datos reales de la reserva y las fechas de esta ocupación. Después seguí el check-in desde Reservas.</p>
      {error && <p role="alert">{error}</p>}
      {!catalogos && !error && <p>Cargando opciones…</p>}
      {catalogos
        ? <ReservaForm {...catalogos} prefill={{ habitacion: contexto.room.habitacion, noches }}
          onGuardar={onGuardar} texto="Cargar reserva" alCancelar={onCerrar} />
        : <button type="button" className="btn mini claro" onClick={onCerrar}>Cerrar</button>}
    </section>
  </div>;
}
