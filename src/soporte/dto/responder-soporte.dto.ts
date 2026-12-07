import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class ResponderSoporteDto {
  @IsString()
  @IsNotEmpty({ message: 'La respuesta no puede estar vacía.' })
  @MaxLength(2000)
  respuesta: string;
}