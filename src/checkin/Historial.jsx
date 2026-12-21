import { useCallback, useEffect, useRef, useState } from 'react';
import { adminCheckinsHistoricosBuscar, adminCheckinHabitacionHistoricaCorregir, adminReservasHistorial, textoCodigo } from './checkinApi.js';
import { ESTADOS, REGISTROS, diaTexto, momentoAR } from './cronologia.js';
import { numeroTexto } from './proximas.js';
import { nochesTexto } from './ReservaForm.jsx';

// El HISTORIAL ÚNICO del dueño: todas las reservas en una sola lista (la anotada y la estadía que sale de ella son la misma fila), con filtros de ESTADO y de FECHA.
// Antes había un historial por día de llegada que se superponía con «Cerradas»; ahora cada reserva figura una vez, con cada fecha por separado (llegada prevista, alta, ingreso real, salida).
//   La fecha del filtro se elige: Alta (cuando se abrió en la app) · Llegada prevista (la que se anotó) · Ingreso real (check-in del propio huésped) · Salida (efectiva o prevista).
//   clave · version (sube cuando algo cambió: se vuelve a pedir) · salir() · onCronologia({ tipo, id }) · onRepetir(fila) · onEliminar(fila) · trabajando
const POR_VEZ = 40;
const ESTADOS_FILTRO = [
  ['pendiente', 'Pendientes de llegar'], ['sin_ingresos', 'Sin nadie adentro'], ['en_estadia', 'En estadía'], ['salio', 'Salieron'], ['cancelada', 'Canceladas'], ['eliminada', 'Eliminadas']
];
const FECHAS = [['alta', 'Alta en la app'], ['llegada', 'Llegada prevista'], ['ingreso', 'Ingreso real'], ['salida', 'Salida']];

