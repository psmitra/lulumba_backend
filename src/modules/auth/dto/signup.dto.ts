import { Trim } from '@common/decorators/transform.decorators.js';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * A new GhanaWorks account (normal user). GhanaWorks has the final say: its
 * field errors come back as `details` with these field names.
 */
export class SignupDto {
  @ApiProperty({ maxLength: 100, example: 'Ama' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName: string;

  @ApiProperty({ maxLength: 100, example: 'Mensah' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName: string;

  @ApiProperty({ example: 'ama@example.com' })
  @Trim()
  @IsEmail()
  @MaxLength(255)
  email: string;

  @ApiProperty({ description: 'Digits only, 6 to 20', example: '233201234567' })
  @Trim()
  @Matches(/^\d{6,20}$/, { message: 'phone must be 6 to 20 digits' })
  phone: string;

  @ApiProperty({ description: 'GhanaWorks country id', example: 1 })
  @Type(() => Number) // text in a multipart body
  @IsInt()
  @Min(1)
  countryId: number;

  @ApiProperty({ format: 'password', minLength: 8 })
  @IsString()
  @MinLength(8)
  @MaxLength(255)
  password: string;
}

/** Swagger only: the same as multipart, with a profile picture. */
export class SignupWithImageDto extends SignupDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    required: false,
    description: 'JPEG or PNG, at least 600x600, at most 10 MB',
  })
  image?: unknown;
}
