import { useCallback, useEffect, useRef, useState } from 'react';
import BarraPersonal from '../BarraPersonal.jsx';
import { adminInventarioCategoriaGuardar, adminInventarioConfigGuardar, adminInventarioHabitacionEstado, adminInventarioHabitacionGuardar, adminInventarioHabitaciones, adminInventarioOcupadasInicialAplicar, adminInventarioReconciliar, adminInventarioReubicacionResolver, adminInventarioReubicacionesPendientes, adminInventarioVinculacionInicialCerrar, adminInventarioVinculacionesIniciales, adminInventarioVincularEstadiaInicial, textoCodigo } from '../checkin/checkinApi.js';
import { useNoIndexar } from '../personal.js';
import { LoginAdmin, useSesionAdmin } from './sesionAdmin.jsx';

const ESTADOS = [
  ['por_verificar', 'Por verificar'],
  ['lista', 'Lista (confirmada)'],
  ['ocupada', 'Ocupada (confirmada)'],
  ['falta_limpiar', 'Falta limpiar'],
  ['fuera_servicio', 'Fuera de servicio']
];
const etiqueta = Object.fromEntries(ESTADOS);
const ESTADOS_MANUALES = [
  ['por_verificar', 'Por verificar'],
  ['lista', 'Confirmar lista por inspección inicial'],
  ['fuera_servicio', 'Fuera de servicio (bloqueada)']
];
const opcionesEstadoManual = (estado) => {
  const opciones = ESTADOS_MANUALES.map((x) => [...x, false]);
  if (!ESTADOS_MANUALES.some(([id]) => id === estado) && etiqueta[estado]) {
    opciones.unshift([estado, `${etiqueta[estado]} · derivado de registros`, true]);
  }
  return opciones;
};
const fechaHora = (iso) => iso ? new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires'
}).format(new Date(iso)) : 'Sin confirmar';
const fechaDia = (iso) => iso ? new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires'
}).format(new Date(`${String(iso).slice(0, 10)}T12:00:00-03:00`)) : 'sin fecha';

export default function Inventario() {
  useNoIndexar('Inventario');
  const sesion = useSesionAdmin();
  if (sesion.fase !== 'ok') return <LoginAdmin sesion={sesion} />;
  return <Pantalla clave={sesion.clave} salir={sesion.salir} />;
}

