import { Trim } from '@common/decorators/transform.decorators.js';
import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class PasswordLoginDto {
  @ApiProperty({ example: 'ama@example.com' })
  @Trim()
  @IsEmail()
  @MaxLength(255)
  email: string;

  @ApiProperty({ format: 'password', example: 'secret-pass-1' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  password: string;
}
