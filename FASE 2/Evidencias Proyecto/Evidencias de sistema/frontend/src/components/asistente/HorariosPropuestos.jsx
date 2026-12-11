import { useState } from 'react';
import { Link } from 'react-router-dom';
import Alerta from '../Alerta.jsx';
import Icono from '../Icono.jsx';
import { fechaLarga } from '../../services/agenda.js';
import { publicarHorariosAsistente } from '../../services/asistente.service.js';
import '../mensajes/PlanesPorChat.css';
import './HorariosPropuestos.css';

const tramo = ({ horaInicio, horaFin }) => `${horaInicio}–${horaFin}`;
const cuantos = (n) => `${n} ${n === 1 ? 'horario' : 'horarios'}`;

// PR #124 y SC-53: horarios que preparó el asistente del profesional. Se publican solo al tocar «Publicar horarios» (una
// sola vez); luego la tarjeta dice cuántos se publicaron, cuáles se omitieron por cruces y enlaza a la agenda. Los que ya
// chocaban con otro horario al proponerlos aparecen tachados.
export default function HorariosPropuestos({ mensajeId, propuesta }) {
  const [actual, setActual] = useState(propuesta);
  const [estado, setEstado] = useState({ ocupado: false, error: '' });
  const { plan, guardadoEn } = actual;
  const { publicados = [], omitidos = [] } = plan.resultado ?? {};

  async function publicar() {
    setEstado({ ocupado: true, error: '' });
    try {
      const { mensaje } = await publicarHorariosAsistente(mensajeId);
      if (mensaje?.planPropuesto) setActual(mensaje.planPropuesto);
      setEstado({ ocupado: false, error: '' });
    } catch (error) {
      setEstado({ ocupado: false, error: error.message });
    }
  }

  return (
    <div className="plan-adjunto horarios-propuestos">
      <div className="plan-adjunto__cabecera">
        <span className="plan-adjunto__icono" aria-hidden="true"><Icono nombre="calendario" tamano={18} /></span>
        <span className="plan-adjunto__titulo">
          <small>{`Horarios de ${plan.duracion} minutos${plan.lugar ? ` · ${plan.lugar}` : ''}`}</small>
          <strong>{`${fechaLarga(plan.fecha)}, de ${plan.horaInicio} a ${plan.horaFin}`}</strong>
        </span>
      </div>
      <ul className="plan-adjunto__macros horarios-propuestos__bloques" aria-label="Bloques propuestos">
        {plan.bloques.map((bloque) => (
          <li key={bloque.horaInicio} className={bloque.ocupado ? 'horarios-propuestos__bloque--ocupado' : undefined}
            title={bloque.ocupado ? 'Ya tienes un horario a esa hora: se omite al publicar' : undefined}>
            {tramo(bloque)}
            {bloque.ocupado && <span className="solo-lector"> (ya tienes un horario a esa hora)</span>}
          </li>
        ))}
      </ul>
      <div className="plan-adjunto__pie">
        {guardadoEn ? (
          <span className="plan-adjunto__guardado" role="status">
            <span><Icono nombre="check" tamano={16} />{publicados.length ? `Publicaste ${cuantos(publicados.length)}` : 'No se publicaron horarios nuevos'}</span>
            <Link to="/profesional/agenda">Ver en Agenda</Link>
          </span>
        ) : (
          <button type="button" className="boton boton--principal plan-adjunto__guardar" disabled={estado.ocupado} onClick={publicar}>
            {estado.ocupado ? 'Publicando…' : 'Publicar horarios'}
          </button>
        )}
      </div>
      {guardadoEn && omitidos.length > 0 && (
        <p className="plan-adjunto__resumen">{`Se omitieron por cruces con otros horarios: ${omitidos.map(tramo).join(', ')}.`}</p>
      )}
      <Alerta>{estado.error}</Alerta>
    </div>
  );
}
