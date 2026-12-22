import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from '../data/api.js';

import BarraPersonal from '../BarraPersonal.jsx';
import {

  adminInventarioHabitacionGuardar,

  adminInventarioTableroConfigGuardar,
  adminInventarioTableroDatos,
  adminInventarioTableroEstadoGuardar,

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
    const actualizar = () => cargarFechadas().catch(() => setError('No se pudieron actualizar los períodos. Tocá Actualizar.'));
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
      p_checkin_id: accion === 'vincular' ? datosFechada.checkin : null, p_motivo: datosFechada.motivo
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
    const activos = links.filter((v) => !v.salio_en && (v.calendario || Number(v.checkins) > 0));
    const linkSinCheckin = links.some((v) => !v.salio_en && !v.calendario && Number(v.checkins) === 0);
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
        detalle: ''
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
    if (estado === 'ocupada') {
      setEditarFechada({ room, accion: 'crear' });
      return;
    }
    const id = String(room.id);
    setError('');
    setMensaje('');
    setBorradores((old) => ({
      ...old,
      [id]: {
        estado,

        motivo: '',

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
    return items.every((b) => ['lista', 'falta_limpiar', 'fuera_servicio'].includes(b.estado)
      && String(b.motivo ?? '').trim().length >= 5 && String(b.motivo ?? '').trim().length <= 300);
  };

  const guardarTodo = async () => {
    if (!setupAbierto) return;
    if (!validar()) {
      setError('Completá el motivo de cada cambio.');
      return;
    }
    const cambios = Object.entries(borradores).map(([id, b]) => ({
      habitacion_id: Number(id), estado: b.estado,

      motivo: String(b.motivo).trim(), actualizado: b.actualizado
    }));
    setGuardando(true);
    setError('');
    setMensaje('');
    try {
      const r = await adminInventarioTableroConfigGuardar(clave, cambios);
      if (!r?.ok) {
        await cargar();
        setError(textoCodigo(r?.error) || 'No se guardó la configuración. Revisá los cambios.');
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

  const guardarUna = async (room, limpio = false) => {
    const b = limpio ? { estado: 'lista', motivo: 'Ya limpié la habitación' } : borradorDe(room);
    if (!b || (!limpio && !validar())) {
      setError('Completá el motivo.');
      return;
    }
    setGuardando(true);
    setError('');
    setMensaje('');
    try {
      const r = await adminInventarioTableroEstadoGuardar(clave, room.id, b.estado, b.motivo.trim());
      if (!r?.ok) {
        setError(textoCodigo(r?.error) || 'No se guardó el estado. Actualizá y revisá la habitación.');
        
        await cargar();
        return;
      }
      setBorradores((old) => { const next = { ...old }; delete next[String(room.id)]; return next; });
      await cargar();
      setMensaje(r.limpieza_registrada
        ? `Hab. ${room.habitacion}: limpieza confirmada para la salida real registrada.`

          : `Hab. ${room.habitacion}: estado guardado como ${ETIQUETAS[b.estado]}.`);
    } catch (e) {
      setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo guardar. Actualizá para comprobar el estado antes de volver a intentar.');
      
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

                const mayEdit = !f.conflicto && !active && !vigente;
                const puedeFechar = !!fechadas && mayEdit && !draft && !['fuera_servicio', 'falta_limpiar'].includes(f.estado);
                return (
                  <li className="inv-tablero-room" key={room.id} aria-label={`Habitación ${room.habitacion}`}>
                    <div className="inv-tablero-room-head">
                      <h2>Hab. {room.habitacion}{room.categoria_referencia && <small> · {room.categoria_referencia}</small>}</h2>
                      <select
                        aria-label={`Estado Hab. ${room.habitacion}`}
                        value={elegido}
                        disabled={guardando || !mayEdit}
                        onChange={(e) => cambiarEstado(room, e.target.value, f)}
                      >
                        <option value="" disabled>{room.estado === 'por_verificar' ? 'Por verificar' : 'Elegí un estado'}</option>
                        {OPCIONES.map(([key, label]) => (
                          <option key={key} value={key} disabled={key === 'ocupada' && !puedeFechar}>
                            {key === 'ocupada' && mayEdit ? 'Ocupada por fechas' : label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {mayEdit && !draft && f.estado === 'falta_limpiar' && <button type="button" className="btn mini" disabled={guardando}
                      onClick={() => guardarUna(room, true)}>Ya limpié la habitación</button>}
                    {puedeFechar && <button type="button" className="btn mini claro"
                      disabled={guardando || !!draft} onClick={() => setEditarFechada({ room, accion: 'crear' })}>Ocupada por fechas (sin check-in)</button>}
                    {periodos.map((o) => <div className="inv-tablero-reserva" key={o.id}>
                      <strong>{o.estado === 'programada' ? 'Ocupación programada' : ETIQUETAS[o.estado]} · sin check-in</strong>
                      <span>{fechaDia(o.desde)} a {fechaDia(o.hasta)} · salida prevista a las 10:00</span>
                      {o.terminada_en && <span>Fin de la ocupación temporal confirmado {fechaHora(o.terminada_en)}</span>}
                      {o.estado === 'ocupada' && o.reserva_preparada_abierta && <span>Revisá la reserva desde Reservas. Si ya hicieron check-in, vinculalo primero y usá Salidas para registrar la salida real.</span>}
                      {o.reserva_preparada_id && <span>Reserva #{o.reserva_preparada_id} cargada</span>}
                      <div className="inv-tablero-actions">

                        {o.estado === 'ocupada' && o.reserva_preparada_abierta && o.checkin_preparado && <button type="button" className="btn mini claro"
                          onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'vincular' })}>Vincular check-in de esta reserva</button>}
                        {o.estado === 'falta_limpiar' && !o.reserva_preparada_abierta && <button type="button" className="btn mini"
                          onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'limpiar' })}>Ya limpié la habitación</button>}
                        {o.estado === 'falta_limpiar' && o.reserva_preparada_abierta && <span>Revisá la reserva abierta en Salidas antes de limpiar.</span>}
                        {!o.terminada_en && <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'extender' })}>Extender fecha</button>}
                        {o.estado === 'programada' && !o.reserva_preparada_id && <>
                          <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'corregir' })}>Corregir fechas</button>
                          <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'anular' })}>Anular ocupación programada</button>
                        </>}
                        {o.estado === 'ocupada' && !o.reserva_preparada_abierta &&
                          <button type="button" className="btn mini claro" onClick={() => setEditarFechada({ room, ocupacion: o, accion: 'terminar' })}>Confirmar fin de ocupación temporal</button>}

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
                      <strong>Reserva #{f.activos[0].numero ?? f.activos[0].estadia_id}</strong>
                      <span>Ingreso {fechaDia(f.activos[0].llegada)} · salida prevista {fechaDia(f.activos[0].salida_prevista)}</span>
                      {claveHabitacion(f.activos[0].habitacion_reserva) !== claveHabitacion(room.habitacion) && <span>La reserva registra Hab. {f.activos[0].habitacion_reserva || 'sin dato'}; revisá la diferencia con el vínculo físico.</span>}
                      {!datos?.piloto_apagado || f.activos[0].calendario ? null : <button type="button" className="btn mini claro" disabled={guardando}
                        onClick={() => revisarVinculo(room, f.activos[0])}>Revisar y corregir vínculo</button>}
                    </div>}

                    {draft && mayEdit && (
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
                        || String(draft.motivo ?? '').trim().length < 5}
                        onClick={() => guardarUna(room)}>{guardando ? 'Guardando…' : `Guardar ${ETIQUETAS[draft.estado]}`}</button>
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

      {editarFechada && <OcupacionFechadaForm key={`${editarFechada.room.id}-${editarFechada.accion}`}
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

const TITULOS_FECHADA = {
  crear: 'Ocupada por fechas (sin check-in)', extender: 'Extender ocupación',
  limpiar: 'Confirmar limpieza', vincular: 'Vincular check-in real',
  corregir: 'Corregir fechas', anular: 'Anular ocupación programada', terminar: 'Confirmar fin de ocupación temporal'
};

function OcupacionFechadaForm({ contexto, hoy, onGuardar, onCerrar }) {
  const { room, accion, ocupacion } = contexto;
  const [desde, setDesde] = useState(ocupacion?.desde ?? hoy ?? '');
  const [hasta, setHasta] = useState(ocupacion?.hasta ?? '');

  const checkin = ocupacion?.checkin_preparado;
  const [motivo, setMotivo] = useState(accion === 'limpiar' ? 'Ya limpié la habitación' : '');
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
          <p>Confirmá el check-in #{checkin} de la reserva #{ocupacion.reserva_preparada_id} para esta habitación.</p>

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
