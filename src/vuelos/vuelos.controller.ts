import { Controller, Get, Post, Body, Patch, Param, Delete, Req, UseGuards } from '@nestjs/common';
import { VuelosService } from './vuelos.service';
import { CreateVueloDto } from './dto/create-vuelo.dto';
import { UpdateVueloDto } from './dto/update-vuelo.dto';
import { BusquedaParametrizadaDto } from './dto/busquedaParametrizada.dto';
import { AuthGuard } from '@nestjs/passport';

@Controller('vuelos')
export class VuelosController {
  constructor(private readonly vuelosService: VuelosService) {}

  @UseGuards(AuthGuard('jwt'))
  @Post()
  create(@Body() createVueloDto: CreateVueloDto, @Req() req: any) {
    return this.vuelosService.create(req.user.id_usuario, createVueloDto);
  }

  @Get()
  findAll() {
    return this.vuelosService.findAll();
  }

  @Get('programados')
  findProgramados() {
    return this.vuelosService.findProgramados();
  }

  @Get('busquedaParametrizada')
  findParametrizada(@Body() busquedaParametrizadaDto: BusquedaParametrizadaDto) {
    return this.vuelosService.findParametrizada(busquedaParametrizadaDto);
  }

  @Get(':id/sillas')
  findSillasByVuelo(@Param('id') id: string) {
    return this.vuelosService.findSillasByVuelo(+id);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.vuelosService.findOne(+id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() updateVueloDto: UpdateVueloDto) {
    return this.vuelosService.update(+id, updateVueloDto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.vuelosService.remove(+id);
  }
}