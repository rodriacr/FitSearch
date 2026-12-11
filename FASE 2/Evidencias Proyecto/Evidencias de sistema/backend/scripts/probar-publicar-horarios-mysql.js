const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
// SC-53: el asistente del profesional propone horarios y se publican solo con el botón «Publicar horarios», una vez.
// Prueba con la API Express y MySQL reales: crea un profesional y un usuario temporales y los borra al terminar, con sus
// horarios, bloqueos y conversaciones. El proveedor de IA es simulado: no envía mensajes a un servicio externo.
// La evidencia del Plan de Pruebas solo se reescribe con --guardar-evidencia.
const base = path.resolve(__dirname, '..');
const EVIDENCIA = path.resolve(__dirname, '../../../Evidencias de documentación/Plan de Pruebas/Asistente_Publicar_Horarios_MySQL_2026-12-11.json');
const guardarEvidencia = process.argv.includes('--guardar-evidencia');
require(path.join(base, 'node_modules/dotenv')).config({ path: path.join(base, '.env'), quiet: true });
const evidencia = {
  fecha: new Date().toISOString(),
  alcance: 'API Express, servicios y MySQL reales; profesional y usuario temporales propios; proveedor IA simulado; sin modificar cuentas existentes',
  casos: [],
};
const comprobar = (caso, real, esperado) => { assert.deepEqual(real, esperado, caso); evidencia.casos.push({ caso, resultado: real }); };
let db;
const creados = [];

