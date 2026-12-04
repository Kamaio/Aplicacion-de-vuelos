import { Injectable, UnauthorizedException, NotFoundException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Usuario } from '../usuario/entities/usuario.entity';
import * as bcrypt from 'bcrypt';
import * as nodemailer from 'nodemailer';
import { LoginDto } from './dto/login.dto';

interface CodigoRecuperacion {
  codigo: string;
  expiraEn: number;
  idUsuario: number;
}

@Injectable()
export class AuthService {
  private codigosRecuperacion = new Map<string, CodigoRecuperacion>();

  constructor(
    @InjectRepository(Usuario)
    private readonly usuarioRepository: Repository<Usuario>,
    private readonly jwtService: JwtService
  ) {}

  async login(loginDto: LoginDto) {
    const { email, contrasena } = loginDto;

    let usuario = await this.usuarioRepository.findOne({ where: { correo: email, activo: true }, relations: { informacionPerfil: true } });
    if (!usuario) { 
      usuario = await this.usuarioRepository.findOne({ where: { usuario: email, activo: true }, relations: { informacionPerfil: true } });

      if (!usuario) {
        console.error(`Usuario ${email} no encontrado o inactivo.`);
        throw new UnauthorizedException('usuario no existente o usuario eliminado'); 
      }
    }

    const contrasenaValida = await bcrypt.compare(contrasena, usuario.contrasena);
    if (!contrasenaValida) { 
      console.error(`Contraseña incorrecta para el usuario con correo ${email}.`);
      throw new UnauthorizedException('Contraseña incorrecta');
    }

    const payLoad = { sub: usuario.id_usuario, correo: usuario.correo, rol: usuario.rol };

    return {
      access_token: this.jwtService.sign(payLoad),
      usuario: {
        id_usuario: usuario.id_usuario,
        usuario: usuario.usuario,
        email: usuario.correo,
        rol: usuario.rol,
        nombres: usuario.informacionPerfil?.nombres || usuario.usuario,
        suscritoNoticias: Boolean(usuario.suscrito_noticias),
        suscrito_noticias: Boolean(usuario.suscrito_noticias),
      }
    };
  }

  async solicitarRecuperacionClave(correo: string) {
    const correoLimpio = String(correo || '').trim().toLowerCase();
    if (!correoLimpio) {
      throw new BadRequestException('Debes ingresar un correo electrónico.');
    }

    const usuario = await this.usuarioRepository
      .createQueryBuilder('u')
      .leftJoinAndSelect('u.informacionPerfil', 'perfil')
      .where('LOWER(u.correo) = :correo', { correo: correoLimpio })
      .andWhere('u.activo = :activo', { activo: true })
      .getOne();

    if (!usuario) {
      throw new NotFoundException('El correo electrónico ingresado no se encuentra registrado.');
    }

    const codigo = Math.floor(100000 + Math.random() * 900000).toString();
    const expiraEn = Date.now() + 15 * 60 * 1000; // 15 minutos

    this.codigosRecuperacion.set(correoLimpio, {
      codigo,
      expiraEn,
      idUsuario: usuario.id_usuario,
    });

    const nombreUsuario = usuario.informacionPerfil?.nombres || usuario.usuario;
    let previewUrl: string | false = false;

    try {
      const smtpUser = process.env.SMTP_USER;
      const smtpPass = process.env.SMTP_PASS;

      let transporter: nodemailer.Transporter;

      if (smtpUser && smtpPass) {
        transporter = nodemailer.createTransport({
          service: 'gmail',
          auth: { user: smtpUser, pass: smtpPass },
        });
      } else {
        // Cuenta de prueba automática Ethereal si aún no has puesto SMTP_USER / SMTP_PASS en .env
        const testAccount = await nodemailer.createTestAccount();
        transporter = nodemailer.createTransport({
          host: 'smtp.ethereal.email',
          port: 587,
          secure: false,
          auth: { user: testAccount.user, pass: testAccount.pass },
        });
      }

      const info = await transporter.sendMail({
        from: `"Gestión Aérea" <${smtpUser || 'no-reply@gestionaerea.com'}>`,
        to: usuario.correo,
        subject: 'Código de recuperación de contraseña - Gestión Aérea',
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 480px; margin: auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 12px;">
            <h2 style="color: #521E89; margin-top: 0;">Recuperación de Contraseña</h2>
            <p>Hola <strong>${nombreUsuario}</strong>,</p>
            <p>Usa el siguiente código de verificación para restablecer tu contraseña (válido por 15 minutos):</p>
            <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; text-align: center; background: #f5edff; color: #521E89; padding: 14px; border-radius: 8px; margin: 20px 0;">
              ${codigo}
            </div>
            <p style="font-size: 12px; color: #6b7280;">Si no solicitaste este cambio, puedes ignorar este mensaje.</p>
          </div>
        `,
      });

      previewUrl = nodemailer.getTestMessageUrl(info);
      console.log(`[Recuperación Clave] Código para ${usuario.correo}: ${codigo}`);
      if (previewUrl) {
        console.log(`[Recuperación Clave] Vista previa correo Ethereal: ${previewUrl}`);
      }
    } catch (error) {
      console.warn(`[Recuperación Clave] No se pudo enviar SMTP, código generado para ${usuario.correo}: ${codigo}`, error);
    }

    return {
      message: 'Código de verificación enviado al correo registrado.',
      previewUrl: previewUrl || undefined,
    };
  }

  async restablecerClave(correo: string, codigo: string, nuevaContrasena: string) {
    const correoLimpio = String(correo || '').trim().toLowerCase();
    const codigoLimpio = String(codigo || '').trim();
    const claveLimpia = String(nuevaContrasena || '').trim();

    const registro = this.codigosRecuperacion.get(correoLimpio);
    if (!registro) {
      throw new BadRequestException('No hay una solicitud activa para este correo o el código ya fue usado.');
    }

    if (Date.now() > registro.expiraEn) {
      this.codigosRecuperacion.delete(correoLimpio);
      throw new BadRequestException('El código de verificación ha expirado. Solicita uno nuevo.');
    }

    if (registro.codigo !== codigoLimpio) {
      throw new BadRequestException('El código de verificación es incorrecto.');
    }

    const regexPassword = /^(?=.*[a-zA-Z])(?=.*\d).{8,}$/;
    if (!regexPassword.test(claveLimpia)) {
      throw new BadRequestException('La contraseña debe tener mínimo 8 caracteres, al menos 1 letra y 1 número.');
    }

    const usuario = await this.usuarioRepository.findOne({
      where: { id_usuario: registro.idUsuario, activo: true },
    });

    if (!usuario) {
      throw new NotFoundException('Usuario no encontrado.');
    }

    const saltRounds = 10;
    usuario.contrasena = await bcrypt.hash(claveLimpia, saltRounds);
    await this.usuarioRepository.save(usuario);

    this.codigosRecuperacion.delete(correoLimpio);

    return {
      message: 'Contraseña restablecida exitosamente. Ya puedes iniciar sesión.',
    };
  }
}