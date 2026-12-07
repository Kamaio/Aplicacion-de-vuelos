import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class CreateSoporteDto {
  @IsString()
  @IsNotEmpty({ message: 'El asunto es obligatorio.' })
  @MaxLength(120)
  asunto: string;

  @IsString()
  @IsNotEmpty({ message: 'El contenido es obligatorio.' })
  @MaxLength(2000)
  contenido: string;
}