import { Injectable, ConflictException, BadRequestException, NotFoundException } from '@nestjs/common';
import { CreateCompraReservaDto } from './dto/create-compra-reserva.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, In, QueryRunner } from 'typeorm';
import { CompraReserva } from './entities/compra-reserva.entity';
import { Silla } from '../vuelos/entities/sillas.entity';
import { Historial } from '../billetera/entities/historial.entity';
import { Billetera } from '../billetera/entities/billetera.entity';
import { Pasajero } from './entities/pasajero.entity';
import { Vuelo } from '../vuelos/entities/vuelo.entity';

@Injectable()
export class CompraReservaService {
  constructor(
    @InjectRepository(CompraReserva)
    private readonly compraReservaRepository: Repository<CompraReserva>,

    @InjectRepository(Historial)
    private readonly historialRepository: Repository<Historial>,

    private readonly dataSource: DataSource,
  ) {}

  /**
   * Calcula la fecha límite de pago (fecha_limite_pago o fecha_reserva + 24 horas)
   */
  private obtenerFechaLimiteMs(reserva: CompraReserva): number {
    if (reserva.fecha_limite_pago) {
      const limiteMs = new Date(reserva.fecha_limite_pago).getTime();
      if (!isNaN(limiteMs)) return limiteMs;
    }
    if (reserva.fecha_reserva) {
      const reservaMs = new Date(reserva.fecha_reserva).getTime();
      if (!isNaN(reservaMs)) return reservaMs + 24 * 60 * 60 * 1000;
    }
    return NaN;
  }

  private estaReservaExpirada(reserva: CompraReserva, ahoraMs: number = Date.now()): boolean {
    if (String(reserva.estado || '').toUpperCase() !== 'PENDIENTE') return false;
    const limiteMs = this.obtenerFechaLimiteMs(reserva);
    return !isNaN(limiteMs) && limiteMs <= ahoraMs;
  }

  /**
   * Elimina físicamente las reservas 'Pendiente' expiradas (>24h), elimina sus pasajeros y libera sus sillas
   */
  async limpiarReservasExpiradas(idUsuario?: number): Promise<number[]> {
    const whereClause: any = { estado: 'Pendiente' };
    if (idUsuario) {
      whereClause.id_usuario = idUsuario;
    }

    const pendientes = await this.compraReservaRepository.find({
      where: whereClause,
      relations: { pasajeros: true },
    });

    const ahoraMs = Date.now();
    const expiradas = pendientes.filter((r) => this.estaReservaExpirada(r, ahoraMs));

    if (expiradas.length === 0) return [];

    const idsEliminados: number[] = [];

    for (const reservaExp of expiradas) {
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        const idsSillas = (reservaExp.pasajeros || [])
          .map((p) => p.id_silla)
          .filter((idSilla) => Boolean(idSilla));

        if (idsSillas.length > 0) {
          await queryRunner.manager.update(
            Silla,
            { id_silla: In(idsSillas) },
            { estado: 'Disponible' },
          );
        }

        if (reservaExp.pasajeros && reservaExp.pasajeros.length > 0) {
          await queryRunner.manager.remove(reservaExp.pasajeros);
        }

        await queryRunner.manager.remove(reservaExp);
        await queryRunner.commitTransaction();
        idsEliminados.push(reservaExp.id_compra);
      } catch (err) {
        await queryRunner.rollbackTransaction();
        console.error(`Error al limpiar reserva expirada ${reservaExp.codigo_reserva}:`, err);
      } finally {
        await queryRunner.release();
      }
    }

