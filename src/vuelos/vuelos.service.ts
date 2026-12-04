import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { CreateVueloDto } from './dto/create-vuelo.dto';
import { UpdateVueloDto } from './dto/update-vuelo.dto';
import { BusquedaParametrizadaDto } from './dto/busquedaParametrizada.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { Vuelo } from './entities/vuelo.entity';
import { DataSource, Repository } from 'typeorm';
import { Silla } from './entities/sillas.entity';
import { CompraReserva } from '../compra-reserva/entities/compra-reserva.entity';
import { Billetera } from '../billetera/entities/billetera.entity';
import { Historial } from '../billetera/entities/historial.entity';

@Injectable()
export class VuelosService {
  
  constructor(
    @InjectRepository(Vuelo)
    private readonly vueloRepository: Repository<Vuelo>,
    @InjectRepository(Silla)
    private readonly sillaRepository: Repository<Silla>,
    private readonly dataSource: DataSource
  ) {}

  async create(id: number, createVueloDto: CreateVueloDto) {
    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    const internacional = ["Miami (MIA)", "Madrid (MAD)", "Londres (LON)", "Nueva York (NYC)", "Buenos Aires (BUE)"];
    let tipo, capacidad, Llegada;

    if (internacional.includes(createVueloDto.destino)) {
      tipo = "Internacional";
      capacidad = 250;
      Llegada = this.calcularHoraLlegada(createVueloDto.fecha, createVueloDto.horaVuelo, createVueloDto.duracionVuelo, createVueloDto.destino);
    } else {
      tipo = "Nacional"; 
      capacidad = 150;
      Llegada = this.calcularHoraLlegada(createVueloDto.fecha, createVueloDto.horaVuelo, createVueloDto.duracionVuelo, createVueloDto.destino);
    }

    try {
      const nuevoVuelo = queryRunner.manager.create(Vuelo, {
        codigo_vuelo: createVueloDto.codigo,
        tipo_vuelo: tipo,
        origen: createVueloDto.origen,
        destino: createVueloDto.destino,
        fecha_vuelo: createVueloDto.fecha,
        hora_vuelo: createVueloDto.horaVuelo,
        hora_llegada: Llegada.horaLlegada,
        costo_economico: createVueloDto.precioEconomico,
        costo_primera: createVueloDto.precioPrimera,
        capacidad_total: capacidad,
        estado: "Programado",
        id_admin: id,
        reservas_total: 0,
        duracion: createVueloDto.duracionVuelo,
        fecha_llegada: Llegada.fechaLlegada
      });
      const vueloGuardado = await queryRunner.manager.save(nuevoVuelo);

      const sillas = this.generarEstructuraSillas(capacidad);

      const sillasParaInsertar = sillas.map(silla => ({
        ...silla,
        id_vuelo: vueloGuardado.id_vuelo,
      }));

      await queryRunner.manager.insert(Silla, sillasParaInsertar);

      await queryRunner.commitTransaction();

      return {
        message: 'Vuelo creado exitosamente',
        vuelo: this.mapVuelos(vueloGuardado, 0),
      };

    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Devuelve todas las sillas reales de un vuelo desde la tabla 'sillas' ordenadas correlativamente
   */
  async findSillasByVuelo(idVuelo: number) {
  const vuelo = await this.vueloRepository.findOne({ where: { id_vuelo: idVuelo } });
  if (!vuelo) {
    throw new NotFoundException(`Vuelo con id ${idVuelo} no encontrado`);
  }

  // Sincronizar sillas huérfanas de este vuelo que figuren 'Reservado' sin pasajero asociado
  await this.dataSource.query(
    `UPDATE sillas
     SET estado = 'Disponible'
     WHERE id_vuelo = $1
       AND estado = 'Reservado'
       AND id_silla NOT IN (
         SELECT DISTINCT id_silla FROM pasajero WHERE id_silla IS NOT NULL
       )`,
    [idVuelo]
  );

  const sillas = await this.sillaRepository.find({
    where: { id_vuelo: idVuelo },
    order: { id_silla: 'ASC' },
  });

  const limitePrimera = (vuelo.capacidad_total || 150) > 150 ? 50 : 25;

  return sillas.map((s, idx) => {
    const correlativo = this.obtenerNumeroCorrelativoSilla(s.numero_silla) || (idx + 1);
    const claseReal = correlativo <= limitePrimera ? 'Primera' : 'Económica';

    return {
      id_silla: s.id_silla,
      idSilla: s.id_silla,
      id_vuelo: s.id_vuelo,
      idVuelo: s.id_vuelo,
      numero_silla: s.numero_silla,
      numeroSilla: s.numero_silla,
      clase: claseReal,
      estado: s.estado,
    };
  });
}

  private async sincronizarVuelosRealizados(): Promise<void> {
    const vuelosProgramados = await this.vueloRepository.find({
      where: { estado: 'Programado' },
    });

    const ahora = new Date();
    const idsRealizados: number[] = [];

    for (const v of vuelosProgramados) {
      const fechaRef = String(v.fecha_llegada || v.fecha_vuelo || '').split('T')[0];
      const horaRef = String(v.hora_llegada || v.hora_vuelo || '00:00').slice(0, 5);
      if (!fechaRef) continue;

      const fechaHoraVuelo = new Date(`${fechaRef}T${horaRef}:00`);
      if (!isNaN(fechaHoraVuelo.getTime()) && fechaHoraVuelo <= ahora) {
        idsRealizados.push(v.id_vuelo);
      }
    }

    if (idsRealizados.length > 0) {
      await this.vueloRepository
        .createQueryBuilder()
        .update(Vuelo)
        .set({ estado: 'Realizado' })
        .whereInIds(idsRealizados)
        .execute();
    }
  }

  async findAll() {
    await this.sincronizarVuelosRealizados();
    const vuelos = await this.vueloRepository.find();
    const mapaConteos = await this.obtenerMapaConteoReservas();

    return vuelos.map(vuelo =>
      this.mapVuelos(vuelo, mapaConteos.get(vuelo.id_vuelo) ?? vuelo.reservas_total ?? 0)
    );
  }

  async findProgramados() {
    await this.sincronizarVuelosRealizados();
    const vuelosProgramados = await this.vueloRepository.find({
      where: { estado: 'Programado' },
    });
    const mapaConteos = await this.obtenerMapaConteoReservas();

    return vuelosProgramados.map(vuelo =>
      this.mapVuelos(vuelo, mapaConteos.get(vuelo.id_vuelo) ?? vuelo.reservas_total ?? 0)
    );
  }

  async findParametrizada(busquedaParametrizadaDto: BusquedaParametrizadaDto) {
    await this.sincronizarVuelosRealizados();
    const { origen, destino, fecha, precioMaximo } = busquedaParametrizadaDto;

    const query = this.vueloRepository.createQueryBuilder('vuelo').where('vuelo.estado = :estado', { estado: 'Programado' });

    if (origen) {
      query.andWhere('vuelo.origen = :origen', { origen });
    }

    if (destino) {
      query.andWhere('vuelo.destino = :destino', { destino });
    }

    if (fecha) {
      query.andWhere('vuelo.fecha_vuelo = :fecha', { fecha });
    }

    if (precioMaximo) {
      query.andWhere('vuelo.costo_economico <= :precioMaximo', { precioMaximo });
    }

    const vuelosProgramados = await query.getMany();
    const mapaConteos = await this.obtenerMapaConteoReservas();

    return vuelosProgramados.map((vuelo) =>
      this.mapVuelos(vuelo, mapaConteos.get(vuelo.id_vuelo) ?? vuelo.reservas_total ?? 0)
    );
  }

  async findOne(id: number) {
    await this.sincronizarVuelosRealizados();
    const vuelo = await this.vueloRepository.findOne({
      where: { id_vuelo: id }
    });
    if (!vuelo) return null;

    const mapaConteos = await this.obtenerMapaConteoReservas();
    return this.mapVuelos(vuelo, mapaConteos.get(vuelo.id_vuelo) ?? vuelo.reservas_total ?? 0);
  }

  async update(id: number, updateVueloDto: UpdateVueloDto) {
    const vuelo = await this.vueloRepository.findOne({ where: { id_vuelo: id } });

    if (!vuelo) {
      throw new NotFoundException(`Vuelo con id ${id} no encontrado`);
    }

    if (updateVueloDto.fecha !== undefined) vuelo.fecha_vuelo = updateVueloDto.fecha;
    if (updateVueloDto.horaVuelo !== undefined) vuelo.hora_vuelo = updateVueloDto.horaVuelo;
    if (updateVueloDto.precioEconomico !== undefined) vuelo.costo_economico = updateVueloDto.precioEconomico;
    if (updateVueloDto.precioPrimera !== undefined) vuelo.costo_primera = updateVueloDto.precioPrimera;

    const llegada = this.calcularHoraLlegada(vuelo.fecha_vuelo, vuelo.hora_vuelo, vuelo.duracion, vuelo.destino);
    vuelo.fecha_llegada = llegada.fechaLlegada;
    vuelo.hora_llegada = llegada.horaLlegada;

    await this.vueloRepository.save(vuelo);

    const mapaConteos = await this.obtenerMapaConteoReservas();
    return this.mapVuelos(vuelo, mapaConteos.get(vuelo.id_vuelo) ?? vuelo.reservas_total ?? 0);
  }

  async remove(id: number) {
    const queryRunner = this.dataSource.createQueryRunner();
    
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const vuelo = await queryRunner.manager.findOne(Vuelo, { 
        where: { id_vuelo: id } 
      });

      if (!vuelo) {
        throw new NotFoundException(`Vuelo con id ${id} no existe`);
      }

      if (vuelo.estado === 'Realizado') {
        throw new BadRequestException(`No se puede eliminar un vuelo que ya fue realizado`);
      }

      const reservas = await queryRunner.manager.find(CompraReserva, {
        where: { id_vuelo: id },
        relations: { pasajeros: true },
      });

      for (const reserva of reservas) {
        if (reserva.estado === 'Pagado') {
          const billetera = await queryRunner.manager.findOne(Billetera, {
            where: { id_usuario: reserva.id_usuario },
            lock: { mode: 'pessimistic_write' }
          });

          if (billetera) {
            billetera.saldo += reserva.monto_total;
            await queryRunner.manager.save(billetera);

            const historial = queryRunner.manager.create(Historial, {
              info_historial: `Reembolso por cancelación de vuelo ${vuelo.codigo_vuelo} (Código Reserva: ${reserva.codigo_reserva}). Saldo actual: ${billetera.saldo}`,
              fecha_transaccion: new Date(),
              id_billetera: billetera.id_billetera,
              monto: reserva.monto_total,
            });
            await queryRunner.manager.save(historial);
          }
        }
      }

      const pasajerosTotales = reservas.flatMap((r) => r.pasajeros || []);
      if (pasajerosTotales.length > 0) {
        await queryRunner.manager.remove(pasajerosTotales);
      }

      if (reservas.length > 0) {
        await queryRunner.manager.remove(reservas);
      }

      await queryRunner.manager.delete(Silla, { id_vuelo: id });

      vuelo.estado = 'Cancelado';
      vuelo.reservas_total = 0;
      await queryRunner.manager.save(vuelo);

      await queryRunner.commitTransaction();

      return { 
        message: `Vuelo ${vuelo.codigo_vuelo} cancelado. Reservas/Pasajeros eliminados, Sillas borradas y reembolsos aplicados.` 
      };

    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  private async obtenerMapaConteoReservas() {
    const mapa = new Map();
    try {
      const metadata = this.dataSource.entityMetadatas.find(
        (m) => m.name === 'CompraReserva' || m.tableName.includes('compra') || m.tableName.includes('reserva')
      );

      if (!metadata) return mapa;

      const conteos = await this.dataSource
        .createQueryBuilder()
        .select('r.id_vuelo', 'idVuelo')
        .addSelect('COUNT(*)', 'total')
        .from(metadata.tableName, 'r')
        .where("LOWER(r.estado) != 'cancelado'")
        .groupBy('r.id_vuelo')
        .getRawMany();

      conteos.forEach((c) => {
        mapa.set(Number(c.idVuelo), Number(c.total));
      });
      return mapa;
    } catch (error) {
      console.warn('No se pudo calcular el conteo dinámico de reservas:', error);
      return mapa;
    }
  }

  private mapVuelos(vuelo: Vuelo, reservasReales?: number) {
    return {
      idVuelo: vuelo.id_vuelo,
      codigoVuelo: vuelo.codigo_vuelo,
      tipoVuelo: vuelo.tipo_vuelo,
      origen: vuelo.origen,
      destino: vuelo.destino,
      fechaVuelo: vuelo.fecha_vuelo,
      horaVuelo: vuelo.hora_vuelo,
      horaLlegada: vuelo.hora_llegada,
      costoEconomico: vuelo.costo_economico,
      costoPrimera: vuelo.costo_primera,
      capacidadTotal: vuelo.capacidad_total,
      estado: vuelo.estado,
      idAdmin: vuelo.id_admin,
      reservasTotal: reservasReales !== undefined ? reservasReales : vuelo.reservas_total,
      duracion: vuelo.duracion,
      fechaLlegada: vuelo.fecha_llegada,
    };
  }

  calcularHoraLlegada(fechaStr: string, horaVueloStr: string, duracionStr: string, destino: string) {
    const zonasHorarias: Record<string, number> = {
      "Miami (MIA)": 1,
      "Nueva York (NYC)": 1,
      "Buenos Aires (BUE)": 2,
      "Londres (LON)": 6,
      "Madrid (MAD)": 7,
    };

    const salida = new Date(`${fechaStr}T${horaVueloStr}:00`);
    const [horasDur, minsDur] = duracionStr.split(':').map(Number);
    const duracionMinutos = horasDur * 60 + minsDur;
    const diferenciaHoras = zonasHorarias[destino] || 0;
    const diferenciaMinutos = diferenciaHoras * 60;
    const milisegundosTotales = (duracionMinutos + diferenciaMinutos) * 60 * 1000;
    const llegada = new Date(salida.getTime() + milisegundosTotales);

    const fechaLlegada = llegada.toISOString().split('T')[0];
    const horaLlegada = `${String(llegada.getHours()).padStart(2, '0')}:${String(llegada.getMinutes()).padStart(2, '0')}`;

    return {
      fechaLlegada,
      horaLlegada,
    };
  }

  private obtenerNumeroCorrelativoSilla(codigoSilla: string): number {
    const limpio = String(codigoSilla).trim().toUpperCase();
    const match = limpio.match(/^(\d+)([A-F])$/);
    if (match) {
      const fila = parseInt(match[1], 10);
      const letras = ['A', 'B', 'C', 'D', 'E', 'F'];
      const posicionLetra = letras.indexOf(match[2]) + 1;
      return (fila - 1) * 6 + posicionLetra;
    }
    return parseInt(limpio, 10) || 0;
  }

  private generarEstructuraSillas(capacidadTotal: number) {
    const letras = ['A', 'B', 'C', 'D', 'E', 'F'];
    const sillasGeneradas = [];
    const limitePrimeraClase = capacidadTotal > 150 ? 50 : 25;

    let fila = 1;
    let letraIndex = 0;

    for (let i = 0; i < capacidadTotal; i++) {
      const correlativo = i + 1;
      const numeroSilla = `${fila}${letras[letraIndex]}`;
      const clase = correlativo <= limitePrimeraClase ? 'Primera' : 'Económica';

      sillasGeneradas.push({
        numero_silla: numeroSilla,
        clase: clase,
        estado: 'Disponible',
      });

      letraIndex++;
      if (letraIndex >= letras.length) {
        letraIndex = 0;
        fila++;
      }
    }

    return sillasGeneradas;
  }
}