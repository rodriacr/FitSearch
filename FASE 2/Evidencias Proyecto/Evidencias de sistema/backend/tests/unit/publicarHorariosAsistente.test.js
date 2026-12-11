// Publicar horarios desde el asistente del profesional (PR #124 y SC-53): el chat solo propone los bloques, ya validados
// con las reglas de la agenda, y se publican una sola vez cuando el profesional toca «Publicar horarios». El acceso a datos
// y el proveedor se simulan.
jest.mock('../../src/models/asistente.model');
jest.mock('../../src/services/aviso.service');
const modelo = require('../../src/models/asistente.model');
const agenda = require('../../src/services/agenda.service');
const proveedor = require('../../src/services/proveedorIa.service');
const avisos = require('../../src/services/aviso.service');
const asistente = require('../../src/services/asistente.service');
const planesAsistente = require('../../src/services/planesAsistente.service');
const publicacion = require('../../src/services/publicarHorariosAsistente.service');
const ErrorHttp = require('../../src/utils/ErrorHttp');

// Viernes 11 de diciembre de 2026, 00:00 en Chile. El 12 es sábado.
const AHORA = new Date('2026-12-11T03:00:00Z');
const PEDIDO = { fecha: '2026-12-12', horaInicio: '10:00', horaFin: '14:00', duracion: 60 };
const TX = { transaccion: true };
const PRINCIPAL = { id: null, nombre: 'Lugar principal' };
const SEMANA = { modalidad: 'presencial', lugares: [PRINCIPAL], horarios: [], bloqueos: [] };
const LUGARES = [PRINCIPAL, { id: 4, nombre: 'Consulta San Antonio' }, { id: 7, nombre: 'Gimnasio Llolleo' }];
const BLOQUES = ['10:00', '11:00', '12:00', '13:00'].map((inicio, i) => ({ horaInicio: inicio, horaFin: ['11:00', '12:00', '13:00', '14:00'][i], ocupado: false }));
const PROPUESTA = { tipo: 'horarios', plan: { ...PEDIDO, ubicacionId: null, lugar: 'Lugar principal', bloques: BLOQUES } };
const usuario = (contenido) => ({ remitente: 'usuario', contenido });
const respuesta = (contenido) => ({ remitente: 'asistente', contenido });
const preparar = (cambios = {}) => publicacion.preparar(17, { ...PEDIDO, ...cambios }, AHORA);

beforeEach(() => {
  jest.restoreAllMocks();
  jest.resetAllMocks();
  modelo.reservarUso.mockResolvedValue(true);
  modelo.usoDelDia.mockResolvedValue(0);
  modelo.enTransaccion.mockImplementation((trabajo) => trabajo(TX));
  modelo.crearConversacion.mockImplementation(async (id, titulo, mensajes) => ({ id: 5, titulo, mensajes: mensajes.map((m, i) => ({ id: 20 + i, ...m })) }));
  jest.spyOn(proveedor, 'responder').mockResolvedValue({ publicacion: PEDIDO });
  jest.spyOn(agenda, 'semana').mockResolvedValue(SEMANA);
});

