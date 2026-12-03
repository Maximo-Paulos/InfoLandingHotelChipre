import { useState } from 'react';
import Modal from './Modal.jsx';
import { diaTexto } from './cronologia.js';
import { nochesTexto } from './ReservaForm.jsx';
import { numeroTexto } from './proximas.js';

// COMPLETAR LA SALIDA de una reserva vieja (solo el dueño): estas reservas no tienen las noches cargadas, así que no se puede calcular cuándo salen. Si el dueño conoce el dato, lo completa
// —las noches o la fecha de salida, una sola cosa— y queda en el registro de movimientos con su nombre y la hora. No se pisa un dato que ya existe, y no se inventa ninguno.
//   salida: la reserva · onGuardar({ noches } | { salida }) -> { ok, mensaje?, campos? } · onCerrar()
const TEXTO_ERROR = { noches: 'las noches (de 1 a 365)', salida: 'la fecha de salida (después de la llegada y dentro de un año)', solo_uno: 'una sola cosa: las noches o la fecha' };

export default function CompletarSalida({ salida: s, onGuardar, onCerrar }) {
  const [modo, setModo] = useState('salida');
  const [noches, setNoches] = useState('');
  const [fecha, setFecha] = useState('');
  const [aviso, setAviso] = useState('');
  const [guardando, setGuardando] = useState(false);
  const listo = modo === 'noches' ? Number.isInteger(Number(noches)) && Number(noches) >= 1 && Number(noches) <= 365 && noches !== '' : fecha !== '';

  const guardar = async () => {
    if (!listo || guardando) return;
    setGuardando(true);
    setAviso('');
    try {
      const res = await onGuardar(modo === 'noches' ? { noches: Number(noches) } : { salida: fecha });
      if (!res.ok) setAviso(res.campos?.length ? `Revisá ${res.campos.map((c) => TEXTO_ERROR[c] ?? c).join(', ')}.` : res.mensaje || 'No se pudo guardar.');
    } catch {
      setAviso('No se pudo conectar. Revisá tu conexión e intentá de nuevo.');
    } finally {
      setGuardando(false);
    }
  };

  return (
    <Modal titulo={`Completar la salida · Hab. ${s.habitacion}`} onCerrar={onCerrar}>
      <p className="ext-reserva"><b>{s.numero != null ? numeroTexto(s) : 'Reserva'}</b>{s.titular ? ` · ${s.titular}` : ''} · llegada (por el alta) {diaTexto(s.llegada)} · {s.noches == null ? 'sin noches cargadas' : nochesTexto(s.noches)}</p>
      <p className="ayuda">Es una reserva vieja: no se sabe cuándo sale. Completá <b>solo el dato que conozcas</b>; después se puede extender. Queda registrado con tu nombre y la hora.</p>
      <fieldset className="hist-filtros">
        <legend>¿Qué dato conocés?</legend>
        <label className="hist-estado"><input type="radio" name="comp-modo" checked={modo === 'salida'} onChange={() => setModo('salida')} />La fecha de salida</label>
        <label className="hist-estado"><input type="radio" name="comp-modo" checked={modo === 'noches'} onChange={() => setModo('noches')} />Las noches que se quedaban</label>
      </fieldset>
      {modo === 'salida' ? (
        <div className="campo"><label htmlFor="comp-fecha">Fecha de salida</label><input id="comp-fecha" type="date" value={fecha} min={s.llegada ? String(s.llegada).slice(0, 10) : undefined} onChange={(e) => { setFecha(e.target.value); setAviso(''); }} /></div>
      ) : (
        <div className="campo"><label htmlFor="comp-noches">Noches</label><input id="comp-noches" type="number" inputMode="numeric" min="1" max="365" value={noches} onChange={(e) => { setNoches(e.target.value); setAviso(''); }} /></div>
      )}
      {aviso && <p className="ed-error" role="alert">{aviso}</p>}
      <div className="btns modal-pie">
        <button type="button" className="btn" onClick={guardar} disabled={!listo || guardando}>{guardando ? 'Un momento…' : 'Guardar el dato'}</button>
        <button type="button" className="btn claro" onClick={onCerrar} disabled={guardando}>Cancelar</button>
      </div>
    </Modal>
  );
}
