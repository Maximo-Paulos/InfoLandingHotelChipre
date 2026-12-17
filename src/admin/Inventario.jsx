import { useCallback, useEffect, useState } from 'react';
import BarraPersonal from '../BarraPersonal.jsx';
import { adminInventarioHabitacionEstado, adminInventarioHabitacionGuardar, adminInventarioHabitaciones, adminInventarioReconciliar, textoCodigo } from '../checkin/checkinApi.js';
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
const fechaHora = (iso) => iso ? new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires'
}).format(new Date(iso)) : 'Sin confirmar';

export default function Inventario() {
  useNoIndexar('Inventario');
  const sesion = useSesionAdmin();
  if (sesion.fase !== 'ok') return <LoginAdmin sesion={sesion} />;
  return <Pantalla clave={sesion.clave} salir={sesion.salir} />;
}

function Pantalla({ clave, salir }) {
  const [lista, setLista] = useState(null);
  const [habitacion, setHabitacion] = useState('');
  const [estadoNuevo, setEstadoNuevo] = useState('por_verificar');
  const [motivoNuevo, setMotivoNuevo] = useState('');
  const [estados, setEstados] = useState({});
  const [motivos, setMotivos] = useState({});
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [reconciliacion, setReconciliacion] = useState(null);

  const cargar = useCallback(async () => {
    try {
      const r = await adminInventarioHabitaciones(clave);
      if (r.ok) { setLista(r); setError(''); }
      else setError(textoCodigo(r.error));
    } catch { setError('No se pudo conectar. Revisá tu conexión.'); }
  }, [clave]);
  useEffect(() => { cargar(); }, [cargar]);

  const agregar = async (e) => {
    e.preventDefault(); setGuardando(true); setError(''); setAviso('');
    try {
      const r = await adminInventarioHabitacionGuardar(clave, habitacion.trim(), estadoNuevo, motivoNuevo.trim() || null);
      if (!r.ok) { setError(textoCodigo(r.error)); return; }
      setHabitacion(''); setEstadoNuevo('por_verificar'); setMotivoNuevo('');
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

  const motivoEstadoInvalido = (h) => {
    const motivo = (motivos[h.id] ?? '').trim();
    const siguiente = estados[h.id] ?? h.estado;
    return motivo.length > 300 || (siguiente !== h.estado && motivo.length < 5) || (siguiente === h.estado && motivo.length > 0 && motivo.length < 5);
  };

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
          <b>Disponibilidad automática apagada</b>
          <p>Estos datos no habilitan ni bloquean habitaciones en la operación diaria. Primero hay que completar y reconciliar el padrón, las reservas y el período cubierto. Esta pantalla no activa esa función.</p>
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
            <section className="inv-lista" aria-labelledby="inv-reconciliar-titulo">
              <h2 id="inv-reconciliar-titulo">Revisar estados desde reservas y salidas</h2>
              <p className="ayuda">Vista previa del dueño, de solo lectura. Compara los números de habitación y los check-ins, salidas y limpiezas registrados. No guarda estados, no modifica reservas ni prende el piloto.</p>
              <button className="btn claro" type="button" disabled={guardando} onClick={revisar}>{guardando ? 'Revisando…' : 'Generar vista previa'}</button>
              {reconciliacion && <div className="inv-reconciliacion" aria-live="polite">
                <p><b>Vista previa · solo lectura</b> · {reconciliacion.habilitado ? 'El piloto figura activo' : 'El piloto sigue apagado'}</p>
                {reconciliacion.codigos_sin_habitacion?.length > 0 && <p role="alert"><b>Sin habitación del padrón:</b> {reconciliacion.codigos_sin_habitacion.map(x => `${x.tipo} #${x.id} (${x.habitacion_registrada})`).join(', ')}</p>}
                {reconciliacion.reservas_sin_habitacion?.length > 0 && <p role="alert"><b>Reservas anotadas sin habitación del padrón:</b> {reconciliacion.reservas_sin_habitacion.map(x => `#${x.id} (${x.habitacion_registrada})`).join(', ')}</p>}
                <ul>{reconciliacion.habitaciones.map(h => <li key={h.id}><b>Hab. {h.habitacion}</b> · {h.estado_derivado === 'ocupada' ? 'Ocupada: check-in sin salida registrada' : h.estado_derivado === 'conflicto' ? `Conflicto: ${h.estadias_activas} estadías activas` : h.estado_derivado === 'falta_limpiar' ? 'Falta limpieza: salida registrada, sin limpieza verificada' : h.estado_derivado === 'limpia_verificada' ? 'Limpieza verificada' : 'Sin evidencia suficiente; requiere revisión'}{h.estadias?.length > 0 && <small> · {h.estadias.map(e => `estadia #${e.id}: ${e.habitacion_registrada}${e.evidencia_checkin ? ', check-in registrado' : ', sin check-in confirmado'}${e.salio_en ? ', salida registrada' : ''}${e.limpieza_verificada ? ', limpieza confirmada' : ''}`).join('; ')}</small>}</li>)}</ul>
                <p className="ayuda">Una limpieza verificada anterior no confirma que esté limpia después de una salida posterior. Los conflictos y registros sin evidencia deben resolverse manualmente antes de activar.</p>
              </div>}
            </section>
            <form className="inv-form" onSubmit={agregar}>
              <h2>Agregar habitación</h2>
              <p className="ayuda">El número se valida como único. El estado inicial queda en «Por verificar» si no confirmás otro.</p>
              <label className="campo">
                <span className="etq">Número de habitación</span>
                <input value={habitacion} onChange={(e) => setHabitacion(e.target.value)} maxLength={12} autoComplete="off" required placeholder="Ej. 201" />
              </label>
              <label className="campo">
                <span className="etq">Estado observado</span>
                <select value={estadoNuevo} onChange={(e) => setEstadoNuevo(e.target.value)}>
                  {ESTADOS.map(([id, nombre]) => <option key={id} value={id}>{nombre}</option>)}
                </select>
              </label>
              {estadoNuevo !== 'por_verificar' && <label className="campo">
                <span className="etq">Motivo de la confirmación</span>
                <input value={motivoNuevo} onChange={(e) => setMotivoNuevo(e.target.value)} minLength={5} maxLength={300} required placeholder="Ej. Verificado en el cuarto" />
              </label>}
              <button className="btn" type="submit" disabled={guardando}>{guardando ? 'Guardando…' : 'Agregar al padrón'}</button>
            </form>
            <section className="inv-lista" aria-labelledby="inv-lista-titulo">
              <h2 id="inv-lista-titulo">Habitaciones</h2>
              {!lista.habitaciones.length && <p className="ayuda">Todavía no hay habitaciones en el padrón. Agregalas acá; el estado empieza «Por verificar».</p>}
              <ul>
                {lista.habitaciones.map((h) => (
                  <li key={h.id} className="inv-row">
                    <div className="inv-row-titulo"><b>Hab. {h.habitacion}</b><span className={`inv-estado ${h.estado === 'por_verificar' ? 'pendiente' : ''}`}>{etiqueta[h.estado] ?? h.estado}</span></div>
                    <small>{h.estado_por ? `Confirmado por ${h.estado_por} · ${fechaHora(h.estado_desde)}` : 'Sin confirmar'}</small>
                    <label className="campo">
                      <span className="etq">Estado observado</span>
                      <select value={estados[h.id] ?? h.estado} onChange={(e) => setEstados((x) => ({ ...x, [h.id]: e.target.value }))}>
                        {ESTADOS.map(([id, nombre]) => <option key={id} value={id}>{nombre}</option>)}
                      </select>
                    </label>
                    <label className="campo">
                      <span className="etq">Motivo para guardar el estado</span>
                      <input value={motivos[h.id] ?? ''} onChange={(e) => setMotivos((x) => ({ ...x, [h.id]: e.target.value }))} minLength={5} maxLength={300} required placeholder="Ej. Revisión física de hoy" />
                    </label>
                    <button className="btn claro" type="button" disabled={guardando || ((estados[h.id] ?? h.estado) === h.estado && !(motivos[h.id] ?? '').trim()) || motivoEstadoInvalido(h)} onClick={() => cambiar(h)}>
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