    return idsEliminados;
  }

  async create(createCompraReservaDto: CreateCompraReservaDto) {
    // Limpiar primero reservas expiradas del usuario para liberar sus sillas si aplica
    await this.limpiarReservasExpiradas(createCompraReservaDto.idUsuario);

    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // 0. Validar que el vuelo exista, siga 'Programado' y no haya pasado su fecha/hora de salida
      const vueloDestino = await queryRunner.manager.findOne(Vuelo, {
        where: { id_vuelo: createCompraReservaDto.idVuelo },
      });

      if (!vueloDestino) {
        throw new NotFoundException('El vuelo seleccionado no existe.');
      }

      const fechaSalidaStr = String(vueloDestino.fecha_vuelo || '').split('T')[0];
      const horaSalidaStr = String(vueloDestino.hora_vuelo || '00:00').slice(0, 5);
      const fechaHoraSalida = new Date(`${fechaSalidaStr}T${horaSalidaStr}:00`);

      if (
        vueloDestino.estado !== 'Programado' ||
        (!isNaN(fechaHoraSalida.getTime()) && fechaHoraSalida <= new Date())
      ) {
        if (vueloDestino.estado === 'Programado') {
          vueloDestino.estado = 'Realizado';
          await queryRunner.manager.save(vueloDestino);
        }
        throw new BadRequestException(
          'No es posible reservar o comprar tiquetes para un vuelo que ya fue realizado o cancelado.',
        );
      }

      // 1. Buscar dentro de la transacción si el usuario ya tiene un registro en este vuelo
      const reservaExistente = await queryRunner.manager.findOne(CompraReserva, {
        where: {
          id_vuelo: createCompraReservaDto.idVuelo,
          id_usuario: createCompraReservaDto.idUsuario,
        },
        relations: { pasajeros: true },
      });

      // CASO A: YA EXISTE UNA RESERVA/COMPRA
      if (reservaExistente) {
        if (
          reservaExistente.estado === 'Pagado' ||
          (reservaExistente.estado === 'Pendiente' &&
            createCompraReservaDto.estado === 'Pendiente')
        ) {
          throw new ConflictException(
            `Este usuario ya tiene una reserva o compra para este vuelo. Reserva existente: ${reservaExistente.estado}, Reserva nueva: ${createCompraReservaDto.estado}`,
          );
        }

        // PASAR DE 'Pendiente' A 'Pagado'
        if (
          reservaExistente.estado === 'Pendiente' &&
          createCompraReservaDto.estado === 'Pagado'
        ) {
          if (this.estaReservaExpirada(reservaExistente)) {
            throw new BadRequestException(
              `La reserva ${reservaExistente.codigo_reserva} superó las 24 horas y expiró automáticamente.`,
            );
          }

          reservaExistente.estado = 'Pagado';
          reservaExistente.fecha_pago =
            createCompraReservaDto.fechaPago ?? new Date();
          reservaExistente.metodo_pago = createCompraReservaDto.metodoPago;
          reservaExistente.monto_total = createCompraReservaDto.montoTotal;

          const reservaActualizada =
            await queryRunner.manager.save(reservaExistente);

          await this.procesarPagoBilletera(queryRunner, reservaActualizada);

          await queryRunner.commitTransaction();

          return {
            message: 'Reserva pagada exitosamente',
            vuelo: this.mapReserva(reservaActualizada),
          };
        }
      }

      // CASO B: NO EXISTE RESERVA (Creación desde cero)
      const cantidadPasajeros = createCompraReservaDto.pasajeros.length;

      const totalSillasVuelo = await queryRunner.manager.count(Silla, {
        where: { id_vuelo: createCompraReservaDto.idVuelo },
      });
      const limitePrimeraClase = totalSillasVuelo > 150 ? 50 : 25;

      const esPrimeraClase = createCompraReservaDto.clase
        ?.toUpperCase()
        .includes('PRIMERA');

      const todasLasDisponibles = await queryRunner.manager.find(Silla, {
        where: {
          id_vuelo: createCompraReservaDto.idVuelo,
          estado: 'Disponible',
        },
      });

      const sillasDisponibles = todasLasDisponibles.filter((silla) => {
        const numeroSilla = this.obtenerNumeroCorrelativoSilla(
          silla.numero_silla,
        );
        if (esPrimeraClase) {
          return numeroSilla >= 1 && numeroSilla <= limitePrimeraClase;
        }
        return numeroSilla > limitePrimeraClase;
      });

      if (sillasDisponibles.length < cantidadPasajeros) {
        const nombreClase = esPrimeraClase ? 'Primera Clase' : 'Económica';
        throw new BadRequestException(
          `No hay suficientes sillas disponibles en ${nombreClase}. Solicitadas: ${cantidadPasajeros}, Disponibles: ${sillasDisponibles.length}.`,
        );
      }

      const sillasAleatorias = sillasDisponibles
        .sort(() => Math.random() - 0.5)
        .slice(0, cantidadPasajeros);

      const idsSillasAsignadas = sillasAleatorias.map((silla) => silla.id_silla);

      await queryRunner.manager.update(
        Silla,
        { id_silla: In(idsSillasAsignadas) },
        { estado: 'Reservado' },
      );

      const fechaReservaFinal = createCompraReservaDto.fechaReserva
        ? new Date(createCompraReservaDto.fechaReserva)
        : new Date();

      const fechaLimiteFinal =
        createCompraReservaDto.estado === 'Pendiente'
          ? (createCompraReservaDto.fechaLimitePago ??
            new Date(fechaReservaFinal.getTime() + 24 * 60 * 60 * 1000))
          : null;

      const nuevaReserva = queryRunner.manager.create(CompraReserva, {
        codigo_reserva: createCompraReservaDto.codigoReserva,
        id_usuario: createCompraReservaDto.idUsuario,
        monto_total: createCompraReservaDto.montoTotal,
        estado: createCompraReservaDto.estado,
        metodo_pago: createCompraReservaDto.metodoPago,
        fecha_reserva: fechaReservaFinal,
        fecha_limite_pago: fechaLimiteFinal,
        id_vuelo: createCompraReservaDto.idVuelo,
        fecha_pago:
          createCompraReservaDto.fechaPago ??
          (createCompraReservaDto.estado === 'Pagado' ? new Date() : null),

        pasajeros: createCompraReservaDto.pasajeros.map((pasajeroDto, index) => ({
          nombre: pasajeroDto.nombreCompleto,
          dni: pasajeroDto.documento,
          fecha_nacimiento: pasajeroDto.fechaNacimiento,
          genero: pasajeroDto.genero,
          telefono: pasajeroDto.telefono,
          correo: pasajeroDto.email,
          nombre_contacto: pasajeroDto.nombreContacto,
          telefono_contacto: pasajeroDto.telefonoContacto,
          id_silla: sillasAleatorias[index].id_silla,
          cambios_silla: 0,
          checkin_realizado: false,
        })),
      });

      const reservaGuardada = await queryRunner.manager.save(nuevaReserva);

      if (reservaGuardada.estado === 'Pagado') {
        await this.procesarPagoBilletera(queryRunner, reservaGuardada);
      }

      await queryRunner.commitTransaction();

      return {
        message: 'Reserva creada exitosamente',
        vuelo: this.mapReserva(reservaGuardada),
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async findOne(id: number) {
    // 1. Eliminar automáticamente cualquier reserva pendiente del usuario que haya superado las 24 horas
    await this.limpiarReservasExpiradas(id);

    // 2. Consultar las reservas restantes
    const reservas = await this.compraReservaRepository.find({
      where: { id_usuario: id },
      relations: {
        vuelo: true,
        pasajeros: true,
      },
    });

    const ahora = new Date();
    const reservasVigentes = reservas.filter((reserva) => {
      if (this.estaReservaExpirada(reserva, ahora.getTime())) return false;
      if (!reserva.vuelo) return true;
      if (String(reserva.vuelo.estado).toLowerCase() === 'realizado') return false;

      const fechaRef = String(reserva.vuelo.fecha_llegada || reserva.vuelo.fecha_vuelo || '').split('T')[0];
      const horaRef = String(reserva.vuelo.hora_llegada || reserva.vuelo.hora_vuelo || '00:00').slice(0, 5);
      if (!fechaRef) return true;

      const fechaHoraVuelo = new Date(`${fechaRef}T${horaRef}:00`);
      return isNaN(fechaHoraVuelo.getTime()) || fechaHoraVuelo > ahora;
    });

    const idsSillas = reservasVigentes
      .flatMap((r) => r.pasajeros || [])
      .map((p: any) => p.id_silla)
      .filter((idSilla) => Boolean(idSilla));

    const mapaSillas = new Map<number, Silla>();
    if (idsSillas.length > 0) {
      const sillasEncontradas = await this.dataSource
        .getRepository(Silla)
        .find({
          where: { id_silla: In(idsSillas) },
        });
      sillasEncontradas.forEach((s) => mapaSillas.set(s.id_silla, s));
    }

    return reservasVigentes.map((reserva) => this.mapReserva(reserva, mapaSillas));
  }

  async remove(id: number) {
    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const reserva = await queryRunner.manager.findOne(CompraReserva, {
        where: { id_compra: id },
        relations: { 
          pasajeros: true,
          vuelo: true
        },
      });

      if (!reserva) {
        throw new NotFoundException(`La reserva con ID ${id} no existe.`);
      }

      const pasajerosConCheckin = reserva.pasajeros?.filter(p => p.checkin_realizado);
      if (pasajerosConCheckin && pasajerosConCheckin.length > 0) {
        throw new BadRequestException(
          'No se puede cancelar la reserva porque uno o más pasajeros ya realizaron el check-in.'
        );
      }

      if (reserva.vuelo) {
        const fechaHoraVuelo = new Date(`${reserva.vuelo.fecha_vuelo}T${reserva.vuelo.hora_vuelo}:00`);
        const ahora = new Date();
        
        const diferenciaMs = fechaHoraVuelo.getTime() - ahora.getTime();
        const horasFaltantes = diferenciaMs / (1000 * 60 * 60);

        if (horasFaltantes < 1 && reserva.estado === 'Pagado') {
          throw new BadRequestException(
            'Las compras solo pueden ser canceladas con al menos 1 hora de anticipación al vuelo.'
          );
        }
      }

      const idsSillas = reserva.pasajeros
        ?.map(p => p.id_silla)
        .filter(id => Boolean(id));

      if (idsSillas && idsSillas.length > 0) {
        await queryRunner.manager.update(
          Silla,
          { id_silla: In(idsSillas) },
          { estado: 'Disponible' }
        );
      }

      if (reserva.estado === 'Pagado') {
        const billetera = await queryRunner.manager.findOne(Billetera, {
          where: { id_usuario: reserva.id_usuario },
          lock: { mode: 'pessimistic_write' },
        });

        if (billetera) {
          billetera.saldo += reserva.monto_total;
          await queryRunner.manager.save(billetera);

          const historial = queryRunner.manager.create(Historial, {
            info_historial: `Reembolso por cancelación de reserva ${reserva.codigo_reserva}. Saldo actual: ${billetera.saldo}`,
            fecha_transaccion: new Date(),
            id_billetera: billetera.id_billetera,
            monto: reserva.monto_total,
          });
          await queryRunner.manager.save(historial);
        }
      }

      if (reserva.pasajeros && reserva.pasajeros.length > 0) {
        await queryRunner.manager.remove(reserva.pasajeros);
      }

      await queryRunner.manager.remove(reserva);

      await queryRunner.commitTransaction();

      return { 
        message: reserva.estado === 'Pendiente'
          ? `Reserva con ID ${id} cancelada exitosamente. Las sillas han sido liberadas.`
          : `Compra con ID ${id} cancelada exitosamente. Se ha procesado el reembolso y liberado las sillas.`
      };

    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async actualizarSillaReserva(idReserva: number, idPasajero: number, idNuevaSilla: number) {
    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const pasajero = await queryRunner.manager.findOne(Pasajero, {
        where: { 
          id_pasajero: idPasajero, 
          compraReserva: { id_compra: idReserva } 
        }
      });

      if (!pasajero) {
        throw new NotFoundException('No se encontró el pasajero asociado a esta reserva.');
      }

      if (pasajero.checkin_realizado) {
        throw new BadRequestException('No se puede cambiar la silla porque el pasajero ya realizó el check-in.');
      }

      if (pasajero.cambios_silla === 1) {
        throw new BadRequestException('El pasajero ya utilizó su único cambio de silla permitido.');
      }

      const nuevaSilla = await queryRunner.manager.findOne(Silla, {
        where: { id_silla: idNuevaSilla },
      });

      if (!nuevaSilla) {
        throw new NotFoundException('La nueva silla seleccionada no existe.');
      }

      if (nuevaSilla.estado !== 'Disponible') {
        throw new BadRequestException('La silla seleccionada ya no está disponible.');
      }

      // Validar que la nueva silla sea del mismo vuelo y de la misma clase que la silla actual
      if (pasajero.id_silla) {
        const idSillaActual = Number(pasajero.id_silla);
        const sillaActual = await queryRunner.manager.findOne(Silla, {
          where: { id_silla: idSillaActual },
        });

        if (sillaActual) {
          if (sillaActual.id_vuelo !== nuevaSilla.id_vuelo) {
            throw new BadRequestException('La silla seleccionada no pertenece a este vuelo.');
          }

          const totalSillasVuelo = await queryRunner.manager.count(Silla, {
            where: { id_vuelo: sillaActual.id_vuelo },
          });
          const limitePrimera = totalSillasVuelo > 150 ? 50 : 25;

          const corrActual = this.obtenerNumeroCorrelativoSilla(sillaActual.numero_silla);
          const corrNueva = this.obtenerNumeroCorrelativoSilla(nuevaSilla.numero_silla);

          const actualEsPrimera = corrActual >= 1 && corrActual <= limitePrimera;
          const nuevaEsPrimera = corrNueva >= 1 && corrNueva <= limitePrimera;

          if (actualEsPrimera !== nuevaEsPrimera) {
            throw new BadRequestException(
              actualEsPrimera
                ? 'Este pasajero tiene tiquete de Primera Clase; no puede elegir una silla de Clase Económica.'
                : 'Este pasajero tiene tiquete de Clase Económica; no puede elegir una silla de Primera Clase.'
            );
          }
        }

        await queryRunner.manager.update(
          Silla, 
          { id_silla: idSillaActual }, 
          { estado: 'Disponible' }
        );
      }

      await queryRunner.manager.update(
        Silla, 
        { id_silla: idNuevaSilla }, 
        { estado: 'Reservado' }
      );

      pasajero.id_silla = idNuevaSilla;
      pasajero.cambios_silla = 1; 

      const pasajeroActualizado = await queryRunner.manager.save(pasajero);

      await queryRunner.commitTransaction();

      return {
        message: 'Silla actualizada correctamente.',
        pasajero: pasajeroActualizado
      };

    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  private mapReserva(reserva: CompraReserva, mapaSillas?: Map<number, Silla>) {
    const pasajerosMapeados = (reserva.pasajeros || []).map((p: any) => {
      const sillaObj = mapaSillas?.get(p.id_silla);
      const codigoSilla =
        (sillaObj as any)?.numero_silla ||
        (sillaObj as any)?.numeroSilla ||
        (sillaObj as any)?.codigo ||
        (p.id_silla ? `Silla #${p.id_silla}` : '');

      return {
        idPasajero: p.id_pasajero,
        nombreCompleto: p.nombre,
        documento: p.dni,
        fechaNacimiento: p.fecha_nacimiento,
        genero: p.genero,
        telefono: p.telefono,
        email: p.correo,
        idSilla: p.id_silla,
        sillaActual: codigoSilla,
        cambiosSilla: p.cambios_silla,
        checkinRealizado: p.checkin_realizado,
      };
    });

    return {
      idReserva: reserva.id_compra,
      codigoReserva: reserva.codigo_reserva,
      estado: reserva.estado,
      fechaLimitePago: reserva.fecha_limite_pago,
      fechaReserva: reserva.fecha_reserva,
      fechaPago: reserva.fecha_pago,
      idUsuario: reserva.id_usuario,
      idVuelo: reserva.id_vuelo,
      metodoPago: reserva.metodo_pago,
      montoTotal: reserva.monto_total,
      cantidadPasajeros: pasajerosMapeados.length || 1,
      pasajeros: pasajerosMapeados,
      vuelo: reserva.vuelo || null,
    };
  }

  private async procesarPagoBilletera(
    queryRunner: QueryRunner,
    reserva: CompraReserva,
  ) {
    const billetera = await queryRunner.manager.findOne(Billetera, {
      where: { id_usuario: reserva.id_usuario },
      lock: { mode: 'pessimistic_write' },
    });

    if (!billetera) {
      throw new NotFoundException(
        'No se encontró la billetera del usuario que realiza la compra.',
      );
    }

    if (billetera.saldo < reserva.monto_total) {
      throw new BadRequestException(
        'Saldo insuficiente para realizar la compra.',
      );
    }

    billetera.saldo -= reserva.monto_total;
    await queryRunner.manager.save(billetera);

    const historial = this.historialRepository.create({
      info_historial: `Compra de la reserva ${reserva.codigo_reserva} por ${reserva.monto_total}. Saldo restante: ${billetera.saldo}`,
      fecha_transaccion: new Date(),
      id_billetera: billetera.id_billetera,
      monto: -reserva.monto_total,
    });

    await queryRunner.manager.save(historial);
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
}