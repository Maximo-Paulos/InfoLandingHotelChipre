import { useCallback, useEffect, useMemo, useState } from 'react';
import BarraPersonal from '../BarraPersonal.jsx';
import {
  adminInventarioHabitaciones,
  adminInventarioReconciliar,
  adminInventarioTableroEstadoGuardar,
  adminInventarioVinculacionesIniciales,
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
  const [lista, setLista] = useState(null);
  const [vinculos, setVinculos] = useState(null);
  const [evidencia, setEvidencia] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [mensaje, setMensaje] = useState('');
  const [estadosElegidos, setEstadosElegidos] = useState({});
  const [motivosEstado, setMotivosEstado] = useState({});
  const [estadiasElegidas, setEstadiasElegidas] = useState({});
  const [motivosVinculo, setMotivosVinculo] = useState({});

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    try {
      const [rooms, links, preview] = await Promise.all([
        adminInventarioHabitaciones(clave),
        adminInventarioVinculacionesIniciales(clave),
        adminInventarioReconciliar(clave)
      ]);
      if (!rooms?.ok) throw new Error(textoCodigo(rooms?.error));
      setLista(rooms);
      setVinculos(links?.ok ? links : { ok: false, candidatas: [], vinculadas: [] });
      setEvidencia(preview?.ok && preview.solo_lectura ? preview : null);
      if (!preview?.ok || preview?.solo_lectura !== true) {
        setError('No se pudo verificar el estado actual de check-ins y salidas. Actualizá la pantalla antes de guardar.');
      }
    } catch (e) {
      setError(e?.message || 'No se pudo cargar el estado de habitaciones.');
    } finally {
      setCargando(false);
    }
  }, [clave]);
  useEffect(() => { cargar(); }, [cargar]);

  const reconciliadas = useMemo(() => new Map(
    (evidencia?.habitaciones ?? []).map((h) => [String(h.id), h])
  ), [evidencia]);
  const habitaciones = useMemo(() => [...(lista?.habitaciones ?? [])]
    .sort((a, b) => compararHabitaciones(a.habitacion, b.habitacion)), [lista]);

  const candidatesFor = useCallback((room) => {
    const roomKey = claveHabitacion(room.habitacion);
    return (vinculos?.candidatas ?? [])
      .filter((c) => c.fechas_verificables && !c.origen_ambiguo
        && c.destinos?.some((d) => claveHabitacion(d.habitacion) === roomKey
          && ['por_verificar', 'lista', 'ocupada'].includes(d.estado)))
      .sort((a, b) => Number(claveHabitacion(b.habitacion_origen) === roomKey)
        - Number(claveHabitacion(a.habitacion_origen) === roomKey)
        || String(a.llegada ?? '').localeCompare(String(b.llegada ?? ''))
        || Number(a.estadia_id) - Number(b.estadia_id));
  }, [vinculos]);

  const linkedFor = useCallback((room) => (vinculos?.vinculadas ?? []).filter((v) =>
    claveHabitacion(v.habitacion) === claveHabitacion(room.habitacion)), [vinculos]);

  const factsFor = useCallback((room) => {
    const rec = reconciliadas.get(String(room.id));
    const linked = linkedFor(room);
    const activeLinked = linked.filter((v) => !v.salio_en && Number(v.checkins) > 0);
    const candidates = candidatesFor(room);
    const activeEvidence = (rec?.estadias ?? []).filter((s) => s.evidencia_checkin && !s.salio_en);
    const ultimaSalidaReal = (rec?.estadias ?? [])
      .filter((s) => s.evidencia_checkin && s.salio_en)
      .sort((a, b) => String(b.salio_en).localeCompare(String(a.salio_en)) || Number(b.id) - Number(a.id))[0];
    const conflict = rec?.estado_derivado === 'conflicto' || activeLinked.length > 1 || activeEvidence.length > 1;
    let state = '';
    let source = '';
    if (conflict) {
      source = 'Hay más de un check-in activo o una discrepancia. Requiere revisión.';
    } else if (activeLinked.length === 1) {
      state = 'ocupada';
      source = `Check-in existente vinculado · ingreso ${fechaDia(activeLinked[0].llegada)} · salida prevista ${fechaDia(activeLinked[0].salida_prevista)} (incluye extensiones).`;
    } else if (activeEvidence.length === 1) {
      source = candidates.length
        ? `Ocupada · check-in existente sin vincular · Hab. anterior ${candidates[0].habitacion_origen} · ingreso ${fechaDia(candidates[0].llegada)} · salida prevista ${fechaDia(candidates[0].salida_prevista)}.`
        : 'Ocupada · hay evidencia de check-in activo, pero no un vínculo elegible. Requiere revisión.';
    } else if (room.estado === 'fuera_servicio') {
      state = 'fuera_servicio';
      source = '';
    } else if (room.estado === 'falta_limpiar') {
      state = 'falta_limpiar';
      source = ultimaSalidaReal
        ? `Salida real registrada ${fechaHora(ultimaSalidaReal.salio_en)} · falta confirmar limpieza.`
        : 'Estado En limpieza confirmado por el dueño.';
    } else if (ultimaSalidaReal && !ultimaSalidaReal.limpieza_verificada) {
      // The reconciliation cutoff protects activation of the inventory pilot. This
      // board still reflects an observed checkout immediately, without claiming a
      // cleaning has occurred or changing the stored room state.
      state = 'falta_limpiar';
      source = `Salida real registrada ${fechaHora(ultimaSalidaReal.salio_en)} · falta confirmar limpieza.`;
    } else if (ultimaSalidaReal?.limpieza_verificada || rec?.estado_derivado === 'limpia_verificada') {
      state = 'lista';
      source = '';
    } else if (room.estado === 'lista' || room.estado === 'falta_limpiar' || room.estado === 'fuera_servicio') {
      state = room.estado;
    } else if (room.estado === 'ocupada') {
      source = 'Figura Ocupada pero no hay un check-in activo único que pueda vincularse.';
    }
    return { rec, linked, activeLinked, activeEvidence, ultimaSalidaReal, candidates, conflict, state, source };
  }, [candidatesFor, linkedFor, reconciliadas]);

  const cambiarEstadoElegido = (room, value) => {
    const id = String(room.id);
    setMensaje('');
    setError('');
    setMotivosEstado((old) => ({ ...old, [id]: '' }));
    setEstadiasElegidas((old) => ({ ...old, [id]: '' }));
    setMotivosVinculo((old) => ({ ...old, [id]: '' }));
    setEstadosElegidos((old) => ({ ...old, [id]: value }));
  };

  const guardarEstado = async (room) => {
    const id = String(room.id);
    const estado = estadosElegidos[id];
    const motivo = String(motivosEstado[id] ?? '').trim();
    if (!['lista', 'falta_limpiar', 'fuera_servicio'].includes(estado)) return;
    if (motivo.length < 5 || motivo.length > 300) {
      setError('Contá brevemente qué verificaste (5 a 300 caracteres).');
      return;
    }
    setGuardando(true);
    setError('');
    setMensaje('');
    try {
      const r = await adminInventarioTableroEstadoGuardar(clave, room.id, estado, motivo);
      if (!r?.ok) {
        setError(textoCodigo(r?.error) || 'No se guardó el estado. Actualizá e intentá de nuevo.');
        return;
      }
      setMensaje(r.limpieza_registrada
        ? `Hab. ${room.habitacion}: limpieza confirmada para la salida real registrada. No cambió el check-in ni sus datos.`
        : `Hab. ${room.habitacion}: estado guardado como ${OPCIONES.find(([key]) => key === r.estado)?.[1] ?? r.estado}.`);
      setEstadosElegidos((old) => { const next = { ...old }; delete next[id]; return next; });
      setMotivosEstado((old) => ({ ...old, [id]: '' }));
      await cargar();
    } catch (e) {
      setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo guardar. Actualizá la pantalla antes de volver a intentar.');
    } finally {
      setGuardando(false);
    }
  };

  const guardarVinculo = async (room) => {
    const id = String(room.id);
    const stayId = estadiasElegidas[id];
    const stay = candidatesFor(room).find((c) => String(c.estadia_id) === String(stayId));
    const motivo = String(motivosVinculo[id] ?? '').trim();
    if (!stay) {
      setError('Elegí un check-in existente de la lista.');
      return;
    }
    if (motivo.length < 5 || motivo.length > 300) {
      setError('Contá brevemente el motivo del vínculo (5 a 300 caracteres).');
      return;
    }
    setGuardando(true);
    setError('');
    setMensaje('');
    try {
      const solicitud = globalThis.crypto?.randomUUID?.();
      if (!solicitud) {
        setError('Este navegador no pudo preparar una solicitud segura. No se guardó ningún cambio.');
        return;
      }
      const r = await adminInventarioVincularEstadiaInicial(clave, solicitud, stay.estadia_id, room.habitacion, motivo);
      if (!r?.ok) {
        setError(textoCodigo(r?.error) || 'No se confirmó el vínculo. Actualizá la pantalla y revisá de nuevo.');
        return;
      }
      setMensaje(`Hab. ${room.habitacion}: se vinculó el check-in existente #${stay.estadia_id}. Se conservaron la estadía y sus datos.`);
      setEstadosElegidos((old) => { const next = { ...old }; delete next[id]; return next; });
      setEstadiasElegidas((old) => ({ ...old, [id]: '' }));
      setMotivosVinculo((old) => ({ ...old, [id]: '' }));
      await cargar();
    } catch (e) {
      setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo confirmar el vínculo. Actualizá antes de volver a intentar.');
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="page personal inv-tablero-page">
      <BarraPersonal titulo="Estado de habitaciones" actual="inventario" salir={salir} />
      <main className="card inv-tablero-card">
        <header>
          <h1>Habitaciones</h1>
        </header>
        {error && <p className="ed-error" role="alert">{error}</p>}
        {mensaje && <p className="ed-ok" role="status">{mensaje}</p>}
        {!evidencia && !cargando && <p className="ed-error" role="alert">Sin verificación actual de check-ins y salidas: no guardes estados hasta actualizar.</p>}
        {cargando && <p className="intro" role="status">Actualizando habitaciones…</p>}
        {lista && evidencia && (
          <>
            <div className="inv-tablero-tools">
              <span>{habitaciones.length === 1 ? '1 habitación' : `${habitaciones.length} habitaciones`}</span>
              <button type="button" className="btn mini claro" onClick={cargar} disabled={cargando || guardando}>Actualizar</button>
            </div>
            <ul className="inv-tablero-lista" aria-label="Habitaciones en orden numérico">
              {habitaciones.map((room) => {
                const id = String(room.id);
                const facts = factsFor(room);
                const elegido = estadosElegidos[id] ?? facts.state;
                const occupiedSelected = elegido === 'ocupada' && !facts.activeLinked.length;
                const stayId = estadiasElegidas[id] ?? '';
                const stay = facts.candidates.find((c) => String(c.estadia_id) === String(stayId));
                const blockedByActiveCheckin = facts.activeLinked.length > 0 || (facts.activeEvidence.length > 0 && !facts.candidates.length);
                const activeNeedsLink = facts.activeEvidence.length > 0 && facts.activeLinked.length === 0;
                const blockedByConflict = facts.conflict;
                return (
                  <li className="inv-tablero-room" key={room.id} aria-label={`Habitación ${room.habitacion}`}>
                    <div className="inv-tablero-room-head">
                      <h2>Hab. {room.habitacion}</h2>
                      <select
                        aria-label={`Estado Hab. ${room.habitacion}`}
                        value={elegido}
                        disabled={guardando || !evidencia || blockedByActiveCheckin || blockedByConflict}
                        onChange={(e) => cambiarEstadoElegido(room, e.target.value)}
                      >
                        <option value="">Elegí un estado</option>
                        {OPCIONES.map(([key, label]) => (
                          <option key={key} value={key} disabled={(key === 'ocupada' && (!vinculos?.abierto || !facts.candidates.length))
                            || (activeNeedsLink && key !== 'ocupada')}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {facts.source && <p className="inv-tablero-detail">{facts.source}</p>}
                    {blockedByConflict && <p className="ed-error inv-tablero-inline-error" role="alert">No se puede confirmar un estado con evidencia en conflicto.</p>}
                    {occupiedSelected && (
                      <section className="inv-tablero-occupied" aria-label={`Vincular check-in existente a Hab. ${room.habitacion}`}>
                        <h3>Vincular check-in existente</h3>
                        {!vinculos?.abierto && <p className="ayuda" role="status">La vinculación inicial está cerrada. No se puede crear un vínculo nuevo desde acá.</p>}
                        {vinculos?.abierto && !facts.candidates.length && <p className="ayuda" role="status">No hay un check-in activo, único y elegible para esta habitación. No se guardó nada.</p>}
                        {vinculos?.abierto && facts.candidates.length > 0 && <>
                          <label className="campo">
                            <span className="etq">Check-in realizado</span>
                            <select aria-label={`Check-in existente para Hab. ${room.habitacion}`} value={stayId}
                              onChange={(e) => {
                                setEstadiasElegidas((old) => ({ ...old, [id]: e.target.value }));
                                setMotivosVinculo((old) => ({ ...old, [id]: '' }));
                              }} disabled={guardando}>
                              <option value="">Elegí un check-in sin salida</option>
                              {facts.candidates.map((c) => <option key={c.estadia_id} value={c.estadia_id}>
                                #{c.estadia_id} · Hab. anterior {c.habitacion_origen} · {fechaDia(c.llegada)} → {fechaDia(c.salida_prevista)}
                              </option>)}
                            </select>
                          </label>
                          {stay && <>
                            <div className="inv-tablero-confirm">
                              <b>Confirmación</b>
                              <p>Estadía #{stay.estadia_id} · Hab. anterior {stay.habitacion_origen} → Hab. {room.habitacion}</p>
                              <p>Ingreso {fechaDia(stay.llegada)} · salida prevista {fechaDia(stay.salida_prevista)} (incluye extensiones).</p>
                              <p>Se conserva la misma estadía y check-in. No cambian huéspedes, fechas ni cobros.</p>
                            </div>
                            <label className="campo">
                              <span className="etq">Motivo del vínculo</span>
                              <input aria-label={`Motivo para vincular Hab. ${room.habitacion}`} value={motivosVinculo[id] ?? ''}
                                onChange={(e) => setMotivosVinculo((old) => ({ ...old, [id]: e.target.value }))}
                                maxLength={300} autoComplete="off" placeholder="Ej. Corrección de habitación" disabled={guardando} />
                            </label>
                            <div className="inv-tablero-actions">
                              <button type="button" className="btn" disabled={guardando || (motivosVinculo[id] ?? '').trim().length < 5}
                                onClick={() => guardarVinculo(room)}>{guardando ? 'Vinculando…' : 'Confirmar vínculo'}</button>
                              <button type="button" className="btn mini claro" disabled={guardando}
                                onClick={() => cambiarEstadoElegido(room, facts.state)}>Cancelar</button>
                            </div>
                          </>}
                        </>}
                      </section>
                    )}
                    {!occupiedSelected && !facts.activeLinked.length && !blockedByActiveCheckin && !blockedByConflict
                      && elegido && ['lista', 'falta_limpiar', 'fuera_servicio'].includes(elegido)
                      && elegido !== facts.state && (
                      <div className="inv-tablero-save">
                        {elegido === 'lista' && facts.rec?.estado_derivado === 'falta_limpiar' && (
                          <p className="ayuda">Al guardar Libre se registra ahora la limpieza de la última salida real, con tu usuario y hora. No cambia la estadía.</p>
                        )}
                        <label className="campo">
                          <span className="etq">Motivo (para auditoría)</span>
                          <input aria-label={`Motivo para Hab. ${room.habitacion}`} value={motivosEstado[id] ?? ''}
                            onChange={(e) => setMotivosEstado((old) => ({ ...old, [id]: e.target.value }))}
                            maxLength={300} autoComplete="off" placeholder="Qué verificaste" disabled={guardando} />
                        </label>
                        <button type="button" className="btn" disabled={guardando || (motivosEstado[id] ?? '').trim().length < 5}
                          onClick={() => guardarEstado(room)}>{guardando ? 'Guardando…' : `Guardar ${OPCIONES.find(([key]) => key === elegido)?.[1]}`}</button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </main>
    </div>
  );
}