describe('proponer horarios desde el chat', () => {
  test('propone los bloques con el botón y no publica nada todavía', async () => {
    const guardar = jest.spyOn(agenda, 'guardarSerie');
    const r = await asistente.iniciar(17, 'Publica horarios el 12 de diciembre de 10 a 14, bloques de 60 minutos', AHORA, null, 'profesional');
    const propuesta = r.mensajes.at(-1);
    expect(propuesta.contenido).toBe([
      'Preparé 4 horarios para el sábado 12 de diciembre (2026-12-12), de 10:00 a 14:00, en bloques de 60 minutos, en Lugar principal.',
      'Revísalos abajo y toca «Publicar horarios» para guardarlos. Si algo no calza, dime qué cambiar.',
    ].join('\n'));
    expect(propuesta.planPropuesto).toEqual({ ...PROPUESTA, guardadoEn: null });
    expect(agenda.semana).toHaveBeenCalledWith(17, '2026-12-12', AHORA);
    expect(guardar).not.toHaveBeenCalled();
    expect(avisos.avisarHoraLiberada).not.toHaveBeenCalled();
  });

  test('marca los bloques que chocan con horarios que ya tiene ese día (no los retirados ni los de otro día)', async () => {
    agenda.semana.mockResolvedValue({
      ...SEMANA,
      horarios: [
        { fecha: '2026-12-12', horaInicio: '11:30', horaFin: '12:30' },
        { fecha: '2026-12-12', horaInicio: '10:00', horaFin: '11:00', retirado: true },
        { fecha: '2026-12-13', horaInicio: '13:00', horaFin: '14:00' },
      ],
    });
    const { contenido, planPropuesto } = await preparar();
    expect(planPropuesto.plan.bloques.map((b) => b.ocupado)).toEqual([false, true, true, false]);
    expect(contenido).toMatch(/\n2 chocan con horarios que ya tienes: al publicar se omiten\.\n/);
  });

  test('acepta la duración aunque el modelo la envíe como texto', async () => {
    const { planPropuesto } = await preparar({ duracion: '45' });
    expect(planPropuesto.plan.duracion).toBe(45);
    expect(planPropuesto.plan.bloques.map((b) => b.horaInicio)).toEqual(['10:00', '10:45', '11:30', '12:15', '13:00']);
  });

  test('pregunta lo que falta, sin proponer horarios', async () => {
    const sinDuracion = await preparar({ duracion: undefined });
    expect(sinDuracion.contenido).toBe('Para el sábado 12 de diciembre (2026-12-12), de 10:00 a 14:00, ¿cuánto durará cada atención: 30, 45, 60 o 90 minutos? Aún no publiqué horarios.');
    expect(sinDuracion.planPropuesto).toBeUndefined();
    expect((await publicacion.preparar(17, { duracion: 60 }, AHORA)).contenido).toMatch(/^¿Qué día y entre qué horas quieres publicar\?.*Aún no publiqué horarios\.$/);
  });

  test.each([
    [{ fecha: '2026-02-30' }, /fecha y horas válidas/],
    [{ fecha: '2026-12-10' }, /futuro/],
    [{ horaFin: '22:00' }, /21:00/],
    [{ horaInicio: '15:00' }, /fecha y horas válidas/],
    [{ horaFin: '10:30' }, /no cabe un bloque completo/],
    [{ horaInicio: '08:00', horaFin: '21:00', duracion: 30 }, /hasta 24 bloques/],
  ])('explica por qué no puede: %j', async (cambios, motivo) => {
    const { contenido, planPropuesto } = await preparar(cambios);
    expect(contenido).toMatch(/^No puedo publicar esos horarios\. /);
    expect(contenido).toMatch(motivo);
    expect(planPropuesto).toBeUndefined();
  });

  test('si el día está bloqueado, lo dice sin proponer horarios', async () => {
    agenda.semana.mockResolvedValue({ ...SEMANA, bloqueos: [{ fechaInicio: '2026-12-10', fechaFin: '2026-12-14' }] });
    const { contenido, planPropuesto } = await preparar();
    expect(contenido).toMatch(/Ese día está bloqueado en tu agenda/);
    expect(planPropuesto).toBeUndefined();
  });

  test('si el último mensaje no pide publicar, no prepara nada y explica qué indicar', async () => {
    const r = await asistente.iniciar(17, '¿Cómo publico horarios?', AHORA, null, 'profesional');
    expect(r.mensajes.at(-1).contenido).toMatch(/^Para publicar, indícame el día, las horas y la duración/);
    expect(r.mensajes.at(-1).planPropuesto).toBeNull();
    expect(agenda.semana).not.toHaveBeenCalled();
  });
});