export default function Historial({ clave, version = 0, salir, onCronologia, onRepetir, onEliminar, onEditar, trabajando = null }) {
  const [verCheckins, setVerCheckins] = useState(false);
  const [estados, setEstados] = useState([]); // vacío = todos
  const [fechaTipo, setFechaTipo] = useState('alta');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [buscar, setBuscar] = useState('');
  const [buscado, setBuscado] = useState('');
  const [soloAbierto, setSoloAbierto] = useState(false);
  const [filas, setFilas] = useState([]);
  const [total, setTotal] = useState(0);
  const [hayMas, setHayMas] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const pedido = useRef(0);
  const filasRef = useRef([]);

  useEffect(() => { const t = setTimeout(() => setBuscado(buscar), 350); return () => clearTimeout(t); }, [buscar]);

  const cargar = useCallback(async (mas = false) => {
    const n = ++pedido.current;
    setCargando(true);
    setError('');
    try {
      const r = await adminReservasHistorial(clave, { estados, fechaTipo, desde, hasta, buscar: buscado, registroAbierto: soloAbierto, limite: POR_VEZ, desplazar: mas ? filasRef.current.length : 0 });
      if (n !== pedido.current) return;
      if (!r.ok) {
        if (r.error === 'clave_incorrecta') { salir(); return; }
        setError(r.error === 'datos_invalidos' ? 'Revisá las fechas: la de «desde» no puede ser después de la de «hasta».' : textoCodigo(r.error));
        return;
      }
      const lista = mas ? [...filasRef.current, ...r.reservas] : r.reservas;
      filasRef.current = lista;
      setFilas(lista);
      setTotal(r.total);
      setHayMas(!!r.hay_mas);
    } catch {
      if (n === pedido.current) setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      if (n === pedido.current) setCargando(false);
    }
  }, [clave, estados, fechaTipo, desde, hasta, buscado, soloAbierto, salir]);
  // Se vuelve a pedir al entrar, al cambiar un filtro y cuando algo cambió (version).
  useEffect(() => { cargar(false); }, [cargar, version]);

  const alternar = (e) => setEstados((x) => (x.includes(e) ? x.filter((y) => y !== e) : [...x, e]));
  const limpiar = () => { setEstados([]); setDesde(''); setHasta(''); setBuscar(''); setSoloAbierto(false); setFechaTipo('alta'); };
  const hayFiltro = estados.length > 0 || desde || hasta || buscar.trim() || soloAbierto;

  return (
    <div className="historial-hub">
      <button type="button" className="btn mini claro" onClick={() => setVerCheckins((v) => !v)}>{verCheckins ? 'Cerrar check-ins históricos' : 'Revisar check-ins históricos'}</button>
      {verCheckins && <CheckinsHistoricos clave={clave} />}
      <p className="sec-ayuda">Todas las reservas, una sola vez cada una. Elegí qué estado te interesa y de qué fecha, y tocá una para ver su cronología completa.</p>
      <fieldset className="hist-filtros">
        <legend>Estado</legend>
        <div className="hist-estados">
          {ESTADOS_FILTRO.map(([id, texto]) => (
            <label key={id} className={`hist-estado${estados.includes(id) ? ' on' : ''}`}>
              <input type="checkbox" checked={estados.includes(id)} onChange={() => alternar(id)} />{texto}
            </label>
          ))}
        </div>
        <label className="hist-estado hist-abierto"><input type="checkbox" checked={soloAbierto} onChange={(e) => setSoloAbierto(e.target.checked)} />Solo las que falta cerrar el registro de huéspedes</label>
      </fieldset>
      <div className="hist-fechas">
        <div className="campo">
          <label htmlFor="hist-fecha-tipo">Filtrar por la fecha de…</label>
          <select id="hist-fecha-tipo" value={fechaTipo} onChange={(e) => setFechaTipo(e.target.value)}>{FECHAS.map(([id, t]) => <option key={id} value={id}>{t}</option>)}</select>
        </div>
        <div className="campo"><label htmlFor="hist-desde">Desde</label><input id="hist-desde" type="date" value={desde} max={hasta || undefined} onChange={(e) => setDesde(e.target.value)} /></div>
        <div className="campo"><label htmlFor="hist-hasta">Hasta</label><input id="hist-hasta" type="date" value={hasta} min={desde || undefined} onChange={(e) => setHasta(e.target.value)} /></div>
      </div>
      <div className="campo pp-buscar">
        <label htmlFor="hist-buscar">Buscar por nombre, habitación o N.º de reserva</label>
        <input id="hist-buscar" type="search" value={buscar} onChange={(e) => setBuscar(e.target.value)} autoComplete="off" placeholder="Ej. Pérez, 107 o 41" enterKeyHint="search" />
      </div>
      {hayFiltro && <button type="button" className="btn mini claro" onClick={limpiar}>Quitar los filtros</button>}
      {error && <p className="ed-error" role="alert">{error}</p>}
      <p className="pp-cuenta" role="status">{cargando && !filas.length ? 'Cargando…' : `${total} ${total === 1 ? 'reserva' : 'reservas'}${hayFiltro ? ' con esos filtros' : ' en total'}`}</p>
      {!cargando && !filas.length && !error && <p className="ab-vacio" role="status">No hay reservas con esos filtros.</p>}
      <ul className="ll-lista hist-lista">
        {filas.map((f) => {
          const ocupado = trabajando === f.clave;
          const fechas = [
            f.llegada_prevista ? `Llegada prevista ${diaTexto(f.llegada_prevista)}` : null,
            f.alta ? `Alta ${momentoAR(f.alta)}` : null,
            f.ingreso_real ? `Ingreso real ${momentoAR(f.ingreso_real)}` : f.ingreso_a_mano ? 'Ingreso: solo cargado a mano' : null,
            f.salio_en ? `Salió ${momentoAR(f.salio_en)}` : f.salida ? `Salida ${f.salida_fuente === 'conocida' ? 'conocida' : 'prevista'} ${diaTexto(f.salida)}` : 'Salida desconocida'
          ].filter(Boolean);
          return (
            <li key={f.clave} className={`pp-card hist-fila estado-${f.estado}`}>
              <button type="button" className="hist-abrir" onClick={() => onCronologia({ tipo: f.tipo === 'anotada' ? 'a' : 'e', id: f.id })} aria-label={`Ver la cronología de la reserva de la habitación ${f.habitacion}`}>
                <span className="pp-cab"><b className="pp-hab">Hab. {f.habitacion}</b><span className="pp-titular">{f.titular || (f.ingresaron?.[0] ?? 'Reserva rápida')}</span>{f.numero != null && <span className="pp-num">{numeroTexto(f)}</span>}</span>
                <span className="hist-chips">
                  <span className={`cro-chip estado-${f.estado}`}>{ESTADOS[f.estado]}</span>
                  {f.registro && <span className={`cro-chip registro-${f.registro}`}>{REGISTROS[f.registro]}</span>}
                  {f.extensiones > 0 && <span className="cro-chip ext">{f.extensiones} {f.extensiones === 1 ? 'extensión' : 'extensiones'}{Number(f.saldo_extensiones) > 0 ? ' · falta cobrar' : ''}</span>}
                  {f.a_mano > 0 && <span className="cro-chip mano">A mano</span>}
                </span>
                <span className="pp-det">{[nochesTexto(f.noches != null ? f.noches + (f.noches_extra ?? 0) : null), f.canal, f.categoria].filter(Boolean).join(' · ')}</span>
                {fechas.map((t) => <span key={t} className="pp-det hist-fecha">{t}</span>)}
              </button>
              <div className="pp-acciones">
                {onEditar && !['eliminada', 'cancelada'].includes(f.estado) && <button type="button" className="btn mini claro" onClick={() => onEditar(f)} disabled={ocupado}>Corregir reserva</button>}
                {onRepetir && <button type="button" className="btn mini claro" onClick={() => onRepetir(f)} disabled={ocupado}>Repetir</button>}
                {f.estado !== 'eliminada' && f.estado !== 'cancelada' && <button type="button" className="btn mini claro" onClick={() => onEliminar(f)} disabled={ocupado}>{ocupado ? 'Un momento…' : 'Eliminar'}</button>}
              </div>
            </li>
          );
        })}
      </ul>
      {hayMas && <div className="btns"><button type="button" className="btn claro" onClick={() => cargar(true)} disabled={cargando}>{cargando ? 'Cargando…' : 'Ver más'}</button></div>}
    </div>
  );
}

