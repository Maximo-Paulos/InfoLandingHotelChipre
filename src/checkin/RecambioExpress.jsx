import { useState } from 'react';
import AnotadaForm from './AnotadaForm.jsx';

export default function RecambioExpress({ salida, canales, categorias, onGuardar, onCerrar }) {
  const [motivo, setMotivo] = useState('');
  const [confirmo, setConfirmo] = useState(false);
  return <>
    <section className="inv-aviso" role="note">
      <b>Confirmación del dueño · Hab. {salida.habitacion}</b>
      <p>Al guardar, el sistema registrará la salida real de la reserva anterior y anotará la nueva reserva en la misma habitación, en una sola operación. La nueva reserva quedará pendiente de limpieza: no hará check-in ni entregará un código hasta que limpieza la marque como lista. Si el guardado falla, no se registra la salida.</p>
    </section>
    <label className="campo"><span><input type="checkbox" checked={confirmo} onChange={e=>setConfirmo(e.target.checked)} /> Confirmo que el huésped anterior ya se retiró físicamente.</span></label>
    <label className="campo"><span>Motivo de la confirmación</span><textarea value={motivo} maxLength={300} rows={2} onChange={e=>setMotivo(e.target.value)} placeholder="Ej. Verifiqué que la habitación quedó vacía" /></label>
    <AnotadaForm ingresoInicial={salida.salida} habitacionInicial={salida.habitacion} habitacionFija ingresoFijo
      canales={canales} categorias={categorias} puedeGuardar={confirmo} textoGuardar="Registrar salida y anotar reserva"
      onGuardar={r=>onGuardar({ motivo, reserva:r })} alCancelar={onCerrar} />
  </>;
}
