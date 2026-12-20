import { useCallback, useEffect, useMemo, useState } from 'react';
import BarraPersonal from '../BarraPersonal.jsx';
import {
  adminInventarioHabitacionGuardar,
  adminInventarioTableroConfigGuardar,
  adminInventarioTableroDatos,
  adminInventarioTableroEstadoGuardar,
  adminInventarioVincularEstadiaInicial,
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
  const candidatas = datos?.candidatas ?? [];

  const linkDe = useCallback((room) => vinculadas.filter((v) =>
    claveHabitacion(v.habitacion) === claveHabitacion(room.habitacion)), [vinculadas]);
  const candidatasPara = useCallback((room) => {
    const key = claveHabitacion(room.habitacion);
    return candidatas
      .filter((c) => c.fechas_verificables && !c.origen_ambiguo
        && c.destinos?.some((d) => claveHabitacion(d.habitacion) === key
          && ['por_verificar', 'lista', 'ocupada'].includes(d.estado)))
      .sort((a, b) => Number(claveHabitacion(b.habitacion_origen) === key)
        - Number(claveHabitacion(a.habitacion_origen) === key)
        || String(a.llegada ?? '').localeCompare(String(b.llegada ?? ''))
        || Number(a.estadia_id) - Number(b.estadia_id));
  }, [candidatas]);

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
      && (b.estado !== 'ocupada' || (b.estadiaId && b.solicitud)));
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
        const stay = candidatasPara(room).find((c) => String(c.estadia_id) === String(b.estadiaId));
        if (!stay) {
          setError('Ese check-in ya no está disponible. Actualizá y revisá la habitación.');
          await cargar();
          return;
        }
        r = await adminInventarioVincularEstadiaInicial(clave, b.solicitud, stay.estadia_id, room.habitacion, b.motivo.trim());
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
              <button type="button" className="btn mini claro" onClick={cargar} disabled={guardando}>Actualizar</button>
            </div>
            <ul className="inv-tablero-lista" aria-label="Habitaciones en orden numérico">
              {habitaciones.map((room) => {
                const id = String(room.id);
                const f = hechos(room);
                const draft = borradorDe(room);
                const elegido = estadoElegido(room, f);
                const active = f.activos.length > 0;
                const occupiedSelected = elegido === 'ocupada' && !active;
                const choices = candidatasPara(room);
                const stay = choices.find((c) => String(c.estadia_id) === String(draft?.estadiaId));
                const mayLink = setupAbierto || room.estado === 'por_verificar';
                const mayEdit = !f.conflicto && !active;
                const setupDirty = setupAbierto && Boolean(draft);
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
                          <option key={key} value={key} disabled={key === 'ocupada' && (!mayLink || choices.length === 0)}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {f.detalle && <p className="inv-tablero-detail">{f.detalle}</p>}
                    {f.conflicto && <p className="ed-error inv-tablero-inline-error" role="alert">No se puede cambiar el estado hasta revisar el vínculo existente.</p>}
                    {active && f.activos.length === 1 && <div className="inv-tablero-reserva" aria-label={`Reserva vinculada a Hab. ${room.habitacion}`}>
                      <strong>Reserva #{f.activos[0].estadia_id}</strong>
                      <span>Ingreso {fechaDia(f.activos[0].llegada)} · salida prevista {fechaDia(f.activos[0].salida_prevista)}</span>
                    </div>}
                    {occupiedSelected && (
                      <section className="inv-tablero-occupied" aria-label={`Vincular check-in existente a Hab. ${room.habitacion}`}>
                        <h3>Check-in ya realizado</h3>
                        {!mayLink && <p className="ayuda">La configuración general está cerrada. Solo se puede configurar una habitación Por verificar.</p>}
                        {mayLink && !choices.length && <p className="ayuda">No hay un check-in único y elegible para esta habitación. Elegí otro estado o revisá primero el registro existente.</p>}
                        {mayLink && choices.length > 0 && <>
                          <label className="campo">
                            <span className="etq">Check-in existente</span>
                            <select aria-label={`Check-in existente para Hab. ${room.habitacion}`} value={draft?.estadiaId ?? ''}
                              onChange={(e) => actualizarBorrador(room, { estadiaId: e.target.value })} disabled={guardando}>
                              <option value="">Elegí una reserva con check-in y sin salida</option>
                              {choices.map((c) => <option key={c.estadia_id} value={c.estadia_id}>
                                Hab. de origen {c.habitacion_origen} · reserva #{c.estadia_id} · {fechaDia(c.llegada)} → {fechaDia(c.salida_prevista)}
                              </option>)}
                            </select>
                          </label>
                          {stay && <div className="inv-tablero-confirm">
                            <b>Se vincula esta misma reserva</b>
                            <p>Hab. de origen {stay.habitacion_origen} → Hab. {room.habitacion} · reserva #{stay.estadia_id}</p>
                            <p>Ingreso {fechaDia(stay.llegada)} · salida prevista {fechaDia(stay.salida_prevista)} (incluye extensiones).</p>
                            <p>No se crea otro check-in ni se cambian fechas o cobros.</p>
                          </div>}
                          <label className="campo">
                            <span className="etq">Motivo (para auditoría)</span>
                            <input aria-label={`Motivo para Hab. ${room.habitacion}`} value={draft?.motivo ?? ''}
                              onChange={(e) => actualizarBorrador(room, { motivo: e.target.value })}
                              maxLength={300} autoComplete="off" placeholder="Qué verificaste" disabled={guardando} />
                          </label>
                        </>}
                      </section>
                    )}
                    {!occupiedSelected && draft && !active && !f.conflicto && (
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
                    {!setupAbierto && draft && <div className="inv-tablero-actions">
                      <button type="button" className="btn" disabled={guardando || !String(draft.motivo ?? '').trim()
                        || String(draft.motivo ?? '').trim().length < 5 || (draft.estado === 'ocupada' && !draft.estadiaId)}
                        onClick={() => guardarUna(room, f)}>{guardando ? 'Guardando…' : `Guardar ${ETIQUETAS[draft.estado]}`}</button>
                      <button type="button" className="btn mini claro" disabled={guardando}
                        onClick={() => setBorradores((old) => { const next = { ...old }; delete next[id]; return next; })}>Cancelar</button>
                    </div>}
                    {setupAbierto && setupDirty && !occupiedSelected && draft.estado === 'ocupada' && mayLink && !choices.length
                      && <p className="ayuda">No se guardará Ocupada sin elegir un check-in elegible.</p>}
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
