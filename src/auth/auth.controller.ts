import { Controller, Post, Body } from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';

@Controller('login')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post()
  login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  @Post('recuperar-clave')
  recuperarClave(@Body('correo') correo: string) {
    return this.authService.solicitarRecuperacionClave(correo);
  }

  @Post('restablecer-clave')
  restablecerClave(
    @Body('correo') correo: string,
    @Body('codigo') codigo: string,
    @Body('nuevaContrasena') nuevaContrasena: string,
  ) {
    return this.authService.restablecerClave(correo, codigo, nuevaContrasena);
  }
}