function Pantalla({ clave, salir }) {
  const [lista, setLista] = useState(null);
  const [habitacion, setHabitacion] = useState('');
  const [estados, setEstados] = useState({});
  const [motivos, setMotivos] = useState({});
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [reconciliacion, setReconciliacion] = useState(null);
  const [categorias, setCategorias] = useState({});
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [padronConfirmado, setPadronConfirmado] = useState(false);
  const [reservasRevisadas, setReservasRevisadas] = useState(false);
  const [pendientesRevisados, setPendientesRevisados] = useState(false);
  const [motivoOcupadas, setMotivoOcupadas] = useState('');
  const [vinculacionesIniciales, setVinculacionesIniciales] = useState(null);
  const [borradoresVinculacion, setBorradoresVinculacion] = useState({});
  const arrastreVinculacion = useRef(null);
  const [reubicacionesPendientes, setReubicacionesPendientes] = useState(null);
  const [borradoresReubicacion, setBorradoresReubicacion] = useState({});

  const cargar = useCallback(async () => {
    try {
      const r = await adminInventarioHabitaciones(clave);
      if (r.ok) {
        setLista(r); setError('');
        try { setVinculacionesIniciales(await adminInventarioVinculacionesIniciales(clave)); }
        catch { setVinculacionesIniciales({ ok: false }); }
        try { setReubicacionesPendientes(await adminInventarioReubicacionesPendientes(clave)); }
        catch { setReubicacionesPendientes({ ok: false }); }
      }
      else setError(textoCodigo(r.error));
    } catch { setError('No se pudo conectar. Revisá tu conexión.'); }
  }, [clave]);
  useEffect(() => { cargar(); }, [cargar]);

  const agregar = async (e) => {
    e.preventDefault(); setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioHabitacionGuardar(clave, habitacion.trim(), 'por_verificar', null);
      if (!r.ok) { setError(textoCodigo(r.error)); return; }
      setHabitacion('');
      setAviso(`Hab. ${r.habitacion} agregada al padrón como ${etiqueta[r.estado]}.`);
      await cargar();
    } catch { setError('No se pudo conectar. Revisá tu conexión.'); }
    finally { setGuardando(false); }
  };

  const cambiar = async (h) => {
    setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioHabitacionEstado(clave, h.id, estados[h.id] ?? h.estado, (motivos[h.id] ?? '').trim());
      if (!r.ok) { setError(textoCodigo(r.error)); return; }
      setAviso(`Hab. ${h.habitacion}: estado actualizado a ${etiqueta[r.estado]}.`);
      await cargar();
      setMotivos((x) => ({ ...x, [h.id]: '' }));
    } catch { setError('No se pudo conectar. Revisá tu conexión.'); }
    finally { setGuardando(false); }
  };

  const revisar = async () => {
    setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioReconciliar(clave);
      if (!r.ok) { setError(textoCodigo(r.error)); return; }
      setReconciliacion(r);
    } catch { setError('No se pudo revisar la información. Revisá tu conexión.'); }
    finally { setGuardando(false); }
  };

  const cambiarBorradorVinculacion = (id, campo, valor) => setBorradoresVinculacion((prev) => ({
    ...prev,
    [id]: { ...(prev[id] ?? {}), [campo]: valor, solicitud: prev[id]?.solicitud ?? globalThis.crypto?.randomUUID?.() ?? null }
  }));

  const vincularEstadiaInicial = async (c) => {
    const draft = borradoresVinculacion[c.estadia_id] ?? {};
    const destino = String(draft.destino ?? '').trim();
    const motivo = String(draft.motivo ?? '').trim();
    const valido = c.destinos?.some((h) => h.habitacion === destino && ['por_verificar', 'lista'].includes(h.estado));
    if (!valido) { setError('Elegí una habitación física del padrón que no esté ocupada, sucia ni bloqueada.'); return; }
    if (!c.fechas_verificables || c.origen_ambiguo) { setError('No se puede validar este vínculo con seguridad. Revisá los datos de la estadía.'); return; }
    if (motivo.length < 5 || motivo.length > 300) { setError('Contá el motivo del vínculo inicial (5 a 300 caracteres).'); return; }
    if (!draft.solicitud) { setError('Este navegador no pudo preparar una solicitud segura. No se guardó ningún cambio.'); return; }
    if (!window.confirm(`¿Vincular la estadía #${c.estadia_id}, actualmente con Hab. ${c.habitacion_origen}, a Hab. ${destino}? Se conserva la misma estadía y sus check-ins existentes; no se crea una reserva ni un check-in nuevo y no cambian fechas o cobros. El piloto sigue apagado.`)) return;
    setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioVincularEstadiaInicial(clave, draft.solicitud, c.estadia_id, destino, motivo);
      if (!r?.ok) { setError(textoCodigo(r?.error)); return; }
      setAviso(`Estadía #${c.estadia_id} vinculada a Hab. ${r.habitacion}. Se conservaron sus check-ins; el piloto sigue apagado.`);
      setBorradoresVinculacion((prev) => { const next = { ...prev }; delete next[c.estadia_id]; return next; });
      await cargar();
      const preview = await adminInventarioReconciliar(clave);
      if (preview?.ok) setReconciliacion(preview);
    } catch (e) { setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo confirmar el vínculo. Actualizá Inventario antes de volver a intentar.'); }
    finally { setGuardando(false); }
  };

  const cerrarVinculacionInicial = async () => {
    if ((vinculacionesIniciales?.candidatas ?? []).length) {
      setError('Todavía hay check-ins existentes para vincular o revisar. No se cerró la preparación inicial.');
      return;
    }
    if (!window.confirm('¿Cerrar la vinculación inicial de check-ins existentes? Esto solo cierra esta herramienta: el piloto de habitaciones y los avisos siguen apagados, y no se cambian reservas, check-ins, huéspedes ni cobros.')) return;
    setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioVinculacionInicialCerrar(clave);
      if (!r?.ok) {
        setError(r?.error === 'inventario_vinculaciones_pendientes'
          ? `Todavía hay ${r.pendientes} check-in(s) sin coincidencia exacta. No se cerró la preparación inicial.`
          : textoCodigo(r?.error));
        await cargar();
        return;
      }
      setAviso('La vinculación inicial quedó cerrada. El piloto de habitaciones y los avisos siguen apagados.');
      await cargar();
    } catch (e) { setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo cerrar la vinculación inicial. Actualizá Inventario antes de volver a intentar.'); }
    finally { setGuardando(false); }
  };

  const aplicarOcupadasIniciales = async () => {
    const motivo = motivoOcupadas.trim();
    const cantidad = ocupadasParaConfirmar.length;
    if (!cantidad) return;
    if (motivo.length < 5 || motivo.length > 300) {
      setError('Contá el motivo de esta inicialización (5 a 300 caracteres).');
      return;
    }
    if (!window.confirm(`¿Confirmás ${cantidad} habitaciones como ocupadas solo porque tienen un check-in real único y ninguna salida registrada? No se cambian reservas, huéspedes, check-ins, cobros ni la configuración. El piloto sigue apagado.`)) return;
    setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioOcupadasInicialAplicar(clave, motivo);
      if (!r.ok) {
        setError(r.error === 'inventario_activo'
          ? 'El control está activo. Esta preparación solo se permite con el piloto apagado.'
          : textoCodigo(r.error));
        return;
      }
      const palabra = r.aplicadas === 1 ? 'habitación ocupada' : 'habitaciones ocupadas';
      setAviso(`Ocupaciones iniciales aplicadas: ${r.aplicadas} ${palabra}. ${r.omitidas_estado + r.omitidas_revision} candidatas cambiaron o no tenían evidencia única al guardar. El piloto sigue apagado.`);
      setMotivoOcupadas('');
      await cargar();
      const preview = await adminInventarioReconciliar(clave);
      if (preview?.ok) setReconciliacion(preview);
    } catch {
      setError('No se pudo aplicar la conciliación. Revisá el padrón antes de reintentar.');
    } finally { setGuardando(false); }
  };

  const resolverReubicacion = async (p) => {
    const draft = borradoresReubicacion[p.id] ?? {};
    const destino = String(draft.destino ?? '').trim();
    const motivo = String(draft.motivo ?? '').trim();
    if (!destino || !p.destinos?.some((h) => h.habitacion === destino)) { setError('Elegí un destino vigente de la lista.'); return; }
    if (motivo.length < 8 || motivo.length > 300) { setError('Contá el motivo de la reubicación (8 a 300 caracteres).'); return; }
    if (!draft.solicitud) { setError('Este navegador no pudo preparar una solicitud segura. No se guardó ningún cambio.'); return; }
    if (!window.confirm(`¿Reubicar la reserva #${p.reserva_anotada_id} desde Hab. ${p.habitacion_origen} a Hab. ${destino}? Se conservan sus fechas, huéspedes, categoría y cobros; no se inicia el check-in.`)) return;
    setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioReubicacionResolver(clave, draft.solicitud, p.id, destino, motivo);
      if (!r?.ok) { setError(textoCodigo(r?.error)); return; }
      setAviso(`La reserva #${p.reserva_anotada_id} quedó asignada a Hab. ${r.habitacion}. El check-in sigue el flujo normal y requiere una salida y limpieza verificadas cuando correspondan.`);
      setBorradoresReubicacion((prev) => { const next = { ...prev }; delete next[p.id]; return next; });
      await cargar();
    } catch { setError('No se pudo confirmar la reubicación. Actualizá Inventario y revisá el estado antes de volver a intentar.'); }
    finally { setGuardando(false); }
  };

  const cambiarBorradorReubicacion = (id, campo, valor) => setBorradoresReubicacion((prev) => ({
    ...prev,
    [id]: { ...(prev[id] ?? {}), [campo]: valor, solicitud: prev[id]?.solicitud ?? globalThis.crypto?.randomUUID?.() ?? null }
  }));

  const configurar = async (habilitado) => {
    if (habilitado && !window.confirm('¿Confirmás que revisaste el padrón, las reservas asignadas y el período completo? Esto activa las validaciones de habitaciones para recepción y dueño.')) return;
    setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioConfigGuardar(clave, habilitado,
        habilitado ? padronConfirmado : Boolean(lista?.padron_confirmado),
        habilitado ? reservasRevisadas : Boolean(lista?.reservas_revisadas),
        desde || lista?.cobertura_desde || '', hasta || lista?.cobertura_hasta_exclusiva || '',
        habilitado ? pendientesRevisados : false);
      if (!r.ok) { setError(textoCodigo(r.error)); return; }
      setAviso(habilitado ? 'Inventario activado. Los cambios se validan para cada reserva.' : 'Inventario apagado. El padrón y los registros se conservaron.');
      setReconciliacion(null); await cargar();
    } catch (e) { setError(e?.codigo ? textoCodigo(e.codigo) : 'No se pudo cambiar la configuración. Revisá tu conexión.'); }
    finally { setGuardando(false); }
  };

  const guardarCategoria = async (h) => {
    setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioCategoriaGuardar(clave, h.id, categorias[h.id] ?? h.categoria_referencia_id ?? '', 'Etiqueta física descriptiva; no limita reservas');
      if (!r.ok) { setError(textoCodigo(r.error)); return; }
      setAviso(`Categoría de referencia guardada para la habitación ${h.habitacion}. No cambia la categoría vendida ni el precio.`);
      await cargar();
    } catch { setError('No se pudo guardar la categoría. Revisá tu conexión.'); }
    finally { setGuardando(false); }
  };

  const motivoEstadoInvalido = (h) => {
    const motivo = (motivos[h.id] ?? '').trim();
    const siguiente = estados[h.id] ?? h.estado;
    return motivo.length > 300 || (siguiente !== h.estado && motivo.length < 5) || (siguiente === h.estado && motivo.length > 0 && motivo.length < 5);
  };
  const ocupadasParaConfirmar = (reconciliacion?.habitaciones ?? []).filter((x) =>
    x.estado_derivado === 'ocupada'
    && lista?.habitaciones?.some((h) => h.id === x.id && h.estado === 'por_verificar')
  );

  return (
    <div className="page personal">
      <BarraPersonal titulo="Inventario" actual="inventario" salir={salir} />
      <main className="card">
        <header>
          <p className="eyebrow">Solo para el dueño</p>
          <h1>Inventario</h1>
          <p className="lead">Padrón físico preliminar de habitaciones. No cambia Reservas, check-in, Salidas ni Caja.</p>
        </header>
        <div className="inv-aviso" role="note">
          <b>{lista?.habilitado ? 'Control de habitaciones activo' : 'Disponibilidad automática apagada'}</b>
          <p>{lista?.habilitado ? 'Las reservas y extensiones se validan contra las habitaciones, las fechas y los bloqueos. La categoría de referencia física es solo una etiqueta: no cambia la categoría vendida ni el precio.' : 'El padrón no modifica el flujo actual hasta que el dueño active el piloto después de revisar habitaciones, reservas asignadas y cobertura.'}</p>
        </div>
        {error && <p className="ed-error" role="alert">{error}</p>}
        {aviso && <p className="ed-ok" role="status">{aviso}</p>}
        {!lista && !error && <p className="intro" role="status">Cargando padrón…</p>}
        {lista && (
          <>
            <section className="inv-resumen" aria-label="Estado de preparación">
              <b>{lista.habitaciones.length} {lista.habitaciones.length === 1 ? 'habitación cargada' : 'habitaciones cargadas'}</b>
              <span>{lista.habitaciones.filter((h) => h.estado === 'por_verificar').length} por verificar</span>
              <span>{lista.habilitado ? 'Piloto activo' : 'Piloto apagado'}</span>
            </section>
            {!lista.habilitado && !lista.reservas_revisadas && vinculacionesIniciales?.abierto && <section className="inv-lista inv-vinculacion-inicial" aria-labelledby="inv-vinculacion-inicial-titulo">
              <h2 id="inv-vinculacion-inicial-titulo">Vincular check-ins existentes · preparación inicial</h2>
              <p className="ayuda">Solo aparecen estadías activas con check-in registrado cuyo número de habitación no coincide con el padrón. En escritorio podés arrastrar una estadía a una habitación; en cualquier dispositivo podés elegir el destino. Se requiere confirmación y motivo. No se crea otro check-in ni se activa el piloto.</p>
              {!vinculacionesIniciales.candidatas?.length && <>
                <p className="ayuda" role="status">No hay check-ins activos sin coincidencia exacta en el padrón. Podés cerrar esta preparación sin activar el piloto.</p>
                <button type="button" className="btn claro" disabled={guardando} onClick={cerrarVinculacionInicial}>
                  {guardando ? 'Cerrando…' : 'Cerrar vinculación inicial'}
                </button>
              </>}
              {(vinculacionesIniciales.candidatas ?? []).map((c) => {
                const draft = borradoresVinculacion[c.estadia_id] ?? {};
                return <article className="inv-row inv-vinculacion-card" key={c.estadia_id} aria-label={`Estadía ${c.estadia_id} para vinculación inicial`}>
                  <div className="inv-row-titulo"><b>Estadía #{c.estadia_id} · Hab. registrada {c.habitacion_origen}</b><span className="inv-estado pendiente">Check-in existente</span></div>
                  <p>{c.checkins} check-in(s) activo(s) · llegada operativa {fechaDia(c.llegada)} · salida prevista {fechaDia(c.salida_prevista)}{c.llegada_real ? ` · llegada real ${fechaHora(c.llegada_real)}` : ''}</p>
                  <button type="button" className="btn mini claro inv-vinculacion-arrastre" draggable={!!c.fechas_verificables && !guardando}
                    aria-label={`Arrastrar estadía ${c.estadia_id} desde Hab. ${c.habitacion_origen} a una habitación del padrón`}
                    disabled={!c.fechas_verificables || c.origen_ambiguo || guardando}
                    onPointerDown={() => { arrastreVinculacion.current = c.estadia_id; }}
                    onPointerUp={() => { if (Number(arrastreVinculacion.current) === Number(c.estadia_id)) arrastreVinculacion.current = null; }}
                    onPointerCancel={() => { if (Number(arrastreVinculacion.current) === Number(c.estadia_id)) arrastreVinculacion.current = null; }}
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(c.estadia_id)); }}>
                    Arrastrar a una habitación del padrón
                  </button>
                  {!c.fechas_verificables && <p className="ed-error" role="alert">Fechas insuficientes para validar cruces. Requiere revisión; no se puede vincular.</p>}
                  {c.origen_ambiguo && <p className="ed-error" role="alert">Hay más de una estadía activa con esta habitación registrada. Revisá el origen antes de vincular.</p>}
                  <label className="campo"><span className="etq">Habitación física destino (selección táctil)</span><select aria-label={`Destino físico para estadía ${c.estadia_id}`} value={draft.destino ?? ''} onChange={(e) => cambiarBorradorVinculacion(c.estadia_id, 'destino', e.target.value)} disabled={guardando || !c.fechas_verificables || c.origen_ambiguo}>
                    <option value="">Elegí una habitación del padrón</option>
                    {(c.destinos ?? []).map((h) => <option key={h.id} value={h.habitacion}>{h.habitacion} · {h.estado === 'lista' ? 'Lista confirmada' : 'Por verificar · estado no inferido'}</option>)}
                  </select></label>
                  <label className="campo"><span className="etq">Motivo del vínculo</span><textarea aria-label={`Motivo para estadía ${c.estadia_id}`} value={draft.motivo ?? ''} onChange={(e) => cambiarBorradorVinculacion(c.estadia_id, 'motivo', e.target.value)} minLength={5} maxLength={300} /></label>
                  <button type="button" className="btn" disabled={guardando || !c.fechas_verificables || c.origen_ambiguo || !draft.destino || (draft.motivo ?? '').trim().length < 5 || (draft.motivo ?? '').trim().length > 300} onClick={() => vincularEstadiaInicial(c)}>{guardando ? 'Vinculando…' : 'Confirmar vínculo inicial'}</button>
                </article>;
              })}
              {!!vinculacionesIniciales.candidatas?.length && <div className="inv-vincular-grid" role="group" aria-label="Habitaciones físicas para vincular un check-in existente">
                {[...new Map(vinculacionesIniciales.candidatas.flatMap((c) => c.destinos ?? []).map((h) => [h.id, h])).values()].map((h) => <button key={h.id} type="button" className="btn mini claro" aria-label={`Habitación ${h.habitacion}, ${h.estado === 'lista' ? 'lista confirmada' : 'por verificar'}, destino de vinculación inicial`}
                  onPointerUp={() => {
                    const id = Number(arrastreVinculacion.current);
                    arrastreVinculacion.current = null;
                    if (Number.isFinite(id) && vinculacionesIniciales.candidatas.some((x) => Number(x.estadia_id) === id)) cambiarBorradorVinculacion(id, 'destino', h.habitacion);
                  }}
                  onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
                    e.preventDefault();
                    const id = Number(e.dataTransfer.getData('text/plain'));
                    arrastreVinculacion.current = null;
                    if (vinculacionesIniciales.candidatas.some((x) => Number(x.estadia_id) === id)) cambiarBorradorVinculacion(id, 'destino', h.habitacion);
                  }}>
                  Hab. {h.habitacion} · {h.estado === 'lista' ? 'Lista' : 'Por verificar'}
                </button>)}
              </div>}
              {vinculacionesIniciales?.ok === false && <p className="ed-error" role="alert">No se pudo cargar la lista de check-ins para vinculación inicial.</p>}
            </section>}
            {(lista.habilitado || reubicacionesPendientes?.pendientes?.length > 0) && <section className="inv-lista inv-reubicaciones-pendientes" aria-labelledby="inv-reubicaciones-pendientes-titulo">
              <h2 id="inv-reubicaciones-pendientes-titulo">Reservas pendientes de reubicar</h2>
              <p className="ayuda">Una extensión ocupó parte del período originalmente asignado. El check-in de estas reservas está bloqueado hasta que el dueño confirme un destino. No se cambia ninguna fecha, huésped ni cobro.</p>
              {!lista.habilitado && reubicacionesPendientes?.pendientes?.length > 0 && <p className="ed-error" role="alert">El control de habitaciones figura apagado, pero estas tareas se conservan y no se ocultan. No hay destinos verificables mientras está apagado; volvé a habilitar el control para revalidar y resolverlas.</p>}
              {!reubicacionesPendientes && <p className="ayuda" role="status">Cargando pendientes…</p>}
              {reubicacionesPendientes?.ok === false && <p className="ed-error" role="alert">No se pudieron cargar las reubicaciones pendientes. Actualizá Inventario.</p>}
              {reubicacionesPendientes?.ok && !reubicacionesPendientes.pendientes?.length && <p className="ayuda" role="status">No hay reservas pendientes de reubicar.</p>}
              {(reubicacionesPendientes?.pendientes ?? []).map((p) => {
                const draft = borradoresReubicacion[p.id] ?? {};
                return <article className="inv-row inv-reubicacion-card" key={p.id} aria-label={`Reserva ${p.reserva_anotada_id} pendiente de reubicar`}>
                  <div className="inv-row-titulo"><b>Reserva #{p.reserva_anotada_id} · Hab. original {p.habitacion_origen}</b><span className="inv-estado pendiente">Requiere dueño</span></div>
                  <p>Ingreso {fechaDia(p.fecha_ingreso)} · {p.noches} {p.noches === 1 ? 'noche' : 'noches'} · extensión #{p.extension_id}</p>
                  {lista.habilitado && !p.destinos?.length && <p className="ed-error" role="alert">No hay otro destino verificado para todo el período. La reserva sigue pendiente y no se puede hacer el check-in.</p>}
                  <label className="campo"><span className="etq">Nueva habitación para todo el período</span><select aria-label={`Destino para reserva ${p.reserva_anotada_id}`} value={draft.destino ?? ''} onChange={(e) => cambiarBorradorReubicacion(p.id, 'destino', e.target.value)} disabled={!lista.habilitado || guardando || !p.destinos?.length}>
                    <option value="">Elegí una habitación</option>
                    {(p.destinos ?? []).map((h) => <option key={h.habitacion} value={h.habitacion}>{h.habitacion} · {h.estado === 'lista' ? 'Lista' : h.estado === 'falta_limpiar' ? 'Falta limpiar; check-in bloqueado hasta confirmar' : 'Ocupada ahora; disponibilidad validada para las fechas'}</option>)}
                  </select></label>
                  <label className="campo"><span className="etq">Motivo de la reubicación</span><textarea aria-label={`Motivo para reserva ${p.reserva_anotada_id}`} value={draft.motivo ?? ''} onChange={(e) => cambiarBorradorReubicacion(p.id, 'motivo', e.target.value)} minLength={8} maxLength={300} disabled={!lista.habilitado} /></label>
                  <button type="button" className="btn" disabled={!lista.habilitado || guardando || !draft.destino || (draft.motivo ?? '').trim().length < 8 || (draft.motivo ?? '').trim().length > 300} onClick={() => resolverReubicacion(p)}>
                    {guardando ? 'Guardando…' : 'Confirmar nueva habitación'}
                  </button>
                  <p className="ayuda">El servidor vuelve a validar las fechas, cruces y bloqueos al guardar. La habitación sucia o bloqueada no se confirma como disponible para check-in.</p>
                </article>;
              })}
            </section>}
            <section className="inv-lista" aria-labelledby="inv-control-titulo">
              <h2 id="inv-control-titulo">Control de habitaciones</h2>
              {lista.habilitado ? <button className="btn claro" type="button" disabled={guardando} onClick={() => configurar(false)}>Apagar control de habitaciones</button> : <>
                <p className="ayuda">Para activarlo, primero asigná una categoría de referencia si querés (es opcional), confirmá todos los estados y ejecutá la vista previa. Las reservas y el check-in seguirán con el flujo actual mientras permanezca apagado.</p>
                <label className="campo"><span className="etq">Cobertura revisada desde</span><input type="date" value={desde || lista.cobertura_desde || ''} onChange={e=>setDesde(e.target.value)}/></label>
                <label className="campo"><span className="etq">Hasta (exclusivo)</span><input type="date" value={hasta || lista.cobertura_hasta_exclusiva || ''} onChange={e=>setHasta(e.target.value)}/></label>
                <label className="campo"><span><input type="checkbox" checked={padronConfirmado} onChange={e=>setPadronConfirmado(e.target.checked)}/> Revisé el padrón físico completo y los estados.</span></label>
                <label className="campo"><span><input type="checkbox" checked={reservasRevisadas} onChange={e=>setReservasRevisadas(e.target.checked)}/> Revisé las reservas y la cobertura del período.</span></label>
                {lista.habitaciones.some(h => h.estado === 'por_verificar') && <label className="campo"><span><input type="checkbox" checked={pendientesRevisados} onChange={e=>setPendientesRevisados(e.target.checked)}/> Revisé las habitaciones “Por verificar”. Seguirán bloqueadas para asignar y no se podrán entregar hasta confirmar su estado.</span></label>}
                <button className="btn" type="button" disabled={guardando || !padronConfirmado || !reservasRevisadas || (lista.habitaciones.some(h => h.estado === 'por_verificar') && !pendientesRevisados) || !(desde || lista.cobertura_desde) || !(hasta || lista.cobertura_hasta_exclusiva)} onClick={()=>configurar(true)}>{guardando ? 'Guardando…' : 'Activar control de habitaciones'}</button>
              </>}
            </section>
            <section className="inv-lista" aria-labelledby="inv-reconciliar-titulo">
              <h2 id="inv-reconciliar-titulo">Revisar estados desde reservas y salidas</h2>
              <p className="ayuda">Vista previa del dueño, de solo lectura. Compara los números de habitación y los check-ins, salidas y limpiezas registrados. No guarda estados, no modifica reservas ni prende el piloto.</p>
              <button className="btn claro" type="button" disabled={guardando} onClick={revisar}>{guardando ? 'Revisando…' : 'Generar vista previa'}</button>
              {reconciliacion && <div className="inv-reconciliacion" aria-live="polite">
                <p><b>Vista previa · solo lectura</b> · {reconciliacion.habilitado ? 'El piloto figura activo' : 'El piloto sigue apagado'}</p>
                <p className="ayuda">
                  <b>{ocupadasParaConfirmar.length} {ocupadasParaConfirmar.length === 1 ? 'habitación' : 'habitaciones'}</b> Por verificar
                  {ocupadasParaConfirmar.length === 1 ? ' tiene' : ' tienen'} un check-in real único sin salida registrada.
                  {reconciliacion.habitaciones.filter(h => h.estado_derivado === 'conflicto').length} con conflicto y
                  {' '}{reconciliacion.habitaciones.filter(h => h.estado_derivado === 'sin_evidencia').length} sin evidencia suficiente quedan Por verificar.
                  Las demás se confirman individualmente como Lista o Fuera de servicio, con motivo.
                </p>
                {reconciliacion.codigos_sin_habitacion?.length > 0 && <p role="alert"><b>Sin habitación del padrón:</b> {reconciliacion.codigos_sin_habitacion.map(x => `${x.tipo} #${x.id} (${x.habitacion_registrada})`).join(', ')}</p>}
                {reconciliacion.reservas_sin_habitacion?.length > 0 && <p role="alert"><b>Reservas anotadas sin habitación del padrón:</b> {reconciliacion.reservas_sin_habitacion.map(x => `#${x.id} (${x.habitacion_registrada})`).join(', ')}</p>}
                <ul>{reconciliacion.habitaciones.map(h => <li key={h.id}><b>Hab. {h.habitacion}</b> · {h.estado_derivado === 'ocupada' ? 'Ocupada: check-in sin salida registrada' : h.estado_derivado === 'conflicto' ? `Conflicto: ${h.estadias_activas} estadías activas` : h.estado_derivado === 'falta_limpiar' ? 'Falta limpieza: salida registrada, sin limpieza verificada' : h.estado_derivado === 'limpia_verificada' ? 'Limpieza verificada' : 'Sin evidencia suficiente; requiere revisión'}{h.estadias?.length > 0 && <small> · {h.estadias.map(e => `estadia #${e.id}: ${e.habitacion_registrada}${e.evidencia_checkin ? ', check-in registrado' : ', sin check-in confirmado'}${e.salio_en ? ', salida registrada' : ''}${e.limpieza_verificada ? ', limpieza confirmada' : ''}`).join('; ')}</small>}</li>)}</ul>
                {!reconciliacion.habilitado && ocupadasParaConfirmar.length > 0 && <div className="inv-aplicar-ocupadas">
                  <label className="campo">
                    <span className="etq">Motivo para confirmar ocupaciones iniciales</span>
                    <textarea value={motivoOcupadas} onChange={(e) => setMotivoOcupadas(e.target.value)} minLength={5} maxLength={300} required />
                  </label>
                  <button className="btn" type="button" disabled={guardando || motivoOcupadas.trim().length < 5}
                    onClick={aplicarOcupadasIniciales}>
                    {guardando ? 'Aplicando…' : ocupadasParaConfirmar.length === 1 ? 'Confirmar 1 habitación ocupada verificada' : `Confirmar ${ocupadasParaConfirmar.length} habitaciones ocupadas verificadas`}
                  </button>
                  <p className="ayuda">Solo se aplica a habitaciones Por verificar con un único check-in coincidente y sin salida real. Conflictos, extensiones ambiguas y faltas de evidencia no se tocan; el piloto no se activa.</p>
                </div>}
                <p className="ayuda">Una limpieza verificada anterior no confirma que esté limpia después de una salida posterior. Los conflictos y registros sin evidencia deben resolverse manualmente antes de activar.</p>
              </div>}
            </section>
            <form className="inv-form" onSubmit={agregar}>
              <h2>Agregar habitación</h2>
              <p className="ayuda">El alta siempre comienza «Por verificar». La ocupación y la falta de limpieza se derivan de check-in y salida reales; la primera inspección se confirma después, con motivo.</p>
              <label className="campo">
                <span className="etq">Número de habitación</span>
                <input value={habitacion} onChange={(e) => setHabitacion(e.target.value)} maxLength={12} autoComplete="off" required placeholder="Ej. 201" />
              </label>
              <button className="btn" type="submit" disabled={guardando}>{guardando ? 'Guardando…' : 'Agregar al padrón'}</button>
            </form>
            <section className="inv-lista" aria-labelledby="inv-lista-titulo">
              <h2 id="inv-lista-titulo">Habitaciones</h2>
              {!lista.habitaciones.length && <p className="ayuda">Todavía no hay habitaciones en el padrón. Agregalas acá; el estado empieza «Por verificar».</p>}
              <ul>
                {lista.habitaciones.map((h) => (
                  <li key={h.id} className="inv-row">
                    <div className="inv-row-titulo"><b>Hab. {h.habitacion}</b><span className={`inv-estado ${h.estado === 'por_verificar' ? 'pendiente' : ''}`}>{etiqueta[h.estado] ?? h.estado}</span></div>
                    <label className="campo"><span className="etq">Categoría física de referencia (opcional)</span><select value={categorias[h.id] ?? h.categoria_referencia_id ?? ''} onChange={e=>setCategorias(x=>({...x,[h.id]:e.target.value}))}><option value="">Sin categoría</option>{(lista.categorias||[]).map(c=><option value={c.id} key={c.id}>{c.nombre}</option>)}</select></label>
                    <button className="btn mini claro" type="button" disabled={guardando || String(categorias[h.id] ?? h.categoria_referencia_id ?? '')===String(h.categoria_referencia_id ?? '')} onClick={()=>guardarCategoria(h)}>Guardar categoría de referencia</button>
                    <small>{h.estado_por ? `Confirmado por ${h.estado_por} · ${fechaHora(h.estado_desde)}` : 'Sin confirmar'}</small>
                    <label className="campo">
                      <span className="etq">Acción de estado</span>
                      <select value={estados[h.id] ?? h.estado} onChange={(e) => setEstados((x) => ({ ...x, [h.id]: e.target.value }))}>
                        {opcionesEstadoManual(h.estado).map(([id, nombre, disabled]) => <option key={id} value={id} disabled={disabled}>{nombre}</option>)}
                      </select>
                    </label>
                    {['ocupada', 'falta_limpiar'].includes(h.estado) && <p className="ayuda">Este estado se deriva de check-in y salida reales. Para cambiarlo, registrá la salida o la limpieza que corresponda.</p>}
                    <label className="campo">
                      <span className="etq">Motivo para guardar el estado</span>
                      <input value={motivos[h.id] ?? ''} onChange={(e) => setMotivos((x) => ({ ...x, [h.id]: e.target.value }))} minLength={5} maxLength={300} required placeholder="Ej. Inspección física de hoy o bloqueo" />
                    </label>
                    <button className="btn claro" type="button" disabled={guardando || ((estados[h.id] ?? h.estado) === h.estado && !(motivos[h.id] ?? '').trim()) || (['ocupada', 'falta_limpiar'].includes(h.estado) && (estados[h.id] ?? h.estado) === h.estado) || motivoEstadoInvalido(h)} onClick={() => cambiar(h)}>
                      Guardar estado
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            <p className="ayuda">Los estados guardados son preparatorios. Una habitación «Lista» acá no significa que esté disponible para una reserva.</p>
          </>
        )}
      </main>
    </div>
  );
}
