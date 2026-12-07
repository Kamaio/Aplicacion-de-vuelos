import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Usuario } from '../../usuario/entities/usuario.entity';

export interface RespuestaAdminItem {
  administradorId: number | null;
  administradorNombre: string;
  contenido: string;
  fechaRespuesta: string;
}

@Entity('mensaje_soporte')
export class MensajeSoporte {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 120 })
  asunto: string;

  @Column({ type: 'text' })
  contenido: string;

  @Column({ type: 'text', default: '' })
  respuesta: string;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  respuestas: RespuestaAdminItem[];

  @Column({ type: 'varchar', length: 20, default: 'PENDIENTE' })
  estado: 'PENDIENTE' | 'RESPONDIDO';

  @CreateDateColumn({ name: 'fecha_creacion', type: 'timestamp' })
  fechaCreacion: Date;

  @Column({ name: 'id_usuario', type: 'int', nullable: true })
  idUsuario: number | null;

  @ManyToOne(() => Usuario, { nullable: true, eager: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'id_usuario' })
  usuario: Usuario | null;

  @Column({ name: 'administrador_id', type: 'int', nullable: true })
  administradorId: number | null;

  @Column({ name: 'administrador_nombre', type: 'varchar', length: 150, nullable: true })
  administradorNombre: string | null;

  @Column({ name: 'fecha_respuesta', type: 'timestamp', nullable: true })
  fechaRespuesta: Date | null;
}