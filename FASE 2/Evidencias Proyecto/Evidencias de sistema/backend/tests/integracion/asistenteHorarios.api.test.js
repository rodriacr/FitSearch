// Ruta para publicar los horarios que propuso el asistente del profesional (SC-53): solo el profesional la usa, con el id
// de la respuesta. El acceso a datos y la agenda se simulan.
jest.mock('../../src/models/asistente.model');
jest.mock('../../src/services/aviso.service');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../src/app');
const modelo = require('../../src/models/asistente.model');
const agenda = require('../../src/services/agenda.service');

const firmar = (rol) => jwt.sign({ rol }, process.env.JWT_SECRET, { subject: '1', expiresIn: '1h' });
const publicar = (id, rol = 'profesional') => request(app).post(`/api/asistente/mensajes/${id}/publicar-horarios`).set('Authorization', `Bearer ${firmar(rol)}`);
const fecha = new Date('2026-12-11T15:00:00Z');
const plan = { fecha: '2099-12-12', horaInicio: '10:00', horaFin: '11:00', duracion: 60, ubicacionId: null, lugar: 'Lugar principal', bloques: [{ horaInicio: '10:00', horaFin: '11:00', ocupado: false }] };

beforeEach(() => {
  jest.resetAllMocks();
  jest.restoreAllMocks();
  modelo.enTransaccion.mockImplementation((trabajo) => trabajo('tx'));
});

test('el profesional publica la propuesta y recibe la respuesta actualizada', async () => {
  const resultado = { publicados: [{ horaInicio: '10:00', horaFin: '11:00' }], omitidos: [] };
  modelo.mensajeDelAsistente
    .mockResolvedValueOnce({ id: 21, planPropuesto: { tipo: 'horarios', plan } })
    .mockResolvedValueOnce({ id: 21, remitente: 'asistente', contenido: 'Preparé 1 horario…', planPropuesto: { tipo: 'horarios', plan: { ...plan, resultado } }, planGuardadoEn: fecha, fecha });
  modelo.reservarGuardadoPlan.mockResolvedValue({ count: 1 });
  modelo.actualizarMensaje.mockResolvedValue({});
  jest.spyOn(agenda, 'guardarSerie').mockResolvedValue({ profesionalId: 8, horarios: [{ horaInicio: '10:00', horaFin: '11:00' }], omitidos: [] });
  const res = await publicar(21);
  expect(res.status).toBe(200);
  expect(res.body.mensaje).toMatchObject({ id: 21, planPropuesto: { tipo: 'horarios', plan: { resultado }, guardadoEn: fecha.toISOString() } });
  expect(modelo.mensajeDelAsistente).toHaveBeenCalledWith(21, 1);
});

test('una cuenta que no es profesional no puede usarla', async () => {
  expect((await publicar(21, 'usuario')).status).toBe(403);
  expect((await publicar(21, 'administrador')).status).toBe(403);
  expect(modelo.mensajeDelAsistente).not.toHaveBeenCalled();
});

test('rechaza un id inválido y responde 409 si ya se publicó', async () => {
  expect((await publicar('abc')).status).toBe(400);
  modelo.mensajeDelAsistente.mockResolvedValue({ id: 21, planPropuesto: { tipo: 'horarios', plan } });
  modelo.reservarGuardadoPlan.mockResolvedValue({ count: 0 });
  const res = await publicar(21);
  expect(res.status).toBe(409);
  expect(res.body.error).toBe('Ya publicaste estos horarios');
});
