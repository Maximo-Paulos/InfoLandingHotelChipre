import { useState } from 'react';
import Modal from './Modal.jsx';
import { diaTexto } from './cronologia.js';
import { leerMonto, plata } from './ReservaForm.jsx';

// REGISTRAR UN COBRO de una extensión: una extensión admite varios cobros propios (por ejemplo, una parte en efectivo hoy y el resto por transferencia otro día). Cada cobro lleva su monto, su
// medio de pago, su fecha/hora real y quién lo cobró; el pago original de la reserva no se toca. No se puede cobrar de más.
//   salida: la reserva (con su moneda) · extension: { id, noches, monto, cobrado, saldo, salida_nueva } · medios: [{ id, nombre }]
//   dueno: el dueño puede indicar la fecha y hora REAL del cobro (si fue antes); recepción solo lo registra «ahora»
//   onGuardar({ monto, medioPago, cobradoEn (ISO | null), nota }) -> { ok, mensaje?, campos? } · onCerrar()
const TEXTO_ERROR = { monto: 'el monto', medio_pago: 'el medio de pago', cobrado_en: 'la fecha y hora (no puede ser futura ni de hace más de 400 días)', nota: 'la nota (hasta 200 letras)' };

export default function CobrarExtension({ salida: s, extension: x, medios = [], dueno = false, onGuardar, onCerrar }) {
  const moneda = x.moneda ?? s.moneda;
  const saldo = Number(x.saldo);
  const [monto, setMonto] = useState(String(saldo).replace('.', ','));
  const [medio, setMedio] = useState(() => String(medios.some((m) => m.id === s.medio_pago_id) ? s.medio_pago_id : medios[0]?.id ?? ''));
  const [cuando, setCuando] = useState(''); // «datetime-local» (hora de Buenos Aires); vacío = ahora
  const [nota, setNota] = useState('');
  const [aviso, setAviso] = useState('');
  const [campos, setCampos] = useState([]);
  const [guardando, setGuardando] = useState(false);
  const m = leerMonto(monto);
  const valido = m != null && m > 0 && m <= saldo + 0.005 && medio !== '';

  const guardar = async () => {
    if (!valido || guardando) return;
    setGuardando(true);
    setAviso('');
    setCampos([]);
    try {
      // La hora se escribe como hora de Buenos Aires (UTC-3, sin cambio de horario) y se manda como instante exacto.
      const cobradoEn = dueno && cuando ? new Date(`${cuando}:00-03:00`).toISOString() : null;
      const res = await onGuardar({ monto: m, medioPago: Number(medio), cobradoEn, nota: nota.trim() });
      if (!res.ok) {
        setCampos(res.campos ?? []);
        setAviso(res.campos?.length ? `Revisá ${res.campos.map((c) => TEXTO_ERROR[c] ?? c).join(', ')}.` : res.mensaje || 'No se pudo registrar el cobro.');
      }
    } catch {
      setAviso('No se pudo conectar. Revisá tu conexión e intentá de nuevo.');
    } finally {
      setGuardando(false);
    }
  };

  return (
    <Modal titulo={`Cobrar la extensión · Hab. ${s.habitacion}`} onCerrar={onCerrar}>
      <p className="ext-reserva">
        {x.tipo === 'media_jornada' ? <b>Media jornada hasta las {String(x.salida_hora).slice(0, 5)}</b> : <>Extensión de <b>{x.noches} {Number(x.noches) === 1 ? 'noche' : 'noches'}</b></>} (sale {diaTexto(x.salida_nueva)}): {plata(x.monto, moneda)} · cobrado {plata(x.cobrado, moneda)} · <b>falta cobrar {plata(saldo, moneda)}</b>
      </p>
      <div className={`campo${campos.includes('monto') ? ' error' : ''}`}>
        <label htmlFor="cob-monto">Cuánto se cobra ahora ({moneda})</label>
        <input id="cob-monto" type="text" inputMode="decimal" autoComplete="off" value={monto} onChange={(e) => { setMonto(e.target.value); setAviso(''); setCampos([]); }} />
        <p className="ayuda">{m != null && m > saldo + 0.005 ? `No puede ser más de lo que falta (${plata(saldo, moneda)}).` : m != null && m < saldo ? `Queda un saldo de ${plata(saldo - m, moneda)} para cobrar después.` : 'Se cobra todo lo que falta.'}</p>
      </div>
      <div className={`campo${campos.includes('medio_pago') ? ' error' : ''}`}>
        <label htmlFor="cob-medio">Cómo pagó</label>
        <select id="cob-medio" value={medio} onChange={(e) => setMedio(e.target.value)}>{medios.map((x2) => <option key={x2.id} value={x2.id}>{x2.nombre}</option>)}</select>
      </div>
      {dueno ? (
        <div className={`campo${campos.includes('cobrado_en') ? ' error' : ''}`}>
          <label htmlFor="cob-cuando">Fecha y hora real del cobro (hora de Buenos Aires)</label>
          <input id="cob-cuando" type="datetime-local" value={cuando} onChange={(e) => { setCuando(e.target.value); setAviso(''); setCampos([]); }} />
          <p className="ayuda">Si lo dejás vacío, queda como cobrado ahora. Si se cobró antes (por ejemplo, una transferencia de ayer), poné cuándo: así cuenta en la caja de ese día.</p>
        </div>
      ) : <p className="ayuda">Queda registrado como cobrado <b>ahora</b>. Si se cobró otro día, avisale al dueño.</p>}
      <div className="campo">
        <label htmlFor="cob-nota">Nota (opcional)</label>
        <input id="cob-nota" type="text" maxLength={200} autoComplete="off" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. el resto por transferencia" />
      </div>
      {aviso && <p className="ed-error" role="alert">{aviso}</p>}
      <div className="btns modal-pie">
        <button type="button" className="btn" onClick={guardar} disabled={!valido || guardando}>{guardando ? 'Un momento…' : 'Registrar el cobro'}</button>
        <button type="button" className="btn claro" onClick={onCerrar} disabled={guardando}>Cancelar</button>
      </div>
    </Modal>
  );
}