describe('el lugar', () => {
  test('con un solo lugar no pregunta, aunque lo nombre de otra forma', async () => {
    const { planPropuesto } = await preparar({ lugar: 'mi consulta' });
    expect(planPropuesto.plan).toMatchObject({ ubicacionId: null, lugar: 'Lugar principal' });
  });

  test('con atención online no pregunta el lugar', async () => {
    agenda.semana.mockResolvedValue({ ...SEMANA, modalidad: 'online', lugares: [] });
    const { planPropuesto } = await preparar({ lugar: 'Zoom' });
    expect(planPropuesto.plan).toMatchObject({ ubicacionId: null, lugar: 'Online' });
  });

  test.each([
    ['consulta san antonio', 4], ['en el Gimnasio Llolleo', 7], ['Llolleo', 7], ['el lugar principal', null], ['principal', null],
  ])('con varios lugares reconoce «%s»', async (lugar, id) => {
    agenda.semana.mockResolvedValue({ ...SEMANA, lugares: LUGARES });
    expect((await preparar({ lugar })).planPropuesto.plan.ubicacionId).toBe(id);
  });

  test.each([undefined, 'Consulta ajena'])('con varios lugares pregunta cuál si no lo indicó o no calza: %s', async (lugar) => {
    agenda.semana.mockResolvedValue({ ...SEMANA, lugares: LUGARES });
    const { contenido, planPropuesto } = await preparar({ lugar });
    expect(contenido).toBe('¿En qué lugar publicarás estas horas: Lugar principal, Consulta San Antonio o Gimnasio Llolleo? Aún no publiqué horarios.');
    expect(planPropuesto).toBeUndefined();
  });
});

describe('cuándo pide publicar', () => {
  const pide = (...mensajes) => publicacion.solicitaPublicacion(mensajes);

  test.each([
    'Publica horarios el viernes de 10 a 14, de 60 minutos',
    'Publica horas el viernes de 10 a 14, de 60 minutos',
    'Agrega horarios el lunes de 9 a 12 de 60 minutos',
    'Publícame bloques de 45 min el sábado de 9 a 13',
    'No tengo nada el viernes, publica horarios de 10 a 14 de 60 minutos',
    'Publica horarios el viernes de 10 a 14 de 60 minutos, como la semana pasada',
    '¿Puedes publicar horarios el viernes de 10 a 14?',
    'Abre mi agenda el viernes de 10 a 14 con atenciones de 60 minutos',
  ])('sí: %s', (texto) => {
    expect(pide(usuario(texto))).toBe(true);
  });

  test.each(['¿Cómo publico horarios?', 'como agrego horas a mi agenda', 'No publiques horarios', 'Cancela eso', 'no'])('no: %s', (texto) => {
    expect(pide(usuario(texto))).toBe(false);
  });

  test('una pregunta posterior no reabre el pedido', () => {
    expect(pide(
      usuario('Publica horarios el viernes de 10 a 14 de 60 minutos'),
      respuesta('Preparé 4 horarios para el viernes. Revísalos abajo y toca «Publicar horarios» para guardarlos.'),
      usuario('Y si fuera el sábado de 9 a 11, ¿cuántas atenciones de 30 minutos me caben?'),
    )).toBe(false);
  });

  test('responder la pregunta del asistente, corregir la propuesta o decir «hazlo tú» sigue el pedido', () => {
    expect(pide(
      usuario('Publica horarios el viernes de 10 a 14'),
      respuesta('Para el viernes, ¿cuánto durará cada atención: 30, 45, 60 o 90 minutos? Aún no publiqué horarios.'),
      usuario('60 minutos'),
    )).toBe(true);
    expect(pide(
      usuario('Publica horarios el viernes de 10 a 14 de 60 minutos'),
      respuesta('Preparé 4 horarios para el viernes. Revísalos abajo y toca «Publicar horarios» para guardarlos.'),
      usuario('Mejor hasta las 13'),
    )).toBe(true);
    expect(pide(
      usuario('Quiero atender el viernes de 10 a 14 en bloques de 60 minutos'),
      respuesta('Entra a Agenda › Calendario y toca Publicar horarios.'),
      usuario('Hazlo tú'),
    )).toBe(true);
  });

  test('sin haber hablado de horarios, «dale» no pide publicar', () => {
    expect(pide(usuario('¿Qué tengo hoy?'), respuesta('Hoy tienes 2 citas.'), usuario('dale'))).toBe(false);
  });
});

