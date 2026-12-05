import { useEffect, useState } from 'react';
import { recepcionCronologia, textoCodigo } from './checkinApi.js';
import { ESTADOS, REGISTROS, actorTexto, detalleTexto, fechasReserva, momentoTexto } from './cronologia.js';
import Modal from './Modal.jsx';
import { numeroTexto } from './proximas.js';
import { cobroLinea, plata } from './ReservaForm.jsx';

// La CRONOLOGÍA de una reserva: cada cosa que se sabe, por separado (llegada prevista, alta, llegada real de recepción, noche operativa, ingreso real, check-in cargado a mano, cada extensión y cada cobro, cierre administrativo del
// registro, salida efectiva), con fecha y hora de Buenos Aires y quién lo hizo cuando consta. Lo que no consta se dice («sin hora registrada», «quién: sin dato»): no se inventa.
//   clave: la sesión · tipo: 'e' (reserva armada) | 'a' (anotada) · id · onCerrar() · salir(): si la sesión ya no vale
export default function Cronologia({ clave, tipo, id, onCerrar, salir }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let vivo = true;
    recepcionCronologia(clave, tipo, id).then((r) => {
      if (!vivo) return;
      if (!r.ok) { if (r.error === 'clave_incorrecta') { salir?.(); return; } setError(textoCodigo(r.error)); return; }
      setDatos(r);
    }).catch(() => { if (vivo) setError('No se pudo conectar. Revisá tu conexión.'); });
    return () => { vivo = false; };
  }, [clave, tipo, id, salir]);

  const f = datos?.reserva;
  return (
    <Modal titulo={f ? `Cronología · Hab. ${f.habitacion}` : 'Cronología'} onCerrar={onCerrar}>
      {error && <p className="ed-error" role="alert">{error}</p>}
      {!datos && !error && <p className="intro" role="status">Cargando…</p>}
      {f && (
        <>
          <p className="cro-cab">
            {f.numero != null && <b>{numeroTexto(f)}</b>}{f.titular ? ` · ${f.titular}` : ''}
            <span className={`cro-chip estado-${f.estado}`}>{ESTADOS[f.estado] ?? f.estado}</span>
            {f.registro && <span className={`cro-chip registro-${f.registro}`}>{REGISTROS[f.registro]}</span>}
            {f.a_mano > 0 && <span className="cro-chip mano">{f.a_mano === f.con_checkin ? 'Cargado a mano' : `${f.a_mano} cargados a mano`}</span>}
          </p>
          {f.monto != null && <p className="det cro-plata">Cobro original: {cobroLinea({ ...f, medio_pago: f.medio_pago ?? '' }).replace(/ · $/, '')}{f.extensiones > 0 ? ` · ${f.extensiones} ${f.extensiones === 1 ? 'extensión' : 'extensiones'}${Number(f.saldo_extensiones) > 0 ? ' · hay saldo pendiente en una o más monedas' : ''}` : ''}</p>}

          <h3 className="cro-tit">Las fechas, cada una por separado</h3>
          <dl className="cro-fechas">
            {fechasReserva(f).map((x) => (
              <div key={x.titulo}><dt>{x.titulo}</dt><dd>{x.valor}{x.nota && <small>{x.nota}</small>}</dd></div>
            ))}
          </dl>

          <h3 className="cro-tit">Lo que pasó, en orden</h3>
          <ol className="cro-lista">
            {datos.eventos.map((e, i) => (
              <li key={`${e.tipo}-${i}`} className={`cro-ev tipo-${e.tipo}`}>
                <span className="cro-cuando">{momentoTexto(e)}</span>
                <b className="cro-etq">{e.tipo === 'estadia_editar' && e.detalle?.habitacion_anterior && e.detalle?.habitacion_nueva ? 'Se corrigió la habitación' : e.etiqueta}</b>
                {detalleTexto(e).map((l) => <span key={l} className="cro-det">{l}</span>)}
                <span className={`cro-actor${e.actor ? '' : ' sin'}`}>{actorTexto(e)}</span>
              </li>
            ))}
          </ol>
          <p className="ayuda">Las horas son de Buenos Aires. «Sin hora registrada» y «quién: sin dato» quieren decir que la app no guardó ese dato: no se completa a ojo.</p>
        </>
      )}
      <div className="btns modal-pie"><button type="button" className="btn claro" onClick={onCerrar}>Cerrar</button></div>
    </Modal>
  );
}
