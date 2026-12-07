import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { CreateSoporteDto } from './dto/create-soporte.dto';
import { ResponderSoporteDto } from './dto/responder-soporte.dto';
import { SoporteService } from './soporte.service';

@UseGuards(AuthGuard('jwt'))
@Controller('soporte')
export class SoporteController {
  constructor(private readonly soporteService: SoporteService) {}

  @Get()
  findAll(@Req() req: any) {
    return this.soporteService.listarSegunRol(req.user);
  }

  @Post()
  create(@Body() dto: CreateSoporteDto, @Req() req: any) {
    const idUsuario = Number(req.user?.id_usuario || req.user?.sub);
    return this.soporteService.crear(dto, idUsuario);
  }

  @Patch(':id/responder')
  responder(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResponderSoporteDto,
    @Req() req: any,
  ) {
    return this.soporteService.responder(id, dto, req.user);
  }
}