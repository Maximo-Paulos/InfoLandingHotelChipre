import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { recepcionSalidas, textoCodigo } from './checkinApi.js';
import { cuando, fechaCorta } from './Llegadas.jsx';
import { numeroTexto } from './proximas.js';
import { cobroLinea, nochesTexto, plata } from './ReservaForm.jsx';
import { SECCIONES, clasificarSalidas, extensionesTexto, resumenSalidas, salidaRealEnArgentina } from './salidas.js';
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
export default function Salidas({ clave, version = 0, salir, dueno = false, trabajando = null, onExtender, onMarcar, onDeshacer, onCobrar, onAnularCobro, onCompletar, onCronologia }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [buscar, setBuscar] = useState('');
  const reloj = useRef(null);

  const cargar = useCallback(async () => {
    try {
      const r = await recepcionSalidas(clave);
      if (!r.ok) {
        if (r.error === 'clave_incorrecta') { salir(); return; }
        setError(textoCodigo(r.error));
        return;
      }
      setDatos(r);
      setError('');
    } catch {
      setError('Sin conexión. Reintentando…');
    }
  }, [clave, salir]);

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
  const k = useMemo(() => resumenSalidas(datos), [datos]);
  const buscando = buscar.trim() !== '';
  const hayAlgo = (datos?.salidas?.length ?? 0) > 0 || (datos?.sin_fecha?.length ?? 0) > 0;
  const total = SECCIONES.reduce((t, x) => t + c.conteo[x.id], 0);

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
                      <b>+{nochesTexto(x.noches)}</b>{` · ${COBERTURA[x.cobertura] ?? x.cobertura}`}
                      {x.cobertura === 'cobro' && ` · ${plata(x.monto, x.moneda ?? s.moneda)}${Number(x.noches) > 1 ? ` (${plata(x.precio_noche, x.moneda ?? s.moneda)} por noche)` : ''}`}
                      <small>{` · salía ${fechaCorta(String(x.salida_anterior).slice(0, 10))}, ahora ${fechaCorta(String(x.salida_nueva).slice(0, 10))} · ${x.por ?? 'quién: sin dato'}, ${fechaHora(x.creado)}${x.nota ? ` · «${x.nota}»` : ''}`}</small>
                      {x.cobertura === 'cobro' && !x.anulada && <small className={`sal-estado-cobro ${x.estado_cobro}`}>{` · ${ESTADO_COBRO[x.estado_cobro]}${x.estado_cobro === 'parcial' || x.estado_cobro === 'pendiente' ? `: falta ${plata(x.saldo, x.moneda ?? s.moneda)}` : ''}`}</small>}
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
                      {!x.anulada && x.cobertura === 'cobro' && Number(x.saldo) > 0 && <button type="button" className="btn mini" onClick={() => onCobrar(s, x)} disabled={ocupado}>Registrar cobro</button>}
                      {dueno && <button type="button" className="btn mini claro" onClick={() => onDeshacer(x, s, !x.anulada)} disabled={ocupado}>{x.anulada ? 'Volver a poner' : 'Deshacer extensión'}</button>}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {noSale && ext.some((x) => !x.anulada) && <span className="pp-det sal-aparte">Obra social: las extensiones quedan como factura aparte, sin cobros en caja.</span>}
        </div>
        <div className="pp-acciones">
          <small className="sal-correccion-ayuda">Recepción puede corregir durante los primeros 10 minutos. Después, solo el dueño y con motivo; cada cambio queda en Cronología.</small>
          {!salio && !sinFecha && <button type="button" className="btn mini" onClick={() => onExtender(s)} disabled={ocupado}>Extender estadía</button>}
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
    const pendiente = x.id === 'atrasadas';
    const detalle = pendiente || x.id === 'salieron';
    const cuerpo = (
      <>
        <p className="sec-ayuda">{x.ayuda}</p>
        {!lista.length ? <p className="ab-vacio" role="status">{buscando ? `Nada coincide con «${buscar.trim()}».` : x.id === 'salidasHoy' ? 'Todavía no se registraron salidas de hoy.' : x.id === 'hoy' ? 'No hay salidas pendientes para hoy.' : 'No hay reservas en esta sección.'}</p> : <ul className="ll-lista">{lista.map(tarjeta)}</ul>
      </>
    );
    return detalle ? (
      <details key={x.id} className={`pp-dia sal-salieron${pendiente ? ' sal-pendientes' : ''}`} open={pendiente && buscando ? true : undefined}>
        <summary className="pp-dia-tit"><b>{x.texto}</b> ({lista.length})</summary>
        {cuerpo}
      </details>
    ) : (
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
      <div className="campo pp-buscar">
        <label htmlFor="sal-buscar">Buscar por nombre, habitación o N.º de reserva</label>
        <input id="sal-buscar" type="search" value={buscar} onChange={(e) => setBuscar(e.target.value)} autoComplete="off" placeholder="Ej. Pérez, 107 o 41" enterKeyHint="search" />
      </div>
      {error && <p className="ed-error" role="alert">{error}</p>}
      {!datos && !error && <p className="intro" role="status">Cargando…</p>}
      {buscando && datos && <p className="pp-cuenta" role="status">{total} {total === 1 ? 'reserva encontrada' : 'reservas encontradas'} en total</p>}

      {datos && !hayAlgo && <p className="ab-vacio" role="status">Todavía no hay reservas con huéspedes que salgan en estos días. Cuando haya un check-in con las noches cargadas, aparece acá cuándo se va.</p>}
      {datos && hayAlgo && SECCIONES.map((x) => seccion(x, x.id === 'hoy' || x.id === 'salidasHoy'))}
    </div>
  );
}
