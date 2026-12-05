import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import Modal from './Modal.jsx';
import { esMano, faltantes, marcaMano, nombreCompleto } from './mano.js';
import { cobroLinea, detalleTexto, huespedesTexto, plata } from './ReservaForm.jsx';
import { fechaHora, urlDrive } from './util.js';

const fotosDe = (f) => (Array.isArray(f.fotos) ? f.fotos : f.foto_id ? [{ foto_id: f.foto_id, nombre: f.foto_nombre }] : []);
const nombreDe = nombreCompleto;
const ddmm = (iso) => iso.split('-').reverse().slice(0, 2).join('/');

// La lista de huéspedes para el celular: una reserva por bloque y una fila corta por persona. Al tocar una persona se abre su ficha con todo
// (y desde ahí se llama, se escribe, se edita o se ven sus fotos). Es la misma información que la planilla, pero sin tener que deslizar.
// Recibe lo mismo que Planilla; `grupos` ya viene armado (ver agrupar.js).
export default function ListaHuespedes({ grupos, onEditar, onFotos, onEditarReserva, onCorregirHabitacionReserva, puedeCorregirHabitacionReserva, motivoBloqueoHabitacionReserva, onAgregarMano, reservaEditable, reservas, onAsignar, restante, vacio }) {
  const [ficha, setFicha] = useState(null);
  if (!grupos.length) return <p className="planilla-vacia">{vacio}</p>;
  return (
    <>
      <div className="lista-hue">
        {grupos.map((g) => (
          <section key={g.estadia?.id ?? 'sin'} className="rg" aria-label={g.estadia ? `Habitación ${g.estadia.habitacion}` : 'Sin reserva'}>
            <header className="rg-cab">
              {g.estadia ? (
                <>
                  <div className="rg-tit">
                    <b className="rg-hab">Hab. {g.estadia.habitacion}</b>
                    {g.estadia.numero != null && <span className="pp-num">N.º {g.estadia.numero}</span>}
                    <span className="rg-cuenta">{huespedesTexto(g.estadia, g.estadia.con_checkin ?? g.filas.length)}</span>
                  </div>
                  {detalleTexto(g.estadia) && <p className="rg-det">{detalleTexto(g.estadia)}</p>}
                  <p className="rg-plata">{cobroLinea(g.estadia)} · {g.estadia.canal_cobra === false ? 'estadía' : 'cobro'} {ddmm(g.estadia.fecha_cobro)} · cargó {g.estadia.cargado_por}</p>
                  {onEditarReserva && (!reservaEditable || reservaEditable(g.estadia)) && (
                    <button type="button" className="rg-editar" onClick={() => onEditarReserva(g.estadia)} aria-label={`Corregir la reserva de la ${g.estadia.habitacion}`}>
                      <Icon name="lapiz" size={16} sw={1.8} /> Corregir
                    </button>
                  )}
                  {onCorregirHabitacionReserva && <>
                    <button type="button" className="rg-editar" onClick={() => onCorregirHabitacionReserva(g.estadia)} disabled={!puedeCorregirHabitacionReserva?.(g.estadia)} aria-label={`Corregir habitación de la reserva de la ${g.estadia.habitacion}`}>Corregir habitación</button>
                    {!puedeCorregirHabitacionReserva?.(g.estadia) && <p className="muted">{motivoBloqueoHabitacionReserva?.(g.estadia)}</p>}
                  </>}
                  {onAgregarMano && <button type="button" className="rg-editar" onClick={() => onAgregarMano(g.estadia)}>Sumar a mano</button>}
                </>
              ) : (
                <div className="rg-tit"><b className="rg-hab pendiente">Sin reserva</b><span className="rg-cuenta">check-ins de antes</span></div>
              )}
            </header>
            <ul className="rg-gente">
              {g.filas.map((f) => {
                const d = f.datos ?? {};
                return (
                  <li key={f.id}>
                    <button type="button" className="hf" onClick={() => setFicha(f)} aria-label={`Ver a ${nombreDe(f)}`}>
                      <span className="hf-datos">
                        <b>{nombreDe(f)}{esMano(f) && <span className="chip-mano" title="Lo cargó el dueño a mano, no el huésped">{marcaMano(f)}</span>}</b>
                        <small>{[!g.estadia && f.habitacion ? `Hab. ${f.habitacion}` : null, d.nacionalidad, d.anio_nac, fechaHora(f.creado)].filter(Boolean).join(' · ')}</small>
                      </span>
                      <Icon name="adelante" size={20} sw={1.8} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {ficha && (
        <Ficha
          fila={ficha}
          puedeEditar={onEditar && (restante ? (restante(ficha) ?? 1) > 0 : true)}
          onCerrar={() => setFicha(null)}
          onEditar={onEditar && ((f) => { setFicha(null); onEditar(f); })}
          onFotos={onFotos && ((f) => { setFicha(null); onFotos(f); })}
          reservas={onAsignar && (reservas?.length || ficha.estadia_id) ? (reservas ?? []) : null}
          onAsignar={onAsignar && ((f, id) => { setFicha(null); onAsignar(f, id); })}
          onCorregirHabitacion={onCorregirHabitacionReserva && ((f) => { setFicha(null); onCorregirHabitacionReserva(f.estadia); })}
          onEditarReserva={onEditarReserva && ((f) => { setFicha(null); onEditarReserva(f.estadia); })}
          reservaEditable={reservaEditable}
          puedeCorregirHabitacion={puedeCorregirHabitacionReserva && ((f) => puedeCorregirHabitacionReserva(f.estadia))}
          motivoBloqueoHabitacion={motivoBloqueoHabitacionReserva && ((f) => motivoBloqueoHabitacionReserva(f.estadia))}
        />
      )}
    </>
  );
}

function Dato({ etiqueta, children }) {
  if (children == null || children === '') return null;
  return <div className="fi-dato"><dt>{etiqueta}</dt><dd>{children}</dd></div>;
}

// La ficha de una persona (una hoja que sube desde abajo).
function Ficha({ fila, puedeEditar, onCerrar, onEditar, onFotos, reservas, onAsignar, onEditarReserva, reservaEditable, onCorregirHabitacion, puedeCorregirHabitacion, motivoBloqueoHabitacion }) {
  const d = fila.datos ?? {};
  const fotos = fotosDe(fila);
  const tel = d.telefono ? String(d.telefono) : '';
  const wa = tel.replace(/\D/g, '');
  return (
    <Modal titulo={nombreDe(fila)} onCerrar={onCerrar}>
      {esMano(fila) && (
        <p className="ficha-mano" role="note">
          <b>Check-in cargado a mano</b> por {fila.cargado_por || 'el dueño'}: no lo hizo el huésped.
          {faltantes(d).length > 0 && <> Sin dato: {faltantes(d).join(', ')}.</>}
        </p>
      )}
      <dl className="ficha">
        <Dato etiqueta="Habitación">{fila.habitacion ? `Hab. ${fila.habitacion}` : 'Sin asignar'}</Dato>
        {fila.estadia && <Dato etiqueta="Reserva">{detalleTexto(fila.estadia)}</Dato>}
        {fila.estadia && <Dato etiqueta="Cobro de la habitación">{cobroLinea(fila.estadia)}</Dato>}
        {!fila.estadia && fila.medio_pago && <Dato etiqueta="Medio de pago">{fila.medio_pago}</Dato>}
        <Dato etiqueta="Documento">{d.doc_tipo} {d.doc_numero}</Dato>
        <Dato etiqueta="Nacionalidad">{d.nacionalidad}</Dato>
        <Dato etiqueta="Año de nacimiento">{d.anio_nac}</Dato>
        <Dato etiqueta="Localidad">{d.localidad}</Dato>
        <Dato etiqueta="Domicilio">{d.domicilio}</Dato>
        <Dato etiqueta="Email">{d.email && <a href={`mailto:${d.email}`}>{d.email}</a>}</Dato>
        <Dato etiqueta="Teléfono">{tel && (<><a href={`tel:${tel}`}>{tel}</a>{wa && <> · <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer">WhatsApp</a></>}</>)}</Dato>
        <Dato etiqueta="Check-in">{fechaHora(fila.creado)}{esMano(fila) ? ` · cargado a mano por ${fila.cargado_por || 'el dueño'}` : fila.habilitado_por ? ` · habilitó ${fila.habilitado_por}` : ''}</Dato>
        <Dato etiqueta="Fotos del documento">
          {fotos.length ? fotos.map((p, i) => <a key={p.foto_id} className="ver-foto" href={urlDrive(p.foto_id)} target="_blank" rel="noopener noreferrer">Ver {fotos.length > 1 ? i + 1 : 'foto'}</a>) : 'Sin foto'}
        </Dato>
      </dl>
      {reservas && (
        <div className="campo">
          <label htmlFor="ficha-asignar">{fila.estadia_id ? 'Mover a otra reserva' : 'Asignar a una reserva'}</label>
          <select id="ficha-asignar" value="" onChange={(e) => e.target.value && onAsignar(fila, e.target.value === 'ninguna' ? null : Number(e.target.value))}>
            <option value="">Elegí una reserva…</option>
            {fila.estadia_id && <option value="ninguna">Dejar sin reserva</option>}
            {reservas.filter((r) => r.id !== fila.estadia_id).map((r) => <option key={r.id} value={r.id}>Hab. {r.habitacion} · {r.canal_cobra === false ? 'sin cobro' : plata(r.monto, r.moneda)} · {huespedesTexto(r)}</option>)}
          </select>
        </div>
      )}
      {onEditarReserva && fila.estadia && (!reservaEditable || reservaEditable(fila.estadia)) && (
        <div className="ficha-acciones">
          <button type="button" className="btn mini claro" onClick={() => onEditarReserva(fila)}>
            Corregir reserva
          </button>
        </div>
      )}
      {onCorregirHabitacion && fila.estadia && (
        <div className="ficha-acciones">
          <button type="button" className="btn mini claro" onClick={() => onCorregirHabitacion(fila)} disabled={!puedeCorregirHabitacion?.(fila)}>
            Corregir habitación de la reserva
          </button>
          {!puedeCorregirHabitacion?.(fila) && <p className="muted">{motivoBloqueoHabitacion?.(fila)}</p>}
        </div>
      )}
      {(onEditar || onFotos) && (
        <div className="btns modal-pie">
          {onEditar && puedeEditar && <button type="button" className="btn" onClick={() => onEditar(fila)}><Icon name="lapiz" size={18} sw={1.8} /> Editar datos</button>}
          {onFotos && <button type="button" className="btn claro" onClick={() => onFotos(fila)}>{fotos.length ? 'Fotos' : 'Agregar foto'}</button>}
        </div>
      )}
    </Modal>
  );
}
