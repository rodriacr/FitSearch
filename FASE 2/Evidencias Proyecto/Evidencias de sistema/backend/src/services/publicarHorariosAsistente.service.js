// Publicar horarios desde el asistente del profesional (PR #124 y SC-53). La respuesta del chat solo propone los bloques,
// ya revisados con las reglas de la agenda (futuros, hasta las 21:00, duración permitida, que quepan, máximo 24, día sin
// bloqueo y lugar propio). Nada se guarda hasta que el profesional toca «Publicar horarios» bajo la respuesta.
const agenda = require('./agenda.service');
const avisos = require('./aviso.service');
const modelo = require('../models/asistente.model');
const ErrorHttp = require('../utils/ErrorHttp');
const { agenda: reglas } = require('../../../shared/reglas.json');

const normalizar = (texto) => String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
const enumerar = (items, y = 'o') => (items.length > 1 ? `${items.slice(0, -1).join(', ')} ${y} ${items.at(-1)}` : items[0] ?? '');
const DURACIONES = enumerar(reglas.duraciones.map(String));
const hhmm = (fecha) => fecha.toISOString().slice(11, 16);
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
function fechaEnPalabras(fecha) {
  const dia = new Date(`${fecha}T00:00:00Z`);
  return `${DIAS[dia.getUTCDay()]} ${dia.getUTCDate()} de ${MESES[dia.getUTCMonth()]} (${fecha})`;
}

// Frases que marcan el estado de la conversación: las preguntas del asistente terminan con AUN_SIN_PUBLICAR y la
// propuesta pide tocar el botón. La respuesta siguiente de la persona continúa ese mismo pedido.
const AUN_SIN_PUBLICAR = 'Aún no publiqué horarios.';
const TOCA_PUBLICAR = 'toca «Publicar horarios»';

// Pedido de publicar: un verbo de publicar, crear o agregar y lo que se publica, en la misma frase.
const PEDIDO = /\b(publica\w*|publiques|agrega\w*|agregues|anade\w*|anadas|abre|abrir|abreme|habilita\w*|crea|crear|creame|crees|sube|subir|subeme)\b[^.!?]*\b(horarios?|horas?|bloques?|atenciones|cupos?|agenda)\b/;
const MENCION = /\b(horarios?|horas?|bloques?|atenciones|cupos?)\b/;
// Solo la negación justo antes del verbo: «No tengo nada el viernes, publica horarios…» sí es un pedido.
const NEGACION = /\bno\s+(me\s+|los\s+|las\s+|lo\s+)?(publi\w*|agregu\w*|anad\w*|crees|crear|abras|habilit\w*|hagas|subas)\b|\bcancela\w*|\bmejor no\b|^\W*no\W*$/;
// «¿Cómo publico horarios?» pide instrucciones, no una publicación.
const INSTRUCCIONES = /(^|¿)\s*(como|donde)\b/;
// «Sí», «dale» o «hazlo tú» después de hablar de horarios.
const DELEGA = /^\W*(si|dale|ok|okay|hazlo|hagalo|publicalos?|publicalas?|adelante|confirmo)\b[^?]{0,30}$/;

// ¿El último mensaje pide publicar? También cuando responde una pregunta del asistente (el día, la duración o el lugar),
// corrige la propuesta («mejor hasta las 13») o dice «hazlo tú» justo después de hablar de horarios. Una pregunta
// posterior («¿y si fuera el sábado?») ya no cuenta como pedido.
function solicitaPublicacion(mensajes) {
  const deUsuario = mensajes.filter((m) => m.remitente === 'usuario').map((m) => normalizar(m.contenido));
  const ultimo = deUsuario.at(-1) ?? '';
  if (NEGACION.test(ultimo) || INSTRUCCIONES.test(ultimo)) return false;
  if (PEDIDO.test(ultimo)) return true;
  const previa = normalizar(mensajes.findLast((m) => m.remitente === 'asistente')?.contenido);
  const sigue = previa.includes(normalizar(AUN_SIN_PUBLICAR)) || DELEGA.test(ultimo)
    || (previa.includes(normalizar(TOCA_PUBLICAR)) && !ultimo.includes('?'));
  return sigue && deUsuario.slice(-4, -1).some((texto) => PEDIDO.test(texto) || MENCION.test(texto));
}

// Un error de la agenda (fecha pasada, bloque que no cabe, día bloqueado…) se explica en el chat; otro error sigue.
function rechazo(error) {
  if (![400, 403, 404, 409].includes(error.estado)) throw error;
  const motivo = /[.!?]$/.test(error.message) ? error.message : `${error.message}.`;
  return { contenido: `No puedo publicar esos horarios. ${motivo}` };
}

// El lugar que nombró: igual a su nombre, «principal» para el lugar principal o una parte del nombre que calce con uno solo.
function buscarLugar(lugares, lugar) {
  const buscado = normalizar(lugar).replace(/^(en\s+)?((el|la|mi)\s+)?/, '');
  if (!buscado) return null;
  const exacto = lugares.find((l) => normalizar(l.nombre) === buscado);
  if (exacto) return exacto;
  if (/\bprincipal\b/.test(buscado)) return lugares.find((l) => l.id === null) ?? null;
  const parecidos = lugares.filter((l) => normalizar(l.nombre).includes(buscado) || buscado.includes(normalizar(l.nombre)));
  return parecidos.length === 1 ? parecidos[0] : null;
}

