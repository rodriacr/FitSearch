jest.mock('../../src/models/asistente.model');
jest.mock('../../src/services/aviso.service');
const modelo = require('../../src/models/asistente.model');
const agenda = require('../../src/services/agenda.service');
const proveedor = require('../../src/services/proveedorIa.service');
const avisos = require('../../src/services/aviso.service');
const asistente = require('../../src/services/asistente.service');
const preparacion = require('../../src/services/publicarHorariosAsistente.service');
const ErrorHttp = require('../../src/utils/ErrorHttp');
const AHORA = new Date('2026-12-11T03:00:00Z');
const PEDIDO = { fecha: '2026-12-12', horaInicio: '10:00', horaFin: '14:00', duracion: 60 };
const TX = {};
const NUEVOS = [{ horaInicio: '10:00', horaFin: '11:00' }, { horaInicio: '11:00', horaFin: '12:00' }];

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  modelo.reservarUso.mockResolvedValue(true);
  modelo.usoDelDia.mockResolvedValue(0);
  modelo.enTransaccion.mockImplementation((trabajo) => trabajo(TX));
  modelo.crearConversacion.mockImplementation(async (id, titulo, mensajes) => ({ id: 5, titulo, mensajes }));
  jest.spyOn(proveedor, 'responder').mockResolvedValue({ publicacion: PEDIDO });
  jest.spyOn(agenda, 'semana').mockResolvedValue({ modalidad: 'online', lugares: [] });
});

test('publica con la cuenta autenticada y confirma solo lo guardado junto con el chat', async () => {
  const guardar = jest.spyOn(agenda, 'guardarSerie').mockResolvedValue({ horarios: NUEVOS, omitidos: [{ horaInicio: '12:00', horaFin: '13:00' }], profesionalId: 8 });
  const r = await asistente.iniciar(17, 'Publica horarios el 12 de diciembre de 10 a 14, bloques de 60 minutos', AHORA, null, 'profesional');
  expect(guardar).toHaveBeenCalledWith(17, { ...PEDIDO, ubicacionId: null }, AHORA, TX);
  expect(modelo.enTransaccion).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'ReadCommitted' });
  expect(r.mensajes.at(-1).contenido).toContain('Publiqué 2 horarios');
  expect(r.mensajes.at(-1).contenido).toContain('10:00–11:00, 11:00–12:00');
  expect(r.mensajes.at(-1).contenido).toContain('12:00–13:00');
  expect(avisos.avisarHoraLiberada).toHaveBeenCalledWith(8);
});

test('pregunta la duración que falta y no crea horarios', async () => {
  jest.spyOn(proveedor, 'responder').mockResolvedValue({ publicacion: { ...PEDIDO, duracion: undefined } });
  const guardar = jest.spyOn(agenda, 'guardarSerie');
  const r = await asistente.iniciar(17, 'Publica horarios el 12 de diciembre de 10 a 14', AHORA, null, 'profesional');
  expect(r.mensajes.at(-1).contenido).toMatch(/cuánto durará cada atención/);
  expect(guardar).not.toHaveBeenCalled();
});

test('pregunta cuál de los lugares propios usar y rechaza nombres inventados', async () => {
  jest.spyOn(agenda, 'semana').mockResolvedValue({ lugares: [{ id: null, nombre: 'Lugar principal' }, { id: 4, nombre: 'Consulta San Antonio' }] });
  expect((await preparacion.preparar(17, PEDIDO, AHORA)).contenido).toMatch(/en qué lugar/i);
  expect((await preparacion.preparar(17, { ...PEDIDO, lugar: 'Consulta ajena' }, AHORA)).pedido).toBeUndefined();
  expect((await preparacion.preparar(17, { ...PEDIDO, lugar: 'consulta san antonio' }, AHORA)).pedido.ubicacionId).toBe(4);
});

test.each([{ fecha: '2026-02-30' }, { fecha: '2026-12-10' }, { horaFin: '22:00' }, { horaInicio: '15:00' }])('no publica una fecha u hora inválida: %j', async (cambio) => {
  expect((await preparacion.preparar(17, { ...PEDIDO, ...cambio }, AHORA)).contenido).toMatch(/No publiqué/);
});

test('si el día está bloqueado, informa el rechazo sin afirmar que publicó', async () => {
  jest.spyOn(agenda, 'guardarSerie').mockRejectedValue(new ErrorHttp(409, 'Ese día está bloqueado'));
  const r = await asistente.iniciar(17, 'Publica horarios', AHORA, null, 'profesional');
  expect(r.mensajes.at(-1).contenido).toBe('No publiqué horarios. Ese día está bloqueado.');
  expect(avisos.avisarHoraLiberada).not.toHaveBeenCalled();
});

test('si falla guardar el chat, no envía avisos y propaga el error para revertir la transacción', async () => {
  jest.spyOn(agenda, 'guardarSerie').mockResolvedValue({ horarios: NUEVOS, omitidos: [], profesionalId: 8 });
  modelo.crearConversacion.mockRejectedValue(new Error('fallo al guardar'));
  await expect(asistente.iniciar(17, 'Publica horarios', AHORA, null, 'profesional')).rejects.toThrow('fallo al guardar');
  expect(avisos.avisarHoraLiberada).not.toHaveBeenCalled();
});


test.each(['¿Cómo publico horarios?', 'No publiques horarios', 'Cancela eso'])('no publica al pedir instrucciones o rechazar la acción: %s', async (texto) => {
  const guardar = jest.spyOn(agenda, 'guardarSerie');
  await asistente.iniciar(17, texto, AHORA, null, 'profesional');
  expect(guardar).not.toHaveBeenCalled();
});
