import { useId, useState } from 'react';
import Modal from './Modal.jsx';

const VALIDA = /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,11}$/u;

// Edición deliberadamente estrecha: solo manda la habitación a la RPC dedicada.
export default function CorregirHabitacion({ reserva, onGuardar, onCerrar }) {
  const id = useId();
  const [habitacion, setHabitacion] = useState('');
  const [aviso, setAviso] = useState('');
  const [guardando, setGuardando] = useState(false);

  const enviar = async (e) => {
    e.preventDefault();
    if (guardando) return;
    const nueva = habitacion.replace(/\s+/g, ' ').trim();
    if (!VALIDA.test(nueva)) {
      setAviso('Escribí una habitación válida (hasta 12 letras o números).');
      return;
    }
    setGuardando(true);
    setAviso('');
    try {
      const r = await onGuardar(nueva);
      if (!r.ok) { setAviso(r.mensaje || 'No se pudo guardar.'); return; }
      onCerrar(true);
    } catch {
      setAviso('No se pudo conectar. Revisá tu conexión e intentá de nuevo.');
    } finally {
      setGuardando(false);
    }
  };

  return (
    <Modal titulo="Corregir habitación" onCerrar={() => onCerrar(false)}>
      <form className="reserva-form" onSubmit={enviar} noValidate>
        <p className="aclara">Reserva N.º {reserva.numero ?? 'sin número'} · habitación actual: <b>{reserva.habitacion}</b>.</p>
        <p className="ayuda">Solo se cambiará la habitación. Se conservan esta reserva, sus huéspedes y check-ins, cobros, fechas e historial de extensiones. La disponibilidad se comprueba en el servidor antes de guardar.</p>
        <div className="campo">
          <label htmlFor={id}>Nueva habitación</label>
          <input id={id} value={habitacion} onChange={(e) => setHabitacion(e.target.value)} maxLength={12} placeholder="Ej. 106" autoComplete="off" autoFocus disabled={guardando} />
        </div>
        <p className="ayuda">Si hay una reserva vigente en esa habitación o faltan fechas para confirmar que está libre, el cambio se bloquea y no modifica nada.</p>
        {aviso && <p className="ed-error" role="alert">{aviso}</p>}
        <div className="btns modal-pie">
          <button type="submit" className="btn" disabled={guardando}>{guardando ? 'Verificando…' : 'Guardar habitación'}</button>
          <button type="button" className="btn claro" onClick={() => onCerrar(false)} disabled={guardando}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}