function textoPropuesta({ fecha, horaInicio, horaFin, duracion, lugar, bloques }) {
  const libres = bloques.filter((b) => !b.ocupado).length;
  const chocan = bloques.length - libres;
  return [
    `Preparé ${bloques.length} ${bloques.length === 1 ? 'horario' : 'horarios'} para el ${fechaEnPalabras(fecha)}, de ${horaInicio} a ${horaFin}, en bloques de ${duracion} minutos${lugar ? `, en ${lugar}` : ''}.`,
    chocan && `${chocan === 1 ? 'Uno choca' : `${chocan} chocan`} con horarios que ya tienes: al publicar se ${chocan === 1 ? 'omite' : 'omiten'}.`,
    `Revísalos abajo y ${TOCA_PUBLICAR} para guardarlos. Si algo no calza, dime qué cambiar.`,
  ].filter(Boolean).join('\n');
}

// Arma la propuesta con los datos que entregó el modelo, o la pregunta o el motivo si falta algo o no se puede.
async function preparar(usuarioId, pedido, ahora) {
  const { fecha, horaInicio, horaFin, lugar } = pedido;
  const duracion = Number(pedido.duracion);
  if (!fecha || !horaInicio || !horaFin) {
    return { contenido: `¿Qué día y entre qué horas quieres publicar? Indícame también cuánto durará cada atención: ${DURACIONES} minutos. ${AUN_SIN_PUBLICAR}` };
  }
  try { agenda.validarHorario({ fecha, horaInicio, horaFin }, ahora); } catch (error) { return rechazo(error); }
  if (!reglas.duraciones.includes(duracion)) {
    return { contenido: `Para el ${fechaEnPalabras(fecha)}, de ${horaInicio} a ${horaFin}, ¿cuánto durará cada atención: ${DURACIONES} minutos? ${AUN_SIN_PUBLICAR}` };
  }
  let bloques;
  let datos;
  try {
    bloques = agenda.bloquesDeSerie({ fecha, horaInicio, horaFin, duracion }, ahora);
    datos = await agenda.semana(usuarioId, fecha, ahora);
  } catch (error) { return rechazo(error); }
  if ((datos.bloqueos ?? []).some((b) => b.fechaInicio <= fecha && fecha <= b.fechaFin)) {
    return { contenido: 'No puedo publicar esos horarios. Ese día está bloqueado en tu agenda: quita el bloqueo en Agenda › Calendario y vuelve a pedírmelo.' };
  }
  // Con un solo lugar (o atención online) no hace falta preguntar; con varios, el que nombró o se le pregunta.
  const lugares = datos.lugares ?? [];
  let elegido = lugares.length === 1 ? lugares[0] : null;
  if (lugares.length > 1) {
    elegido = lugar ? buscarLugar(lugares, lugar) : null;
    if (!elegido) return { contenido: `¿En qué lugar publicarás estas horas: ${enumerar(lugares.map((l) => l.nombre))}? ${AUN_SIN_PUBLICAR}` };
  }
  const existentes = (datos.horarios ?? []).filter((h) => h.fecha === fecha && !h.retirado);
  const plan = {
    fecha,
    horaInicio,
    horaFin,
    duracion,
    ubicacionId: elegido?.id ?? null,
    lugar: elegido?.nombre ?? (datos.modalidad === 'online' ? 'Online' : null),
    bloques: bloques.map((b) => {
      const inicio = hhmm(b.horaInicio);
      const fin = hhmm(b.horaFin);
      return { horaInicio: inicio, horaFin: fin, ocupado: existentes.some((h) => h.horaInicio < fin && inicio < h.horaFin) };
    }),
  };
  return { contenido: textoPropuesta(plan), planPropuesto: { tipo: 'horarios', plan } };
}

// El botón «Publicar horarios»: se publica una sola vez (la reserva del mensaje y los horarios van en la misma
// transacción; si algo falla no queda nada a medias) y el resultado queda guardado en la respuesta. La agenda vuelve a
// validar todo con la hora del clic. El aviso a la lista de espera sale después de guardar.
async function publicar(usuarioId, mensajeId, ahora = new Date()) {
  const mensaje = await modelo.mensajeDelAsistente(mensajeId, usuarioId);
  if (mensaje?.planPropuesto?.tipo !== 'horarios') throw new ErrorHttp(404, 'No encontramos esos horarios en la conversación');
  const { plan } = mensaje.planPropuesto;
  let profesionalId = null;
  await modelo.enTransaccion(async (tx) => {
    const { count } = await modelo.reservarGuardadoPlan(mensaje.id, ahora, tx);
    if (!count) throw new ErrorHttp(409, 'Ya publicaste estos horarios');
    const publicados = await agenda.guardarSerie(usuarioId, plan, ahora, tx);
    profesionalId = publicados.profesionalId ?? null;
    const resultado = {
      publicados: publicados.horarios.map(({ horaInicio, horaFin }) => ({ horaInicio, horaFin })),
      omitidos: publicados.omitidos,
    };
    await modelo.actualizarMensaje(mensaje.id, { planPropuesto: { tipo: 'horarios', plan: { ...plan, resultado } } }, tx);
  }, { isolationLevel: 'ReadCommitted' });
  if (profesionalId) avisos.avisarHoraLiberada(profesionalId);
}

module.exports = { preparar, publicar, solicitaPublicacion, AUN_SIN_PUBLICAR };
