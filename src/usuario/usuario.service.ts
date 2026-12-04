import { Injectable, NotFoundException } from '@nestjs/common';
import { CreateUsuarioCompletoDto } from './dto/create-usuario.dto';
import { CreateAdminDto } from './dto/createAdmin.dto';
import { UpdateUsuarioDto } from './dto/update-usuario.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { Usuario } from './entities/usuario.entity';
import { DataSource, Repository } from 'typeorm';
import { InformacionPerfil } from './entities/informacionPerfil.entity';
import * as bcrypt from 'bcrypt';
import { Billetera } from '../billetera/entities/billetera.entity';

@Injectable()
export class UsuarioService {

  constructor(
    @InjectRepository(Usuario)
    private readonly usuarioRepository: Repository<Usuario>,

    private readonly dataSource: DataSource 
  ) {}

  async create(createUsuarioCompletoDto: CreateUsuarioCompletoDto) {
    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const saltRounds = 10;
      const contrasenaHasheada = await bcrypt.hash(createUsuarioCompletoDto.password, saltRounds);

      const nuevoUsuario = queryRunner.manager.create(Usuario, {
        usuario: createUsuarioCompletoDto.usuario,
        contrasena: contrasenaHasheada,
        correo: createUsuarioCompletoDto.email,
        rol: createUsuarioCompletoDto.rol,
        activo: true,
        suscrito_noticias: Boolean(createUsuarioCompletoDto.suscritoNoticias),
      });
      const usuarioGuardado = await queryRunner.manager.save(nuevoUsuario);

      const nuevaInformacionPerfil = queryRunner.manager.create(InformacionPerfil, {
        usuario: usuarioGuardado,
        dni: createUsuarioCompletoDto.cc,
        nombres: createUsuarioCompletoDto.nombres,
        apellidos: createUsuarioCompletoDto.apellidos,
        fecha_nacimiento: createUsuarioCompletoDto.fechaNacimiento,
        lugar_nacimiento: createUsuarioCompletoDto.lugarNacimiento,
        direccion_facturacion: createUsuarioCompletoDto.direccionFacturacion,
        genero: createUsuarioCompletoDto.genero,
        foto_url: createUsuarioCompletoDto.imagenUrl
      });
      const informacionGuardada = await queryRunner.manager.save(nuevaInformacionPerfil);

      const nuevaBilletera = queryRunner.manager.create(Billetera, {
        id_usuario: usuarioGuardado.id_usuario,
        saldo: 0,
      });
      const billeteraGuardada = await queryRunner.manager.save(nuevaBilletera);

      await queryRunner.commitTransaction();

      usuarioGuardado.informacionPerfil = informacionGuardada;

      return {
        message: 'Usuario creado exitosamente',
        usuario: this.mapUsuario(usuarioGuardado),
        informacionPerfil: informacionGuardada,
        billetera: billeteraGuardada
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async createAdmin(createAdminDto: CreateAdminDto) {
    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const saltRounds = 10;
      const contrasenaHasheada = await bcrypt.hash(createAdminDto.password, saltRounds);

      const nuevoUsuario = queryRunner.manager.create(Usuario, {
        usuario: createAdminDto.usuario,
        contrasena: contrasenaHasheada,
        correo: createAdminDto.email,
        rol: createAdminDto.rol,
        activo: true,
        suscrito_noticias: false,
      });
      const usuarioGuardado = await queryRunner.manager.save(nuevoUsuario);

      const nuevaInformacionPerfil = queryRunner.manager.create(InformacionPerfil, {
        usuario: usuarioGuardado,
        dni: createAdminDto.cc,
      });
      const informacionGuardada = await queryRunner.manager.save(nuevaInformacionPerfil);

      await queryRunner.commitTransaction();

      usuarioGuardado.informacionPerfil = informacionGuardada;

      return {
        message: 'Usuario creado exitosamente',
        usuario: this.mapUsuario(usuarioGuardado),
        informacionPerfil: informacionGuardada
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async findAll() {
    const usuarios = await this.usuarioRepository.find({
      where: { activo: true }, 
      relations: { informacionPerfil: true }
    });

    return usuarios.map(usuario => this.mapUsuario(usuario));
  }

  async findAdministradores() {
    const administradores = await this.usuarioRepository.find({
      where: { rol: 'ADMIN', activo: true },
      relations: { informacionPerfil: true }
    });

    return administradores.map(usuario => this.mapUsuario(usuario));
  }

  async findOne(id: number) {
    const usuario = await this.usuarioRepository.findOne({
      where: { id_usuario: id, activo: true },
      relations: { informacionPerfil: true }
    });

    if (!usuario) return null;

    const mapeado = this.mapUsuario(usuario);
    const historialPasajero = mapeado.cc
      ? await this.buscarUltimoRegistroPasajero(String(mapeado.cc))
      : null;

    return {
      ...mapeado,
      telefono: historialPasajero?.telefono || '',
      nombreContacto: historialPasajero?.nombreContacto || '',
      telefonoContacto: historialPasajero?.telefonoContacto || ''
    };
  }

  /**
   * Busca datos básicos de un usuario o pasajero previo por su documento (CC / DNI)
   * para autorellenar formularios de reserva/compra.
   */
  async findByDocumento(dni: string) {
    const docLimpio = String(dni || '').trim();
    if (!/^\d{6,12}$/.test(docLimpio)) {
      return null;
    }

    const perfilRepo = this.dataSource.getRepository(InformacionPerfil);
    const perfil = await perfilRepo.findOne({
      where: { dni: Number(docLimpio) as any },
      relations: { usuario: true },
    });

    const historialPasajero = await this.buscarUltimoRegistroPasajero(docLimpio);

    if (perfil && perfil.usuario && perfil.usuario.activo) {
      const fechaNac = perfil.fecha_nacimiento
        ? String(perfil.fecha_nacimiento).split('T')[0]
        : '';

      return {
        encontrado: true,
        origen: 'USUARIO_REGISTRADO',
        cc: perfil.dni,
        nombres: perfil.nombres || '',
        apellidos: perfil.apellidos || '',
        nombreCompleto: `${perfil.nombres || ''} ${perfil.apellidos || ''}`.trim(),
        fechaNacimiento: fechaNac,
        genero: perfil.genero || '',
        email: perfil.usuario.correo || historialPasajero?.email || '',
        telefono: historialPasajero?.telefono || '',
        nombreContacto: historialPasajero?.nombreContacto || '',
        telefonoContacto: historialPasajero?.telefonoContacto || '',
      };
    }

    if (historialPasajero) {
      return {
        encontrado: true,
        origen: 'HISTORIAL_PASAJERO',
        cc: docLimpio,
        nombreCompleto: historialPasajero.nombreCompleto || '',
        fechaNacimiento: historialPasajero.fechaNacimiento || '',
        genero: historialPasajero.genero || '',
        email: historialPasajero.email || '',
        telefono: historialPasajero.telefono || '',
        nombreContacto: historialPasajero.nombreContacto || '',
        telefonoContacto: historialPasajero.telefonoContacto || '',
      };
    }

    return { encontrado: false };
  }

  private async buscarUltimoRegistroPasajero(dni: string) {
    try {
      const metadata = this.dataSource.entityMetadatas.find(
        (m) => m.name === 'Pasajero' || m.tableName === 'pasajero'
      );
      if (!metadata) return null;

      const fila = await this.dataSource
        .createQueryBuilder()
        .select('p.*')
        .from(metadata.tableName, 'p')
        .where('CAST(p.dni AS TEXT) = :dni', { dni })
        .orderBy('p.id_pasajero', 'DESC')
        .getRawOne();

      if (!fila) return null;

      return {
        nombreCompleto: fila.nombre || '',
        fechaNacimiento: fila.fecha_nacimiento ? String(fila.fecha_nacimiento).split('T')[0] : '',
        genero: fila.genero || '',
        telefono: fila.telefono || '',
        email: fila.correo || '',
        nombreContacto: fila.nombre_contacto || '',
        telefonoContacto: fila.telefono_contacto || '',
      };
    } catch {
      return null;
    }
  }

  async update(id: number, updateUsuarioDto: UpdateUsuarioDto) {
    const usuario = await this.usuarioRepository.findOne({
      where: { id_usuario: id, activo: true },
      relations: { informacionPerfil: true }
    });

    if (!usuario) {
      throw new NotFoundException(`Usuario con id ${id} no encontrado`);
    }

    if (updateUsuarioDto.usuario !== undefined) usuario.usuario = updateUsuarioDto.usuario;
    if (updateUsuarioDto.email !== undefined) usuario.correo = updateUsuarioDto.email;
    if (updateUsuarioDto.rol !== undefined) usuario.rol = updateUsuarioDto.rol;
    if (updateUsuarioDto.suscritoNoticias !== undefined) {
      usuario.suscrito_noticias = Boolean(updateUsuarioDto.suscritoNoticias);
    }
    
    if (updateUsuarioDto.password !== undefined && updateUsuarioDto.password.trim() !== '') {
      const saltRounds = 10;
      usuario.contrasena = await bcrypt.hash(updateUsuarioDto.password, saltRounds);
    }

    if (usuario.informacionPerfil) {
      if (updateUsuarioDto.cc !== undefined) usuario.informacionPerfil.dni = updateUsuarioDto.cc;
      if (updateUsuarioDto.nombres !== undefined) usuario.informacionPerfil.nombres = updateUsuarioDto.nombres;
      if (updateUsuarioDto.apellidos !== undefined) usuario.informacionPerfil.apellidos = updateUsuarioDto.apellidos;
      if (updateUsuarioDto.fechaNacimiento !== undefined) {
        usuario.informacionPerfil.fecha_nacimiento = updateUsuarioDto.fechaNacimiento;
      }
      if (updateUsuarioDto.lugarNacimiento !== undefined) {
        usuario.informacionPerfil.lugar_nacimiento = updateUsuarioDto.lugarNacimiento;
      }
      if (updateUsuarioDto.direccionFacturacion !== undefined) {
        usuario.informacionPerfil.direccion_facturacion = updateUsuarioDto.direccionFacturacion;
      }
      if (updateUsuarioDto.genero !== undefined) usuario.informacionPerfil.genero = updateUsuarioDto.genero;
      if (updateUsuarioDto.imagenUrl !== undefined) usuario.informacionPerfil.foto_url = updateUsuarioDto.imagenUrl;
    }

    await this.usuarioRepository.save(usuario);

    return this.mapUsuario(usuario);
  }

  async remove(id: number) {
    const usuario = await this.usuarioRepository.findOne({where: {id_usuario: id, activo: true}});
    if (!usuario) {
      throw new NotFoundException(`Usuario con id ${id} no encontrado`);
    }

    usuario.activo = false;
    await this.usuarioRepository.save(usuario);
    return { message: `Usuario con id ${id} eliminado exitosamente` };
  }

  private mapUsuario(usuario: Usuario) {
    const perfil = usuario.informacionPerfil;

    return {
      id_usuario: usuario.id_usuario,
      usuario: usuario.usuario,
      email: usuario.correo,
      rol: usuario.rol,
      suscritoNoticias: Boolean(usuario.suscrito_noticias),
      suscrito_noticias: Boolean(usuario.suscrito_noticias),
      cc: perfil?.dni,
      nombres: perfil?.nombres,
      apellidos: perfil?.apellidos,
      fechaNacimiento: perfil?.fecha_nacimiento,
      lugarNacimiento: perfil?.lugar_nacimiento,
      direccionFacturacion: perfil?.direccion_facturacion,
      genero: perfil?.genero,
      imagenUrl: perfil?.foto_url
    };
  }
}