describe('publicar con el botón', () => {
  const PUBLICADOS = { profesionalId: 8, horarios: [{ id: 1, horaInicio: '10:00', horaFin: '11:00' }, { id: 2, horaInicio: '11:00', horaFin: '12:00' }], omitidos: [{ horaInicio: '12:00', horaFin: '13:00' }] };
  const RESULTADO = { publicados: [{ horaInicio: '10:00', horaFin: '11:00' }, { horaInicio: '11:00', horaFin: '12:00' }], omitidos: [{ horaInicio: '12:00', horaFin: '13:00' }] };

  test('publica una sola vez en una transacción, guarda el resultado en la respuesta y avisa después de guardar', async () => {
    const guardada = { id: 21, remitente: 'asistente', contenido: 'Preparé 4 horarios…', planPropuesto: { tipo: 'horarios', plan: { ...PROPUESTA.plan, resultado: RESULTADO } }, planGuardadoEn: AHORA, fecha: AHORA };
    modelo.mensajeDelAsistente.mockResolvedValueOnce({ id: 21, planPropuesto: PROPUESTA }).mockResolvedValueOnce(guardada);
    modelo.reservarGuardadoPlan.mockResolvedValue({ count: 1 });
    modelo.actualizarMensaje.mockResolvedValue({});
    const guardar = jest.spyOn(agenda, 'guardarSerie').mockResolvedValue(PUBLICADOS);
    const r = await asistente.publicarHorariosPropuestos(17, 21, AHORA);
    expect(modelo.mensajeDelAsistente).toHaveBeenCalledWith(21, 17);
    expect(modelo.enTransaccion).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'ReadCommitted' });
    expect(modelo.reservarGuardadoPlan).toHaveBeenCalledWith(21, AHORA, TX);
    expect(guardar).toHaveBeenCalledWith(17, PROPUESTA.plan, AHORA, TX);
    expect(modelo.actualizarMensaje).toHaveBeenCalledWith(21, { planPropuesto: { tipo: 'horarios', plan: { ...PROPUESTA.plan, resultado: RESULTADO } } }, TX);
    expect(avisos.avisarHoraLiberada).toHaveBeenCalledWith(8);
    expect(avisos.avisarHoraLiberada.mock.invocationCallOrder[0]).toBeGreaterThan(modelo.actualizarMensaje.mock.invocationCallOrder[0]);
    expect(r.mensaje.planPropuesto).toEqual({ tipo: 'horarios', plan: { ...PROPUESTA.plan, resultado: RESULTADO }, guardadoEn: AHORA.toISOString() });
  });

  test('un segundo clic responde 409 y no vuelve a publicar', async () => {
    modelo.mensajeDelAsistente.mockResolvedValue({ id: 21, planPropuesto: PROPUESTA });
    modelo.reservarGuardadoPlan.mockResolvedValue({ count: 0 });
    const guardar = jest.spyOn(agenda, 'guardarSerie');
    await expect(asistente.publicarHorariosPropuestos(17, 21, AHORA)).rejects.toMatchObject({ estado: 409, message: 'Ya publicaste estos horarios' });
    expect(guardar).not.toHaveBeenCalled();
    expect(avisos.avisarHoraLiberada).not.toHaveBeenCalled();
  });

  test('si la agenda los rechaza al publicar, el error llega a la pantalla, la transacción se revierte y no se avisa', async () => {
    modelo.mensajeDelAsistente.mockResolvedValue({ id: 21, planPropuesto: PROPUESTA });
    modelo.reservarGuardadoPlan.mockResolvedValue({ count: 1 });
    jest.spyOn(agenda, 'guardarSerie').mockRejectedValue(new ErrorHttp(409, 'Ese día está bloqueado en tu agenda. Quita el bloqueo para publicar horarios'));
    await expect(asistente.publicarHorariosPropuestos(17, 21, AHORA)).rejects.toMatchObject({ estado: 409 });
    expect(modelo.actualizarMensaje).not.toHaveBeenCalled();
    expect(avisos.avisarHoraLiberada).not.toHaveBeenCalled();
  });

  test.each([null, { id: 21, planPropuesto: { tipo: 'plan_macros', plan: {} } }])('solo publica una propuesta de horarios propia: %j', async (encontrado) => {
    modelo.mensajeDelAsistente.mockResolvedValue(encontrado);
    await expect(asistente.publicarHorariosPropuestos(17, 21, AHORA)).rejects.toMatchObject({ estado: 404 });
    expect(modelo.reservarGuardadoPlan).not.toHaveBeenCalled();
  });

  test('«Guardar plan» no confunde una propuesta de horarios con un plan', async () => {
    modelo.mensajeDelAsistente.mockResolvedValue({ id: 21, planPropuesto: PROPUESTA });
    await expect(planesAsistente.guardar(17, 21)).rejects.toMatchObject({ estado: 404 });
    expect(modelo.reservarGuardadoPlan).not.toHaveBeenCalled();
  });
});
