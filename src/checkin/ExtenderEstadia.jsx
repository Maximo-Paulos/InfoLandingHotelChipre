import { useEffect, useState } from 'react';
import Modal from './Modal.jsx';
import { recepcionMediaJornadaEstado, textoCodigo } from './checkinApi.js';
import { cuando, fechaCorta } from './Llegadas.jsx';
import { numeroTexto } from './proximas.js';
import { nochesTexto, leerMonto, plata } from './ReservaForm.jsx';
import { cuentaExtension, extensionesTexto, precioNocheSugerido } from './salidas.js';
import ResolverExtension from './ResolverExtension.jsx';

// EXTENDER UNA ESTADÍA: el huésped se queda más noches. Se elige cuántas y el precio por noche de ESTAS noches (puede ser distinto del de la reserva: por ejemplo, un fin de semana
// ocupado a 50.000 y la extensión en día de semana a 40.000). La salida se corre. El pago ORIGINAL de la reserva no se toca: lo de la extensión son cobros propios de la extensión (con su medio,
// su fecha/hora y quién cobró). Tres formas: cobrarla ahora · dejarla pendiente (se cobra después, de a partes si hace falta) · a $0 porque ya está cubierta. En obra social (canal sin cobro) se
// suman las noches y queda «factura aparte», sin ningún cobro. Lo puede hacer recepción o el dueño.
//   salida: la reserva (lo que devuelve recepcion_salidas) · medios: [{ id, nombre }]
//   onGuardar({ noches, monto, medioPago, nota, cobertura: 'cobro' | 'cubierta', cobrar }) -> { ok, mensaje?, campos? } · onCerrar()
const TEXTO_ERROR = { noches: 'las noches (de 1 a 60)', monto: 'el monto (un cobro no puede ser de $0: para $0 elegí «sin cargo, ya cubierta»)', medio_pago: 'el medio de pago', nota: 'la nota (hasta 200 letras)', cobertura: 'cómo se cobra' };
const miles = (n) => Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 });