(async () => {
  try {
    process.env.IA_API_KEY = '';
    db = require(path.join(base, 'src/models/prisma'));
    const request = require(path.join(base, 'node_modules/supertest'));
    const jwt = require(path.join(base, 'node_modules/jsonwebtoken'));
    const app = require(path.join(base, 'src/app'));
    const proveedor = require(path.join(base, 'src/services/proveedorIa.service'));
    const { fechaEnChile } = require(path.join(base, 'src/services/asistente.service'));
    const config = require(path.join(base, 'src/config/env'));
    const sello = Date.now();
    async function crear(rol) {
      const u = await db.usuario.create({
        data: {
          nombre: 'Prueba temporal de horarios del asistente',
          correo: `qa-publicar-horarios-${sello}-${creados.length}@example.test`,
          rolConfirmado: true,
          rol: { connect: { nombre: rol } },
          ...(rol === 'profesional' && {
            profesional: { create: { especialidad: 'Nutrición', comuna: 'Santiago', modalidad: 'presencial', ubicacionLat: -33.4, ubicacionLng: -70.6 } },
          }),
        },
        include: { rol: true, profesional: true },
      });
      creados.push(u.id);
      return u;
    }
    const pro = await crear('profesional');
    const persona = await crear('usuario');
    const token = (u) => jwt.sign({ rol: u.rol.nombre, versionSesion: 0 }, config.jwtSecreto, { subject: String(u.id), expiresIn: '10m' });
    const api = (u, metodo, ruta) => request(app)[metodo](`/api${ruta}`).set('Authorization', `Bearer ${token(u)}`);
    const horarios = () => db.disponibilidad.findMany({ where: { profesionalId: pro.profesional.id }, orderBy: { horaInicio: 'asc' } });
    const hhmm = (d) => d.toISOString().slice(11, 16);
    const fecha = fechaEnChile(new Date(Date.now() + 3 * 86400000));
    const otraFecha = fechaEnChile(new Date(Date.now() + 4 * 86400000));
    let pedido = { fecha, horaInicio: '10:00', horaFin: '13:00', duracion: 60 };
    proveedor.responder = async () => ({ publicacion: pedido });

    let res = await api(pro, 'post', '/asistente/conversaciones').send({ mensaje: `Publica horarios el ${fecha} de 10 a 13, de 60 minutos` });
    const conversacion = res.body.conversacion?.id;
    let propuesta = res.body.mensajes?.at(-1);
    comprobar('El chat propone 3 bloques con el botón y no publica nada', {
      estado: res.status, tipo: propuesta?.planPropuesto?.tipo, bloques: propuesta?.planPropuesto?.plan?.bloques?.length, guardadoEn: propuesta?.planPropuesto?.guardadoEn, enAgenda: (await horarios()).length,
    }, { estado: 201, tipo: 'horarios', bloques: 3, guardadoEn: null, enAgenda: 0 });

    comprobar('Una cuenta de usuario no puede publicar la propuesta', (await api(persona, 'post', `/asistente/mensajes/${propuesta.id}/publicar-horarios`)).status, 403);

    const dobles = await Promise.all([1, 2].map(() => api(pro, 'post', `/asistente/mensajes/${propuesta.id}/publicar-horarios`)));
    const guardado = await db.mensaje.findUnique({ where: { id: propuesta.id } });
    comprobar('Dos clics simultáneos publican una sola vez (200 y 409)', {
      estados: dobles.map((r) => r.status).sort(), enAgenda: (await horarios()).map((h) => hhmm(h.horaInicio)),
      reservado: guardado.planGuardadoEn instanceof Date, publicados: guardado.planPropuesto?.plan?.resultado?.publicados?.length,
    }, { estados: [200, 409], enAgenda: ['10:00', '11:00', '12:00'], reservado: true, publicados: 3 });

    pedido = { fecha, horaInicio: '11:00', horaFin: '14:00', duracion: 60 };
    res = await api(pro, 'post', `/asistente/conversaciones/${conversacion}/mensajes`).send({ mensaje: 'Publica también horarios de 11 a 14, de 60 minutos' });
    propuesta = res.body.mensajes?.at(-1);
    comprobar('La nueva propuesta marca los bloques que ya están publicados', propuesta?.planPropuesto?.plan?.bloques?.map((b) => b.ocupado), [true, true, false]);
    res = await api(pro, 'post', `/asistente/mensajes/${propuesta.id}/publicar-horarios`);
    comprobar('Al publicar, los cruces se omiten y el resto se guarda', {
      estado: res.status, publicados: res.body.mensaje?.planPropuesto?.plan?.resultado?.publicados, omitidos: res.body.mensaje?.planPropuesto?.plan?.resultado?.omitidos?.length, enAgenda: (await horarios()).length,
    }, { estado: 200, publicados: [{ horaInicio: '13:00', horaFin: '14:00' }], omitidos: 2, enAgenda: 4 });

    pedido = { fecha: otraFecha, horaInicio: '09:00', horaFin: '11:00', duracion: 60 };
    res = await api(pro, 'post', `/asistente/conversaciones/${conversacion}/mensajes`).send({ mensaje: `Publica horarios el ${otraFecha} de 9 a 11, de 60 minutos` });
    propuesta = res.body.mensajes?.at(-1);
    await db.bloqueoAgenda.create({ data: { profesionalId: pro.profesional.id, fechaInicio: new Date(`${otraFecha}T00:00:00Z`), fechaFin: new Date(`${otraFecha}T00:00:00Z`), motivo: 'Prueba temporal' } });
    res = await api(pro, 'post', `/asistente/mensajes/${propuesta.id}/publicar-horarios`);
    const revertido = await db.mensaje.findUnique({ where: { id: propuesta.id } });
    comprobar('Si el día se bloqueó después de proponer, responde 409 y la transacción se revierte entera', {
      estado: res.status, reservado: revertido.planGuardadoEn, enAgenda: (await horarios()).length,
    }, { estado: 409, reservado: null, enAgenda: 4 });
    evidencia.resultado = 'COMPROBADO';
  } catch (error) {
    evidencia.resultado = 'ERROR';
    evidencia.error = error.code || error.message;
    process.exitCode = 1;
  } finally {
    if (db && creados.length) {
      const profesionales = (await db.profesional.findMany({ where: { usuarioId: { in: creados } }, select: { id: true } })).map((p) => p.id);
      await db.disponibilidad.deleteMany({ where: { profesionalId: { in: profesionales } } });
      await db.bloqueoAgenda.deleteMany({ where: { profesionalId: { in: profesionales } } });
      const { count } = await db.usuario.deleteMany({ where: { id: { in: creados } } });
      evidencia.cuentasTemporalesEliminadas = count === creados.length;
    }
    if (db) await db.$disconnect();
    if (guardarEvidencia) fs.writeFileSync(EVIDENCIA, `${JSON.stringify(evidencia, null, 2)}\n`);
    console.log(JSON.stringify(evidencia, null, 2));
    console.log(guardarEvidencia ? `Evidencia guardada en ${EVIDENCIA}` : 'Evidencia no guardada (usa --guardar-evidencia para reescribirla).');
  }
})();
