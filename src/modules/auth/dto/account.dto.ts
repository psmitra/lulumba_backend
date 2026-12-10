import { Trim } from '@common/decorators/transform.decorators.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type {
  GhanaWorksUser,
  UpdateUserInput,
} from '../ghanaworks/ghanaworks.client.js';

/** The user's GhanaWorks account (personal details kept by GhanaWorks). */
export class AccountResponseDto {
  @ApiProperty({ description: 'GhanaWorks user id', example: '42' })
  id: string;

  @ApiProperty({ nullable: true, type: String, example: 'Ama' })
  firstName: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'Mensah' })
  lastName: string | null;

  @ApiProperty({ example: 'Ama Mensah' })
  name: string;

  @ApiProperty({ nullable: true, type: String, example: 'ama@example.com' })
  email: string | null;

  @ApiProperty({ nullable: true, type: String, example: '233201234567' })
  phone: string | null;

  @ApiProperty({ nullable: true, type: String })
  imageUrl: string | null;

  @ApiProperty({ nullable: true, type: Number, example: 1 })
  countryId: number | null;

  @ApiProperty({ nullable: true, type: Number, example: 12 })
  stateId: number | null;

  @ApiProperty({ nullable: true, type: String, example: '12 Ring Road' })
  streetAddress: string | null;

  @ApiProperty({ nullable: true, type: String, example: '00233' })
  postalCode: string | null;

  static fromGhanaWorks(user: GhanaWorksUser): AccountResponseDto {
    return {
      id: String(user.id),
      firstName: user.first_name ?? null,
      lastName: user.last_name ?? null,
      name: user.name,
      email: user.email ?? null,
      phone: user.phone ?? null,
      imageUrl: user.image_url ?? null,
      countryId: user.country_id ?? null,
      stateId: user.state_id ?? null,
      streetAddress: user.street_address ?? null,
      postalCode: user.postal_code ?? null,
    };
  }
}

/**
 * Send only the fields to change. The picture has its own endpoint
 * (/auth/account/image); email and password are changed on GhanaWorks
 * itself. Changing `countryId` without `stateId` clears the
 * state; a `stateId` must belong to the (new or current) country.
 */
export class UpdateAccountDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName?: string;

  @ApiPropertyOptional({ description: 'Digits only, 6 to 20' })
  @IsOptional()
  @Trim()
  @Matches(/^\d{6,20}$/, { message: 'phone must be 6 to 20 digits' })
  phone?: string;

  @ApiPropertyOptional({ description: 'GhanaWorks country id' })
  @IsOptional()
  @IsInt()
  @Min(1)
  countryId?: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsInt()
  @Min(1)
  stateId?: number | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 255 })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Trim()
  @IsString()
  @MaxLength(255)
  streetAddress?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Digits only',
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Trim()
  @Matches(/^\d{1,20}$/, { message: 'postalCode must be digits' })
  postalCode?: string | null;

  toGhanaWorks(): UpdateUserInput {
    const changes: UpdateUserInput = {};
    if (this.firstName !== undefined) changes.first_name = this.firstName;
    if (this.lastName !== undefined) changes.last_name = this.lastName;
    if (this.phone !== undefined) changes.phone = this.phone;
    if (this.countryId !== undefined) changes.country_id = this.countryId;
    if (this.stateId !== undefined) changes.state_id = this.stateId;
    if (this.streetAddress !== undefined) {
      changes.street_address = this.streetAddress;
    }
    if (this.postalCode !== undefined) changes.postal_code = this.postalCode;
    return changes;
  }
}
