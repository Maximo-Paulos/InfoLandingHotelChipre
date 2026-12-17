import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { recepcionSalidaLiberar, recepcionSalidaOcupar, recepcionSalidas, recepcionSalidasResponsables, textoCodigo } from './checkinApi.js';
import { cuando, fechaCorta } from './Llegadas.jsx';
import { numeroTexto } from './proximas.js';
import { cobroLinea, nochesTexto, plata } from './ReservaForm.jsx';
import { SECCIONES, clasificarSalidas, extensionesTexto, resumenSalidas, salidaRealEnArgentina, salidasPorPestana } from './salidas.js';
import { fechaHora } from './util.js';
import { COBERTURA } from './cronologia.js';

const ESTADO_COBRO = { pendiente: 'pendiente de cobro', parcial: 'cobrada en parte', cobrada: 'cobrada', cubierta: 'a $0, ya cubierta', factura_aparte: 'factura aparte (sin cobro)' };

const CADA_MS = 15000;
const personas = (n) => `${n} ${n === 1 ? 'huésped' : 'huéspedes'}`;
const reservas = (n) => `${n} ${n === 1 ? 'reserva' : 'reservas'}`;

// La pantalla «Salidas»: quién se va y cuándo (llegada + noches), para que recepción tenga el orden del día.
//   · Arriba, un cartel: cuántas reservas salen hoy y de qué habitaciones.
//   · Un buscador y las salidas por día: Hoy · Mañana · Pasado mañana · Más adelante · Salida no registrada · Ya salieron.
//   · Cada reserva: «Extender estadía» (se quedan más noches, con el precio por noche que sea) y «Ya salió». El cobro ORIGINAL se muestra aparte; cada extensión tiene sus noches, su cobertura
//     (cobro · a $0 ya cubierta · factura aparte) y sus propios cobros (monto, medio, fecha/hora real, quién). Registrar un cobro lo puede hacer recepción («ahora») o el dueño; anular, deshacer
//     una extensión y completar una salida desconocida son solo del dueño.
//   · «Sin fecha de salida»: reservas viejas sin noches y sin salida conocida. Se muestran (no se inventa la fecha) y el dueño puede completar el dato que conozca.
//   clave: la sesión · version: sube cuando algo cambió y la lista se vuelve a pedir · salir(): si la sesión ya no vale · dueno: puede deshacer/anular/completar
//   onExtender(salida) · onMarcar(salida, salio) · onDeshacer(extension, salida, anular) · onCobrar(salida, extension) · onAnularCobro(cobro, salida, anular) · onCompletar(salida) · onCronologia({ tipo: 'e', id })
//   trabajando: el id de la reserva a la que se le está haciendo algo
export default function Salidas({ clave, version = 0, salir, dueno = false, trabajando = null, onExtender, onMarcar, onDeshacer, onCobrar, onAnularCobro, onCompletar, onCronologia, onRecambio }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [buscar, setBuscar] = useState('');
  const [pestana, setPestana] = useState('hoy');
  const [responsableOcupado, setResponsableOcupado] = useState(null);
  const botones = useRef({});
  const reloj = useRef(null);

  const cargar = useCallback(async () => {
    try {
      const r = await recepcionSalidas(clave);
      if (!r.ok) {
        if (r.error === 'clave_incorrecta') { salir(); return; }
        setError(textoCodigo(r.error));
        return;
      }
      const q = await recepcionSalidasResponsables(clave).catch(() => null);
      const responsables = q?.ok ? Object.fromEntries((q.responsables ?? []).map((x) => [x.estadia_id, x])) : {};
      setDatos({ ...r, responsables });
      setError('');
    } catch {
      setError('Sin conexión. Reintentando…');
    }
  }, [clave, salir]);

  const tomarResponsabilidad = async (s, reasignar = false) => {
    setResponsableOcupado(s.id);
    try {
      const r = await recepcionSalidaOcupar(clave, s.id, reasignar);
      if (!r?.ok) {
        setError(r?.error === 'salida_ya_asignada' ? `Ya se ocupa ${r.alias ?? 'otra persona'}. Si hay que cambiarlo, pedile al dueño que reasigne.` : textoCodigo(r?.error));
        return;
      }
      setError('');
      await cargar();
    } catch { setError('No se pudo asignar. Actualizá Salidas antes de volver a intentar.'); }
    finally { setResponsableOcupado(null); }
  };
  const liberarResponsabilidad = async (s) => {
    setResponsableOcupado(s.id);
    try {
      const r = await recepcionSalidaLiberar(clave, s.id);
      if (!r?.ok) { setError(textoCodigo(r?.error)); return; }
      setError(''); await cargar();
    } catch { setError('No se pudo liberar la tarea. Actualizá Salidas antes de volver a intentar.'); }
    finally { setResponsableOcupado(null); }
  };

  // Se pide al abrir, cada tanto mientras la pantalla se ve y cada vez que `version` cambia (se extendió o se marcó una salida).
  useEffect(() => {
    let vivo = true;
    const vuelta = async () => {
      if (document.visibilityState !== 'hidden') await cargar();
      if (vivo) reloj.current = setTimeout(vuelta, CADA_MS);
    };
    vuelta();
    const alVolver = () => { if (document.visibilityState === 'visible') { clearTimeout(reloj.current); vuelta(); } };
    document.addEventListener('visibilitychange', alVolver);
    return () => { vivo = false; clearTimeout(reloj.current); document.removeEventListener('visibilitychange', alVolver); };
  }, [cargar, version]);

  const c = useMemo(() => clasificarSalidas(datos, buscar), [datos, buscar]);
  const seccionesVista = salidasPorPestana(c);
  const pestanas = [
    { id: 'hoy', texto: 'Hoy', count: c.conteo.hoy + c.conteo.salidasHoy },
    { id: 'proximas', texto: 'Próximas', count: c.conteo.manana + c.conteo.pasado + c.conteo.proximas },
    { id: 'sinRegistrar', texto: 'Sin registrar', count: c.conteo.atrasadas + c.conteo.sinfecha },
    { id: 'historial', texto: 'Historial', count: c.conteo.salieron }
  ];
  const k = useMemo(() => resumenSalidas(datos), [datos]);
  const buscando = buscar.trim() !== '';
  const total = SECCIONES.reduce((t, x) => t + c.conteo[x.id], 0);
  const alTecla = (e) => {
    const i = pestanas.findIndex((p) => p.id === pestana);
    const ir = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: pestanas.length - 1 }[e.key];
    if (ir == null) return;
    e.preventDefault();
    const sig = pestanas[(ir + pestanas.length) % pestanas.length].id;
    setPestana(sig);
    botones.current[sig]?.focus();
  };

  const tarjeta = (s) => {
    const ocupado = trabajando === s.id;
    const salio = !!s.salio_en;
    const salidaReal = salidaRealEnArgentina(s.salio_en);
    const sinFecha = !s.salida;
    const ext = s.extensiones ?? [];
    const resumenExt = extensionesTexto(s, plata);
    const clase = salio ? 'salio' : sinFecha ? 'sin-fecha' : s.dias_para < 0 ? 'atrasada' : s.dias_para === 0 ? 'hoy' : '';
    const nombres = (s.ingresaron ?? []).join(', ');
    const extra = Number(s.noches_extra) > 0 ? ' + extensiones' : '';
    const fuente = s.salida_fuente === 'noches' ? `llegada ${s.llegada_fuente === 'real' ? '(hora real registrada) ' : s.llegada_fuente === 'alta' ? '(día del alta: no hay llegada anotada) ' : ''}+ noches${extra}` : s.salida_fuente === 'conocida' ? `fecha conocida (la completó ${s.completado_por ?? 'el dueño'})${extra}` : null;
    const noSale = s.canal_cobra === false;
    const responsable = datos?.responsables?.[s.id];
    return (
      <li key={s.id} className={`sal-card ${clase}`}>
        <div className="sal-datos">
          <span className="pp-cab">
            <b className="pp-hab">Hab. {s.habitacion}</b>
            <span className="pp-titular">{s.titular || nombres || 'Reserva rápida'}</span>
            {s.numero != null && <span className="pp-num">{numeroTexto(s)}</span>}
          </span>
          <span className={`sal-cuando ${clase}`}>
            {salio ? `Salió${salidaReal ? ` · ${salidaReal.fecha === datos?.hoy ? 'hoy' : fechaCorta(salidaReal.fecha)} · ${salidaReal.hora}` : ''}${s.salio_por ? ` · lo marcó ${s.salio_por}` : ''}`
              : sinFecha ? 'No se sabe cuándo sale (reserva vieja sin noches)'
              : s.dias_para < 0 ? `Salida no registrada · prevista ${fechaCorta(s.salida)}${s.salida_hora ? ` · ${s.salida_hora}` : ''}`
              : `Sale ${cuando(s.dias_para).toLowerCase()} · ${fechaCorta(s.salida)}${s.salida_hora ? ` · ${s.salida_hora}` : ''}`}
          </span>
          <span className="pp-det">{[s.llegada ? `Llegada ${fechaCorta(s.llegada)}${s.llegada_fuente === 'real' ? ' (hora real registrada)' : s.llegada_fuente === 'alta' ? ' (según el alta)' : ' (anotada)'}` : null, s.noches_total != null ? `${nochesTexto(s.noches_total)}${Number(s.noches_extra) > 0 ? ` (${s.noches} + ${s.noches_extra} de extensión)` : ''}` : 'noches sin cargar', personas(s.con_checkin), s.categoria].filter(Boolean).join(' · ')}</span>
          {fuente && !sinFecha && <span className="pp-det sal-fuente">Salida calculada: {fuente}</span>}
          {s.titular && nombres && <span className="pp-nombres">{nombres}</span>}
          <span className="pp-det sal-original"><b>Cobro original:</b> {cobroLinea(s)}</span>
          {resumenExt && <span className="sal-ext-resumen">{resumenExt}</span>}
          {ext.length > 0 && (
            <details className="sal-ext">
              <summary>Ver extensiones y cobros ({ext.length})</summary>
              <ul>
                {ext.map((x) => (
                  <li key={x.id} className={x.anulada ? 'deshecha' : ''}>
                    <span>
                      <b>{x.tipo === 'media_jornada' ? `Media jornada hasta ${String(x.salida_hora ?? '').slice(0,5) || 'hora sin dato'}` : `+${nochesTexto(x.noches)}`}</b>{` · ${COBERTURA[x.cobertura] ?? x.cobertura}`}
                      {x.cobertura === 'cobro' && ` · ${plata(x.monto, x.moneda ?? s.moneda)}${Number(x.noches) > 1 ? ` (${plata(x.precio_noche, x.moneda ?? s.moneda)} por noche)` : ''}`}
                      <small>{` · salía ${fechaCorta(String(x.salida_anterior).slice(0, 10))}, ahora ${fechaCorta(String(x.salida_nueva).slice(0, 10))} · ${x.por ?? 'quién: sin dato'}, ${fechaHora(x.creado)}${x.nota ? ` · «${x.nota}»` : ''}`}</small>
                      {x.cobertura === 'cobro' && !x.anulada && <small className={`sal-estado-cobro ${x.estado_cobro}`}>{` · ${ESTADO_COBRO[x.estado_cobro]}${x.estado_cobro === 'parcial' || x.estado_cobro === 'pendiente' ? `: falta ${plata(x.saldo, x.moneda ?? s.moneda)}` : ''}`}</small>}
                      {x.reemplazada && <small> · Convertida a noche completa; se conserva el registro de esta media jornada.</small>}
                      {x.anulada && <small className="sal-deshecha"> · DESHECHA{x.anulada_por ? ` por ${x.anulada_por}` : ''}</small>}
                    </span>
                    {(x.cobros ?? []).length > 0 && (
                      <ul className="sal-cobros" aria-label="Cobros de esta extensión">
                        {x.cobros.map((c) => (
                          <li key={c.id} className={c.anulado ? 'deshecha' : ''}>
                            <span>
                              {plata(c.monto, c.moneda)} · {c.medio_pago}
                              <small>{` · ${fechaHora(c.cobrado_en)} · ${c.por ?? 'quién: sin dato'}${c.nota ? ` · «${c.nota}»` : ''}`}</small>
                              {c.anulado && <small className="sal-deshecha"> · ANULADO{c.anulado_por ? ` por ${c.anulado_por}` : ''}</small>}
                            </span>
                            {dueno && !x.anulada && <button type="button" className="btn mini claro" onClick={() => onAnularCobro(c, s, !c.anulado)} disabled={ocupado}>{c.anulado ? 'Volver a poner' : 'Anular cobro'}</button>}
                          </li>
                        ))}
                      </ul>
                    )}
                    <span className="sal-ext-acciones">
                      {!x.anulada && !x.reemplazada && x.cobertura === 'cobro' && Number(x.saldo) > 0 && <button type="button" className="btn mini" onClick={() => onCobrar(s, x)} disabled={ocupado}>Registrar cobro</button>}
                      {dueno && !x.reemplazada && <button type="button" className="btn mini claro" onClick={() => onDeshacer(x, s, !x.anulada)} disabled={ocupado}>{x.anulada ? 'Volver a poner' : 'Deshacer extensión'}</button>}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {noSale && ext.some((x) => !x.anulada) && <span className="pp-det sal-aparte">Obra social: las extensiones quedan como factura aparte, sin cobros en caja.</span>}
        </div>
        <div className="pp-acciones">
          {!salio && !sinFecha && <div className="sal-responsable" role="group" aria-label={`Responsable de salida de habitación ${s.habitacion}`}>
            {responsable ? <span role="status">Se ocupa {responsable.alias}{responsable.propia ? ' (vos)' : ''}</span> : <span role="status">Sin responsable</span>}
            {!responsable && <button type="button" className="btn mini claro" onClick={() => tomarResponsabilidad(s)} disabled={responsableOcupado === s.id}>{responsableOcupado === s.id ? 'Asignando…' : 'Yo me ocupo'}</button>}
            {responsable?.propia && <button type="button" className="btn mini claro" onClick={() => liberarResponsabilidad(s)} disabled={responsableOcupado === s.id}>{responsableOcupado === s.id ? 'Liberando…' : 'Liberarme'}</button>}
            {dueno && responsable && !responsable.propia && <button type="button" className="btn mini claro" onClick={() => tomarResponsabilidad(s, true)} disabled={responsableOcupado === s.id}>{responsableOcupado === s.id ? 'Reasignando…' : 'Reasignar a mí'}</button>}
          </div>}
          <small className="sal-correccion-ayuda">Recepción puede corregir durante los primeros 10 minutos. Después, solo el dueño y con motivo; cada cambio queda en Cronología.</small>
          {!salio && !sinFecha && <button type="button" className="btn mini" onClick={() => onExtender(s)} disabled={ocupado}>Extender estadía</button>}
          {!salio && !sinFecha && dueno && s.salida === datos?.hoy && onRecambio && <button type="button" className="btn mini claro" onClick={() => onRecambio(s)} disabled={ocupado}>Anotar recambio de hoy</button>}
          {!salio && sinFecha && dueno && <button type="button" className="btn mini" onClick={() => onCompletar(s)} disabled={ocupado}>Completar salida</button>}
          {!salio && sinFecha && !dueno && <small className="sal-solo-dueno">El dueño puede completar la salida.</small>}
          {!salio && <button type="button" className="btn mini claro" onClick={() => onMarcar(s, true)} disabled={ocupado}>{ocupado ? 'Un momento…' : 'Ya salió'}</button>}
          {salio && <button type="button" className="btn mini claro" onClick={() => onMarcar(s, false)} disabled={ocupado}>{ocupado ? 'Un momento…' : 'No salió'}</button>}
          {onCronologia && <button type="button" className="btn mini claro" onClick={() => onCronologia({ tipo: 'e', id: s.id })}>Cronología</button>}
        </div>
      </li>
    );
  };

  const seccion = (x, siempre = false) => {
    const lista = c[x.id];
    if (!lista.length && !siempre) return null;
    const cuerpo = (
      <>
        <p className="sec-ayuda">{x.ayuda}</p>
        {!lista.length ? <p className="ab-vacio" role="status">{buscando ? `Nada coincide con «${buscar.trim()}».` : x.id === 'salidasHoy' ? 'Todavía no se registraron salidas de hoy.' : x.id === 'hoy' ? 'No hay salidas pendientes para hoy.' : 'No hay reservas en esta sección.'}</p> : <ul className="ll-lista">{lista.map(tarjeta)}</ul>}
      </>
    );
    return (
      <div key={x.id} className="pp-dia">
        <h3 className="pp-dia-tit"><b>{x.texto}</b> ({lista.length}){x.id === 'hoy' ? <span className="pp-dia-n">{personas(lista.reduce((t, s) => t + (Number(s.con_checkin) || 0), 0))}</span> : null}</h3>
        {cuerpo}
      </div>
    );
  };

  return (
    <div className="reservas-hub salidas">
      {datos && (
        <section className={`hub-resumen ${k.estado === 'tranquilo' ? '' : 'esperando'}`} aria-label="Salidas de hoy">
          {k.estado === 'hoy' && (
            <>
              <b>Hoy: {reservas(k.hoy)} pendientes · {reservas(k.salieronHoy)} registradas</b>
              <span>{k.quienes.join(' · ')}</span>
              {k.manana > 0 && <span className="hub-aparte">Mañana salen {reservas(k.manana)} ({personas(k.huespedesManana)}).</span>}
            </>
          )}
          {k.estado === 'tranquilo' && (
            <>
              <b>Hoy: {reservas(k.hoy)} pendientes · {reservas(k.salieronHoy)} registradas</b>
              {k.manana > 0 && <span>Mañana salen {reservas(k.manana)} ({personas(k.huespedesManana)}).</span>}
            </>
          )}
        </section>
      )}

      {datos?.limitada && <p className="pp-rango" role="note">Se ven las salidas desde hace <b>{datos.dias} {datos.dias === 1 ? 'día' : 'días'}</b> hasta dentro de <b>{datos.dias} {datos.dias === 1 ? 'día' : 'días'}</b>.</p>}
      {datos && <div className="hub-tabs" role="tablist" aria-label="Secciones de salidas" onKeyDown={alTecla}>
        {pestanas.map((p) => <button key={p.id} type="button" role="tab" id={`sal-tab-${p.id}`} aria-selected={pestana === p.id} aria-controls="salidas-panel" tabIndex={pestana === p.id ? 0 : -1} ref={(el) => { botones.current[p.id] = el; }} className={pestana === p.id ? 'activa' : ''} onClick={() => setPestana(p.id)}>{p.texto}<span className="hub-n">{p.count}</span></button>)}
      </div>}
      <div className="campo pp-buscar">
        <label htmlFor="sal-buscar">Buscar por nombre, habitación o N.º de reserva</label>
        <input id="sal-buscar" type="search" value={buscar} onChange={(e) => setBuscar(e.target.value)} autoComplete="off" placeholder="Ej. Pérez, 107 o 41" enterKeyHint="search" />
      </div>
      {error && <p className="ed-error" role="alert">{error}</p>}
      {!datos && !error && <p className="intro" role="status">Cargando…</p>}
      {buscando && datos && <p className="pp-cuenta" role="status">{total} {total === 1 ? 'reserva encontrada' : 'reservas encontradas'} en total</p>}

      {datos && <div id="salidas-panel" role="tabpanel" aria-labelledby={`sal-tab-${pestana}`}>
        {(seccionesVista[pestana] ?? []).map((id) => seccion(SECCIONES.find((x) => x.id === id), true))}
      </div>}
    </div>
  );
}
