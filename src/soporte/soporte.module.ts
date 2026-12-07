import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Usuario } from '../usuario/entities/usuario.entity';
import { MensajeSoporte } from './entities/mensaje-soporte.entity';
import { SoporteController } from './soporte.controller';
import { SoporteService } from './soporte.service';

@Module({
  imports: [TypeOrmModule.forFeature([MensajeSoporte, Usuario])],
  controllers: [SoporteController],
  providers: [SoporteService],
})
export class SoporteModule {}