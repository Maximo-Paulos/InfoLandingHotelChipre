import { useState } from 'react';
import Modal from './Modal.jsx';
import { cuando, fechaCorta } from './Llegadas.jsx';
import { numeroTexto } from './proximas.js';
import { nochesTexto, leerMonto, plata } from './ReservaForm.jsx';
import { cuentaExtension, precioNocheSugerido } from './salidas.js';

// EXTENDER UNA ESTADÍA: el huésped se queda más noches. Se elige cuántas y el precio por noche de ESTAS noches (puede ser distinto del de la reserva: por ejemplo, un fin de semana
// ocupado a 50.000 y la extensión en día de semana a 40.000). El total de la reserva suma lo cobrado, y la salida se corre. Lo puede hacer recepción o el dueño.
//   salida: la reserva (lo que devuelve recepcion_salidas) · medios: [{ id, nombre }] · onGuardar({ noches, monto, medioPago, nota }) -> { ok, mensaje?, campos? } · onCerrar()
const TEXTO_ERROR = { noches: 'las noches (de 1 a 60)', monto: 'el monto', medio_pago: 'el medio de pago', nota: 'la nota (hasta 200 letras)' };
const miles = (n) => Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 });

export default function ExtenderEstadia({ salida: s, medios = [], onGuardar, onCerrar }) {
  const cobra = s.canal_cobra !== false;
  const sugerido = precioNocheSugerido(s);
  const [noches, setNoches] = useState('1');
  const [precio, setPrecio] = useState(sugerido != null ? String(sugerido).replace('.', ',') : '');
  const [propio, setPropio] = useState(false); // «escribir el total» en lugar del precio por noche
  const [totalTxt, setTotalTxt] = useState('');
  const [medio, setMedio] = useState(() => String(medios.some((m) => m.id === s.medio_pago_id) ? s.medio_pago_id : medios[0]?.id ?? ''));
  const [nota, setNota] = useState('');
  const [aviso, setAviso] = useState('');
  const [campos, setCampos] = useState([]);
  const [guardando, setGuardando] = useState(false);

  const n = noches.trim() === '' ? NaN : Number(noches);
  const precioNum = leerMonto(precio);
  const totalNum = leerMonto(totalTxt);
  const cuenta = cuentaExtension(s, Number.isInteger(n) ? n : NaN, cobra ? precioNum : 0, cobra && propio ? totalNum : null);
  const listo = cuenta.valida && (!cobra || cuenta.total != null) && (!cobra || medio !== '');
  const nocheOtroPrecio = cobra && !propio && precioNum != null && sugerido != null && Math.abs(precioNum - sugerido) > 0.005;

  const mover = (d) => { setNoches(String(Math.min(60, Math.max(1, (Number.isInteger(n) ? n : 1) + d)))); setAviso(''); setCampos([]); };

  const guardar = async () => {
    if (!listo || guardando) return;
    setGuardando(true);
    setAviso('');
    setCampos([]);
    try {
      const res = await onGuardar({ noches: cuenta.noches, monto: cuenta.total, medioPago: cobra && medio ? Number(medio) : null, nota: nota.trim() });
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
          <div><dt>Noches</dt><dd>{s.noches} → <b>{cuenta.nochesNuevas}</b></dd></div>
          {cobra && <div><dt>Se cobra ahora</dt><dd>{cuenta.total != null ? <b>{plata(cuenta.total, s.moneda)}</b> : '—'}{cuenta.total != null && cuenta.noches > 1 ? <small> ({plata(cuenta.precioNoche, s.moneda)} por noche)</small> : ''}</dd></div>}
          {cobra && <div><dt>Total de la reserva</dt><dd>{plata(s.monto, s.moneda)} → <b>{cuenta.totalReserva != null ? plata(cuenta.totalReserva, s.moneda) : '—'}</b></dd></div>}
        </dl>
      ) : <p className="ayuda">Elegí cuántas noches.</p>}
      {nocheOtroPrecio && <p className="ext-otro">Estas noches salen {plata(precioNum, s.moneda)} cada una, distinto de las {plata(sugerido, s.moneda)} de antes.</p>}
      <small className="ext-lejos">{cobra ? `Se suma al total y queda anotado quién lo hizo (${miles(cuenta.total ?? 0)} ${s.moneda}).` : 'Queda anotado quién lo hizo.'}</small>
    </section>
  );

  return (
    <Modal titulo={`Extender la Hab. ${s.habitacion}`} onCerrar={onCerrar}>
      <p className="ext-reserva">
        <b>{s.numero != null ? numeroTexto(s) : 'Reserva'}</b>{s.titular ? ` · ${s.titular}` : ''} · hoy sale <b>{fechaCorta(s.salida)}</b> ({cuando(s.dias_para).toLowerCase()}) ·
        {` ${nochesTexto(s.noches)}`}{cobra ? ` · ${plata(s.monto, s.moneda)}` : ''}
      </p>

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
          {!propio ? (
            <div className={`campo${campos.includes('monto') ? ' error' : ''}`}>
              <label htmlFor="ext-precio">Precio por noche de estas noches ({s.moneda})</label>
              <input id="ext-precio" type="text" inputMode="decimal" autoComplete="off" value={precio} onChange={(e) => { setPrecio(e.target.value); setAviso(''); setCampos([]); }} placeholder="Ej. 40000" />
              <p className="ayuda">
                {sugerido != null ? `Arranca con ${plata(sugerido, s.moneda)}, lo que salía cada noche. ` : ''}Puede ser distinto: si ahora es día de semana y antes era fin de semana, cambialo.
              </p>
            </div>
          ) : (
            <div className={`campo${campos.includes('monto') ? ' error' : ''}`}>
              <label htmlFor="ext-total">Total de la extensión ({s.moneda})</label>
              <input id="ext-total" type="text" inputMode="decimal" autoComplete="off" value={totalTxt} onChange={(e) => { setTotalTxt(e.target.value); setAviso(''); setCampos([]); }} placeholder="Lo que se cobra por todas las noches de más" />
            </div>
          )}
          <button type="button" className="btn mini claro" onClick={() => { if (!propio && cuenta.total != null) setTotalTxt(String(cuenta.total).replace('.', ',')); setPropio(!propio); }}>
            {propio ? 'Volver a calcular por precio por noche' : 'Escribir el total (por ejemplo, con descuento)'}
          </button>
          {resumen}
          <div className="campo">
            <label htmlFor="ext-medio">Cómo pagó</label>
            <select id="ext-medio" value={medio} onChange={(e) => setMedio(e.target.value)}>
              {medios.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
            </select>
          </div>
        </>
      ) : (
        <>
          <p className="ayuda">Esta reserva no cobra acá (se factura aparte): se suman las noches y no se carga ningún monto.</p>
          {resumen}
        </>
      )}

      <div className="campo">
        <label htmlFor="ext-nota">Nota (opcional)</label>
        <input id="ext-nota" type="text" maxLength={200} autoComplete="off" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. Se queda por el partido" />
      </div>

      {aviso && <p className="ed-error" role="alert">{aviso}</p>}
      <div className="btns modal-pie">
        <button type="button" className="btn" onClick={guardar} disabled={!listo || guardando}>{guardando ? 'Un momento…' : cobra ? 'Extender y registrar el cobro' : 'Extender la estadía'}</button>
        <button type="button" className="btn claro" onClick={onCerrar} disabled={guardando}>Cancelar</button>
      </div>
    </Modal>
  );
}