function CheckinsHistoricos({ clave }) {
  const [buscar,setBuscar]=useState('');
  const [offset,setOffset]=useState(0);
  const [data,setData]=useState(null);
  const [error,setError]=useState('');
  const [version,setVersion]=useState(0);
  const [ocupado,setOcupado]=useState(false);
  const secuencia=useRef(0);
  useEffect(() => {
    let activo=true; const n=++secuencia.current;
    setData(null); setError('');
    adminCheckinsHistoricosBuscar(clave,buscar,offset).then((r) => {
      if (!activo || n!==secuencia.current) return;
      if (r?.ok) setData(r); else setError(textoCodigo(r?.error));
    }).catch(() => { if (activo && n===secuencia.current) setError('No se pudo cargar el historial de check-ins.'); });
    return () => { activo=false; };
  },[clave,buscar,offset,version]);
  const corregir=async (row) => {
    const hab=window.prompt(`Número correcto para check-in #${row.checkin_id}. No cambia la salida ni el cuarto operativo.`,row.habitacion);
    if (hab==null) return;
    const motivo=window.prompt('Motivo de la corrección (mínimo 5 caracteres).');
    if (motivo==null) return;
    setOcupado(true); setError('');
    try {
      const r=await adminCheckinHabitacionHistoricaCorregir(clave,row.checkin_id,row.habitacion,hab,motivo);
      if (!r?.ok) { setError(r?.error==='revision_obsoleta' ? 'El registro cambió. Actualizá y revisalo antes de corregir.' : textoCodigo(r?.error)); return; }
      setVersion((v)=>v+1);
    } catch { setError('No se pudo confirmar la corrección. Actualizá y revisá antes de intentar de nuevo.'); }
    finally { setOcupado(false); }
  };
  return <section aria-label="Check-ins históricos">
    <p>Corregí el número histórico sin cambiar el cuarto operativo, la salida ni los cobros. Sin estadía vinculada, la salida es desconocida.</p>
    <label className="campo">Buscar check-in, reserva o habitación
      <input aria-label="Buscar check-in histórico" value={buscar} onChange={(e)=>{secuencia.current++;setData(null);setOffset(0);setBuscar(e.target.value);}} />
    </label>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>Cargando check-ins…</p>}
    {data && <>
      <p>{data.total} check-ins · {data.total ? data.offset+1 : 0}–{Math.min(data.offset+data.limit,data.total)}</p>
      <ul>{data.rows.map((row)=><li key={row.checkin_id}>
        Check-in #{row.checkin_id} · reserva #{row.numero || row.estadia_id || 'sin reserva'} · Hab. {row.habitacion}
        {' · '}{row.quitado_en ? 'Retirado' : row.anulada_en ? 'Reserva anulada' : row.salio_en ? 'Salida registrada' : 'Sin estadía · salida desconocida'}
        {row.habitacion!==row.habitacion_operativa && <span> · Cuarto operativo: Hab. {row.habitacion_operativa}</span>}
        {' '}<button type="button" disabled={ocupado} onClick={()=>corregir(row)}>Corregir número del check-in</button>
      </li>)}</ul>
      <button type="button" disabled={ocupado || offset===0} onClick={()=>{secuencia.current++;setData(null);setOffset(Math.max(0,offset-25));}}>Anterior</button>
      <button type="button" disabled={ocupado || !data.has_more} onClick={()=>{secuencia.current++;setData(null);setOffset(offset+25);}}>Siguiente</button>
    </>}
  </section>;
}
