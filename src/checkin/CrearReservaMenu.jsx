import Icon from '../components/Icon.jsx';
import Modal from './Modal.jsx';

// Menú común para iniciar los dos formularios ya existentes; no crea ni guarda por sí mismo.
export default function CrearReservaMenu({ onCerrar, onAnotar, onRapida, rapidaDeshabilitada = false }) {
  return (
    <Modal titulo="Crear reserva" onCerrar={onCerrar}>
      <div className="crear-menu">
        <button type="button" className="crear-opcion" onClick={onAnotar}>
          <span className="crear-opcion-icono"><Icon name="calendario" size={22} sw={1.8} /></span>
          <span><b>Crear reserva con nombre</b><small>Dejarla anotada para una fecha futura.</small></span>
          <Icon name="adelante" size={19} sw={2} />
        </button>
        <button type="button" className="crear-opcion" onClick={onRapida} disabled={rapidaDeshabilitada}>
          <span className="crear-opcion-icono crear-opcion-mas" aria-hidden="true">+</span>
          <span><b>Reserva rápida</b><small>Para una llegada inmediata, sin nombre.</small></span>
          <Icon name="adelante" size={19} sw={2} />
        </button>
        {rapidaDeshabilitada && <p className="sec-ayuda">El check-in digital está apagado. El dueño puede activarlo desde su panel.</p>}
        <button type="button" className="btn claro" onClick={onCerrar}>Cancelar</button>
      </div>
    </Modal>
  );
}
