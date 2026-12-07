import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Usuario } from '../usuario/entities/usuario.entity';
import { CreateSoporteDto } from './dto/create-soporte.dto';
import { ResponderSoporteDto } from './dto/responder-soporte.dto';
import { MensajeSoporte, RespuestaAdminItem } from './entities/mensaje-soporte.entity';

@Injectable()
export class SoporteService {
  constructor(
    @InjectRepository(MensajeSoporte)
    private readonly soporteRepository: Repository<MensajeSoporte>,
    @InjectRepository(Usuario)
    private readonly usuarioRepository: Repository<Usuario>,
  ) {}

  async listarSegunRol(user: any) {
    const rol = String(user?.rol || '').toUpperCase();
    const idUsuario = Number(user?.id_usuario || user?.sub || 0);
    const esAdmin = rol === 'ADMIN' || rol === 'ROOT';

    const mensajes = await this.soporteRepository.find({
      where: esAdmin ? {} : { idUsuario },
      relations: { usuario: { informacionPerfil: true } },
      order: { fechaCreacion: 'DESC' },
    });

    return mensajes.map((m) => this.mapMensaje(m));
  }

  async crear(dto: CreateSoporteDto, idUsuario: number) {
    const usuario = await this.usuarioRepository.findOne({
      where: { id_usuario: idUsuario },
      relations: { informacionPerfil: true },
    });

    if (!usuario) {
      throw new NotFoundException('Usuario no encontrado.');
    }

    const nuevo = this.soporteRepository.create({
      asunto: dto.asunto.trim(),
      contenido: dto.contenido.trim(),
      respuesta: '',
      respuestas: [],
      estado: 'PENDIENTE',
      idUsuario: usuario.id_usuario,
      usuario,
    });

    const guardado = await this.soporteRepository.save(nuevo);
    return this.mapMensaje(guardado);
  }

  async responder(id: number, dto: ResponderSoporteDto, userAdmin: any) {
    const rol = String(userAdmin?.rol || '').toUpperCase();
    if (rol !== 'ADMIN' && rol !== 'ROOT') {
      throw new ForbiddenException('Solo los administradores pueden responder mensajes.');
    }

    const mensaje = await this.soporteRepository.findOne({
      where: { id },
      relations: { usuario: { informacionPerfil: true } },
    });

    if (!mensaje) {
      throw new NotFoundException(`No se encontró el mensaje de soporte #${id}.`);
    }

    const idAdmin = Number(userAdmin?.id_usuario || userAdmin?.sub || 0);
    const admin = idAdmin
      ? await this.usuarioRepository.findOne({
          where: { id_usuario: idAdmin },
          relations: { informacionPerfil: true },
        })
      : null;

    const nombreAdmin = admin
      ? [admin.informacionPerfil?.nombres, admin.informacionPerfil?.apellidos]
          .filter(Boolean)
          .join(' ')
          .trim() || admin.usuario
      : 'Administración';

    const historialPrevio: RespuestaAdminItem[] = Array.isArray(mensaje.respuestas)
      ? [...mensaje.respuestas]
      : [];

    // Respaldo por si existía una respuesta antigua antes de crear la columna 'respuestas'
    if (historialPrevio.length === 0 && mensaje.respuesta?.trim()) {
      historialPrevio.push({
        administradorId: mensaje.administradorId ?? null,
        administradorNombre: mensaje.administradorNombre || 'Administración',
        contenido: mensaje.respuesta.trim(),
        fechaRespuesta: (mensaje.fechaRespuesta || new Date()).toISOString(),
      });
    }

    const ahora = new Date();
    const nuevaEntrada: RespuestaAdminItem = {
      administradorId: idAdmin || null,
      administradorNombre: nombreAdmin,
      contenido: dto.respuesta.trim(),
      fechaRespuesta: ahora.toISOString(),
    };

    historialPrevio.push(nuevaEntrada);

    mensaje.respuestas = historialPrevio;
    mensaje.respuesta = nuevaEntrada.contenido;
    mensaje.estado = 'RESPONDIDO';
    mensaje.administradorId = idAdmin || null;
    mensaje.administradorNombre = nombreAdmin;
    mensaje.fechaRespuesta = ahora;

    const actualizado = await this.soporteRepository.save(mensaje);
    return this.mapMensaje(actualizado);
  }

  private mapMensaje(m: MensajeSoporte) {
    const u = m.usuario;
    const perfil = u?.informacionPerfil;

    const listaRespuestas: RespuestaAdminItem[] =
      Array.isArray(m.respuestas) && m.respuestas.length > 0
        ? m.respuestas
        : m.respuesta?.trim()
          ? [
              {
                administradorId: m.administradorId ?? null,
                administradorNombre: m.administradorNombre || 'Administración',
                contenido: m.respuesta,
                fechaRespuesta: (m.fechaRespuesta || m.fechaCreacion).toISOString(),
              },
            ]
          : [];

    return {
      id: m.id,
      asunto: m.asunto,
      contenido: m.contenido,
      respuesta: m.respuesta || '',
      respuestas: listaRespuestas,
      estado: m.estado,
      fechaCreacion: m.fechaCreacion,
      usuario: u
        ? {
            id_usuario: u.id_usuario,
            usuario: u.usuario,
            nombres: perfil?.nombres || u.usuario,
            apellidos: perfil?.apellidos || '',
          }
        : 'Cliente',
      administradorId: m.administradorId ?? undefined,
      administradorNombre: m.administradorNombre ?? undefined,
      fechaRespuesta: m.fechaRespuesta ?? undefined,
    };
  }
}