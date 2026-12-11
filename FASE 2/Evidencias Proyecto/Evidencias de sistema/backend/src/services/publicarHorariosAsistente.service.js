const agenda = require('./agenda.service');
const { agenda: reglas } = require('../../../shared/reglas.json');

const normalizar = (texto) => String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

function solicitaPublicacion(mensajes) {
  const pedidos = mensajes.filter((m) => m.remitente === 'usuario').map((m) => normalizar(m.contenido));
  const ultimo = pedidos.at(-1) ?? '';
  if (/\b(como|donde)\b|\bno\b[^.!?]*\b(publi\w*|quiero|hagas)|\bcancela/.test(ultimo)) return false;
  return pedidos.some((texto) => !/\b(como|donde)\b/.test(texto) && /\b(publica(?:r|me)?|publiques|crea(?:r|me)?|habilita(?:r|me)?)\b[^.!?]*\bhorarios?\b/.test(texto));
}

async function preparar(usuarioId, pedido, ahora) {
  const { fecha, horaInicio, horaFin, duracion, lugar } = pedido;
  if (!fecha || !horaInicio || !horaFin) return { contenido: '¿Qué día y entre qué horas quieres publicar? Indícame también cuánto durará cada atención: 30, 45, 60 o 90 minutos.' };
  try { agenda.validarHorario({ fecha, horaInicio, horaFin }, ahora); }
  catch (error) {
    if (error.estado === 400) return { contenido: `No publiqué horarios. ${error.message}.` };
    throw error;
  }
  if (!reglas.duraciones.includes(duracion)) return { contenido: `Para el ${fecha}, de ${horaInicio} a ${horaFin}, ¿cuánto durará cada atención: 30, 45, 60 o 90 minutos? Aún no publiqué horarios.` };
  let datos;
  try { datos = await agenda.semana(usuarioId, fecha, ahora); }
  catch (error) {
    if ([403, 404, 409].includes(error.estado)) return { contenido: `No publiqué horarios. ${error.message}.` };
    throw error;
  }
  const lugares = datos.lugares ?? [];
  const elegido = lugar ? lugares.find((l) => normalizar(l.nombre) === normalizar(lugar)) : lugares.length <= 1 ? lugares[0] : null;
  if ((lugares.length > 1 && !elegido) || (lugar && !elegido && !(datos.modalidad === 'online' && normalizar(lugar) === 'online'))) {
    return { contenido: `¿En qué lugar publicarás estas horas? ${lugares.map((l) => l.nombre).join(' o ') || 'Tu atención está configurada online'}. Aún no publiqué horarios.` };
  }
  return { pedido: { fecha, horaInicio, horaFin, duracion, ubicacionId: elegido?.id ?? null } };
}

function textoPublicados({ horarios, omitidos }, pedido) {
  const publicados = horarios.map((h) => `${h.horaInicio}–${h.horaFin}`).join(', ');
  const cruces = omitidos.map((h) => `${h.horaInicio}–${h.horaFin}`).join(', ');
  return [
    horarios.length ? `Publiqué ${horarios.length} ${horarios.length === 1 ? 'horario' : 'horarios'} para el ${pedido.fecha} (hora de Chile): ${publicados}.` : 'No publiqué horarios nuevos.',
    cruces && `Estos bloques ya estaban ocupados o publicados y se omitieron: ${cruces}.`,
    'Puedes revisar el resultado en Agenda › Calendario.',
  ].filter(Boolean).join('\n');
}

module.exports = { preparar, textoPublicados, solicitaPublicacion };