export default function ExtenderEstadia({ salida: s, medios = [], clave, onGuardar, onGuardarMedia, onGuardarMediaNoche, onCerrar, resolucion = null, onResolverCampo, onResolverConfirmar, onResolverVolver }) {
  const cobra = s.canal_cobra !== false;
  const [moneda, setMoneda] = useState(s.moneda);
  const sugerido = precioNocheSugerido(s, moneda);
  const [forma, setForma] = useState('ahora'); // 'ahora' (cobrarla ahora) | 'pendiente' (se cobra después) | 'cubierta' (a $0, ya cubierta)
  const [noches, setNoches] = useState('1');
  const [precio, setPrecio] = useState(sugerido != null ? String(sugerido).replace('.', ',') : '');
  const [propio, setPropio] = useState(false); // «escribir el total» en lugar del precio por noche
  const [totalTxt, setTotalTxt] = useState('');
  const [medio, setMedio] = useState(() => String(medios.some((m) => m.id === s.medio_pago_id) ? s.medio_pago_id : medios[0]?.id ?? ''));
  const [nota, setNota] = useState('');
  const [aviso, setAviso] = useState('');
  const [campos, setCampos] = useState([]);
  const [guardando, setGuardando] = useState(false);
  const [resolviendo, setResolviendo] = useState(false);
  const [errorResolucion, setErrorResolucion] = useState('');
  const [piloto, setPiloto] = useState(null);
  const [jornada, setJornada] = useState(null);
  const [tipoFlujo, setTipoFlujo] = useState('noche');
  const [horaJornada, setHoraJornada] = useState('16:00');
  const [tarifaJornada, setTarifaJornada] = useState('');

  useEffect(() => {
    let vivo = true;
    recepcionMediaJornadaEstado(clave, s.id).then((r) => {
      if (!vivo) return;
      if (r?.ok) { setPiloto(!!r.habilitada); setJornada(r.jornada ?? null); }
      else setPiloto(false);
    }).catch(() => { if (vivo) setPiloto(false); });
    return () => { vivo = false; };
  }, [clave, s.id]);

  const guardarJornada = async () => {
    if (guardando) return;
    const monto = cobra ? leerMonto(tarifaJornada) : 0;
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(horaJornada) || horaJornada <= '10:00' || (cobra && !(monto > 0))) {
      setAviso('Revisá la hora y la tarifa de la media jornada.'); return;
    }
    setGuardando(true); setAviso('');
    try {
      const r = await onGuardarMedia?.({ hora: horaJornada, monto, moneda, nota: nota.trim() });
      if (!r?.ok) setAviso(r?.mensaje || 'No se pudo guardar la media jornada.');
    } catch { setAviso('No se pudo confirmar. Actualizá Salidas antes de volver a intentar.'); }
    finally { setGuardando(false); }
  };

  const guardarNocheCompleta = async () => {
    if (guardando || !jornada) return;
    const tarifaNoche = leerMonto(precio);
    if (cobra && !(tarifaNoche > 0)) { setAviso('Ingresá la tarifa de la noche completa.'); return; }
    setGuardando(true); setAviso('');
    try {
      const r = await onGuardarMediaNoche?.({ jornada, precioNoche: cobra ? tarifaNoche : 0, moneda: jornada.moneda, nota: nota.trim() });
      if (!r?.ok) setAviso(r?.mensaje || 'No se pudo convertir la media jornada.');
    } catch { setAviso('No se pudo confirmar. Actualizá Salidas antes de volver a intentar.'); }
    finally { setGuardando(false); }
  };

  const confirmarResolucion = async () => {
    if (resolviendo || !resolucion?.destino || (resolucion?.motivo ?? '').trim().length < 8) return;
    setResolviendo(true);
    setErrorResolucion('');
    try {
      const r = await onResolverConfirmar?.();
      if (!r?.ok) setErrorResolucion(r?.mensaje || 'No se guardó ningún cambio. Actualizá Salidas y revisá el cruce.');
    } catch {
      setErrorResolucion('No se pudo confirmar el resultado. No repitas con otra solicitud: actualizá Salidas y revisá el estado antes de intentar de nuevo.');
    } finally { setResolviendo(false); }
  };

  if (resolucion) return (
    <Modal titulo="Resolver cruce y extender" onCerrar={onResolverVolver ?? onCerrar}>
      <ResolverExtension conflicto={{
        ...resolucion,
        onDestino: (destino) => onResolverCampo?.('destino', destino),
        onMotivo: (motivo) => onResolverCampo?.('motivo', motivo)
      }} onConfirmar={confirmarResolucion} onVolver={onResolverVolver ?? onCerrar} confirmando={resolviendo} error={errorResolucion} />
    </Modal>
  );

  const n = noches.trim() === '' ? NaN : Number(noches);
  const precioNum = leerMonto(precio);
  const totalNum = leerMonto(totalTxt);
  const cubierta = cobra && forma === 'cubierta';
  const cuenta = cuentaExtension(s, Number.isInteger(n) ? n : NaN, cobra ? precioNum : 0, cobra && propio ? totalNum : null, cubierta, moneda);
  const listo = cuenta.valida && (!cobra || cubierta || (cuenta.total != null && cuenta.total > 0)) && (!cobra || cubierta || forma !== 'ahora' || medio !== '');
  const nocheOtroPrecio = cobra && !propio && precioNum != null && sugerido != null && Math.abs(precioNum - sugerido) > 0.005;

  const mover = (d) => { setNoches(String(Math.min(60, Math.max(1, (Number.isInteger(n) ? n : 1) + d)))); setAviso(''); setCampos([]); };

  const guardar = async () => {
    if (!listo || guardando) return;
    setGuardando(true);
    setAviso('');
    setCampos([]);
    try {
      const res = await onGuardar({ noches: cuenta.noches, monto: cuenta.total, moneda, medioPago: cobra && forma === 'ahora' && medio ? Number(medio) : null, nota: nota.trim(), cobertura: cubierta ? 'cubierta' : 'cobro', cobrar: forma === 'ahora' });
      if (!res.ok) {
        setCampos(res.campos ?? []);
        setAviso(res.campos?.length ? `Revisá ${res.campos.map((c) => TEXTO_ERROR[c] ?? c).join(', ')}.` : res.mensaje || 'No se pudo extender.');
      }
    } catch {
      setAviso('No se pudo conectar. Revisá tu conexión e intentá de nuevo.');
    } finally {
      setGuardando(false);
    }
  };

  // Lo que queda después de extender: la salida nueva, las noches y, si cobra, lo que se cobra ahora y el total de la reserva.
  const resumen = (
    <section className="ext-resumen" aria-label="Cómo queda la reserva" aria-live="polite">
      <h3>Cómo queda</h3>
      {cuenta.valida ? (
        <dl>
          <div><dt>Nueva salida</dt><dd><b>{fechaCorta(cuenta.salidaNueva)}</b></dd></div>
          {cuenta.nochesNuevas != null && <div><dt>Noches en total</dt><dd>{s.noches_total} → <b>{cuenta.nochesNuevas}</b></dd></div>}
          {cuenta.nochesNuevas == null && <div><dt>Noches de la extensión</dt><dd><b>+{cuenta.noches}</b></dd></div>}
          {cobra && <div><dt>{forma === 'ahora' ? 'Se cobra ahora' : forma === 'pendiente' ? 'Queda pendiente' : 'Se cobra'}</dt><dd>{cuenta.total != null ? <b>{plata(cuenta.total, moneda)}</b> : '—'}{cuenta.total != null && cuenta.noches > 1 ? <small> ({plata(cuenta.precioNoche, moneda)} por noche)</small> : ''}</dd></div>}
          {cobra && moneda === s.moneda && <div><dt>Total en {moneda} de la reserva</dt><dd>{plata(Number(s.monto), s.moneda)} + extensiones en {moneda} → <b>{cuenta.totalReserva != null ? plata(cuenta.totalReserva, moneda) : '—'}</b></dd></div>}
          {cobra && moneda !== s.moneda && <div><dt>Total de la reserva</dt><dd>Original {plata(s.monto, s.moneda)} · extensión {plata(cuenta.total, moneda)}</dd></div>}
          {cobra && <div><dt>Cobro original</dt><dd>{plata(s.monto, s.moneda)} <small>(no cambia)</small></dd></div>}
        </dl>
      ) : <p className="ayuda">Elegí cuántas noches.</p>}
      {nocheOtroPrecio && <p className="ext-otro">Estas noches salen {plata(precioNum, moneda)} cada una, distinto de las {plata(sugerido, moneda)} de antes.</p>}
      <small className="ext-lejos">{cobra ? (cubierta ? 'Queda anotada como extensión a $0 ya cubierta, con quién la hizo.' : `Queda anotada aparte, con su propio cobro y quién lo hizo (${miles(cuenta.total ?? 0)} ${moneda}).`) : 'Queda anotada como factura aparte, con quién la hizo.'}</small>
    </section>
  );

  return (
    <Modal titulo={`Extender la Hab. ${s.habitacion}`} onCerrar={onCerrar}>
      <p className="ext-reserva">
        <b>{s.numero != null ? numeroTexto(s) : 'Reserva'}</b>{s.titular ? ` · ${s.titular}` : ''} · hoy sale <b>{fechaCorta(s.salida)}</b> ({cuando(s.dias_para).toLowerCase()}) ·
        {` ${s.noches_total != null ? nochesTexto(s.noches_total) : 'noches sin cargar'}`}{cobra ? ` · cobro original ${plata(s.monto, s.moneda)}${extensionesTexto(s, plata) ? ` · ${extensionesTexto(s, plata)}` : ''}` : ''}
      </p>

      {piloto && (
        <fieldset className="ext-forma">
          <legend>Tipo de extensión</legend>
          <label className={`ext-op${tipoFlujo === 'noche' ? ' on' : ''}`}><input type="radio" name="ext-tipo" checked={tipoFlujo === 'noche'} onChange={() => setTipoFlujo('noche')} /><span><b>Noche completa</b><small>El flujo habitual, sin cambios.</small></span></label>
          {!jornada && <label className={`ext-op${tipoFlujo === 'media' ? ' on' : ''}`}><input type="radio" name="ext-tipo" checked={tipoFlujo === 'media'} onChange={() => setTipoFlujo('media')} /><span><b>Media jornada</b><small>Salida 16:00 por defecto; ajustable. No registra el cobro automáticamente.</small></span></label>}
          {jornada && <label className={`ext-op${tipoFlujo === 'upgrade' ? ' on' : ''}`}><input type="radio" name="ext-tipo" checked={tipoFlujo === 'upgrade'} onChange={() => setTipoFlujo('upgrade')} /><span><b>Pasar a noche completa</b><small>Conserva el pago real de la media jornada como crédito, en la misma moneda.</small></span></label>}
        </fieldset>
      )}
      {piloto === false && <p className="ayuda">Media jornada está apagada. La operación habitual de extensión sigue igual.</p>}

      {tipoFlujo === 'media' && piloto && (
        <>
          <div className="campo"><label htmlFor="ext-media-hora">Hora de salida</label><input id="ext-media-hora" type="time" min="10:01" value={horaJornada} onChange={(e) => setHoraJornada(e.target.value)} /><p className="ayuda">La salida prevista sigue siendo hoy. La hora real de checkout se registra por separado.</p></div>
          {cobra ? <div className="campo"><label htmlFor="ext-media-tarifa">Tarifa de media jornada ({moneda})</label><input id="ext-media-tarifa" type="text" inputMode="decimal" value={tarifaJornada} onChange={(e) => setTarifaJornada(e.target.value)} placeholder="Ej. 25000" /><p className="ayuda">Queda pendiente. Si se cobra, registralo luego desde Salidas en esta extensión.</p></div> : <p className="ayuda"><b>Factura aparte / Sin cobro.</b> No se registra como cobro de $0.</p>}
          <div className="campo"><label htmlFor="ext-media-moneda">Moneda</label><select id="ext-media-moneda" value={moneda} onChange={(e) => setMoneda(e.target.value)}><option value="ARS">ARS</option><option value="USD">USD</option></select></div>
          <div className="campo"><label htmlFor="ext-media-nota">Nota (opcional)</label><input id="ext-media-nota" maxLength={200} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Motivo o acuerdo" /></div>
          {aviso && <p className="ed-error" role="alert">{aviso}</p>}
          <div className="btns modal-pie"><button type="button" className="btn" disabled={guardando} onClick={guardarJornada}>{guardando ? 'Guardando…' : 'Anotar media jornada'}</button><button type="button" className="btn claro" onClick={onCerrar}>Cancelar</button></div>
        </>
      )}
      {tipoFlujo === 'upgrade' && piloto && jornada && (
        <>
          <p className="ayuda">Media jornada hasta {String(jornada.salida_hora).slice(0,5)} · pagado efectivamente: {plata(jornada.cobrado, jornada.moneda)}. La salida nueva será a las 10:00 del día siguiente.</p>
          {cobra ? <div className="campo"><label htmlFor="ext-upgrade-tarifa">Tarifa de la noche completa ({jornada.moneda})</label><input id="ext-upgrade-tarifa" type="text" inputMode="decimal" value={precio} onChange={(e) => setPrecio(e.target.value)} placeholder="Ingresá el precio de una noche" /><p className="ayuda">Diferencia pendiente: {plata(Math.max((leerMonto(precio) ?? 0) - Number(jornada.cobrado || 0), 0), jornada.moneda)}. No se cobra automáticamente.</p></div> : <p className="ayuda"><b>Factura aparte / Sin cobro.</b></p>}
          <div className="campo"><label htmlFor="ext-upgrade-nota">Nota (opcional)</label><input id="ext-upgrade-nota" maxLength={200} value={nota} onChange={(e) => setNota(e.target.value)} /></div>
          {aviso && <p className="ed-error" role="alert">{aviso}</p>}
          <div className="btns modal-pie"><button type="button" className="btn" disabled={guardando} onClick={guardarNocheCompleta}>{guardando ? 'Guardando…' : 'Pasar a noche completa'}</button><button type="button" className="btn claro" onClick={onCerrar}>Cancelar</button></div>
        </>
      )}

      {tipoFlujo === 'noche' && <>
      <div className={`campo${campos.includes('noches') ? ' error' : ''}`}>
        <label htmlFor="ext-noches">¿Cuántas noches más se quedan?</label>
        <div className="ext-pasos">
          <button type="button" className="btn claro" onClick={() => mover(-1)} aria-label="Una noche menos" disabled={!(n > 1)}>−</button>
          <input id="ext-noches" type="number" inputMode="numeric" min="1" max="60" step="1" value={noches} onChange={(e) => { setNoches(e.target.value); setAviso(''); setCampos([]); }} />
          <button type="button" className="btn claro" onClick={() => mover(1)} aria-label="Una noche más" disabled={n >= 60}>+</button>
        </div>
      </div>
      {!cuenta.valida && noches !== '' && <p className="ed-error" role="alert">Escribí de 1 a 60 noches (la reserva no puede pasar de 365).</p>}

      {cobra ? (
        <>
          <fieldset className="ext-forma">
            <legend>¿Cómo se cobra esta extensión?</legend>
            {[
              ['ahora', 'La cobro ahora', 'Se anota el cobro con el medio, el día y la hora de ahora.'],
              ['pendiente', 'Queda pendiente', 'Se suman las noches y el cobro se registra después, entero o de a partes.'],
              ['cubierta', 'Sin cargo: ya está cubierta', 'Va a $0 porque ya se pagó o se incluyó. No es lo mismo que factura aparte.']
            ].map(([v, t, d]) => (
              <label key={v} className={`ext-op${forma === v ? ' on' : ''}`}>
                <input type="radio" name="ext-forma" value={v} checked={forma === v} onChange={() => { setForma(v); setAviso(''); setCampos([]); }} />
                <span><b>{t}</b><small>{d}</small></span>
              </label>
            ))}
          </fieldset>
          <div className="campo"><label htmlFor="ext-moneda">Moneda de esta extensión</label><select id="ext-moneda" value={moneda} onChange={(e) => { setMoneda(e.target.value); setPrecio(''); setTotalTxt(''); setPropio(false); setAviso(''); setCampos([]); }}><option value="ARS">ARS</option><option value="USD">USD</option></select><p className="ayuda">La moneda elegida se aplica solo a esta extensión y su cobro. Cambiarla borra el importe para volver a ingresarlo.</p></div>
          {!cubierta && (!propio ? (
            <div className={`campo${campos.includes('monto') ? ' error' : ''}`}>
              <label htmlFor="ext-precio">Precio por noche de estas noches ({moneda})</label>
              <input id="ext-precio" type="text" inputMode="decimal" autoComplete="off" value={precio} onChange={(e) => { setPrecio(e.target.value); setAviso(''); setCampos([]); }} placeholder="Ej. 40000" />
              <p className="ayuda">
                {sugerido != null ? `Arranca con ${plata(sugerido, moneda)}, lo que salía cada noche. ` : ''}Puede ser distinto: si ahora es día de semana y antes era fin de semana, cambialo.
              </p>
            </div>
          ) : (
            <div className={`campo${campos.includes('monto') ? ' error' : ''}`}>
              <label htmlFor="ext-total">Total de la extensión ({moneda})</label>
              <input id="ext-total" type="text" inputMode="decimal" autoComplete="off" value={totalTxt} onChange={(e) => { setTotalTxt(e.target.value); setAviso(''); setCampos([]); }} placeholder="Lo que se cobra por todas las noches de más" />
            </div>
          ))}
          {!cubierta && (
            <button type="button" className="btn mini claro" onClick={() => { if (!propio && cuenta.total != null) setTotalTxt(String(cuenta.total).replace('.', ',')); setPropio(!propio); }}>
              {propio ? 'Volver a calcular por precio por noche' : 'Escribir el total (por ejemplo, con descuento)'}
            </button>
          )}
          {resumen}
          {forma === 'ahora' && (
            <div className={`campo${campos.includes('medio_pago') ? ' error' : ''}`}>
              <label htmlFor="ext-medio">Cómo pagó</label>
              <select id="ext-medio" value={medio} onChange={(e) => setMedio(e.target.value)}>
                {medios.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
              </select>
              <p className="ayuda">El cobro de la extensión se anota aparte: el pago original de la reserva no cambia.</p>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="ayuda"><b>Factura aparte / Sin cobro.</b> Esta reserva no cobra acá (por ejemplo, obra social): se suman las noches y no se carga ningún cobro ni monto. Queda anotada para conciliar la factura.</p>
          {resumen}
        </>
      )}

      <div className="campo">
        <label htmlFor="ext-nota">Nota (opcional)</label>
        <input id="ext-nota" type="text" maxLength={200} autoComplete="off" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. Se queda por el partido" />
      </div>

      {aviso && <p className="ed-error" role="alert">{aviso}</p>}
      <div className="btns modal-pie">
        <button type="button" className="btn" onClick={guardar} disabled={!listo || guardando}>{guardando ? 'Un momento…' : !cobra ? 'Extender (factura aparte)' : forma === 'ahora' ? 'Extender y registrar el cobro' : forma === 'pendiente' ? 'Extender, cobro pendiente' : 'Extender sin cargo'}</button>
        <button type="button" className="btn claro" onClick={onCerrar} disabled={guardando}>Cancelar</button>
      </div>
      </>}
    </Modal>
  );
}
