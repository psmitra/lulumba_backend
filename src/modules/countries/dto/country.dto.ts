import type { GhanaWorksCountry } from '@modules/auth/ghanaworks/ghanaworks.client.js';
import { ApiProperty } from '@nestjs/swagger';

const FILES = 'https://ghanaworks.example.com/assets';

/** A country, with its files on GhanaWorks (null when it has none). */
export class CountryDto {
  @ApiProperty({
    example: 21,
    description: 'GhanaWorks country id: `countryId` on signup and account',
  })
  id: number;

  @ApiProperty({ example: 'Ghana' })
  name: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'GH',
    description: 'ISO 3166-1 alpha-2',
  })
  isoCode: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'GHS' })
  currency: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: `${FILES}/country-logo/ghana.png`,
  })
  logoUrl: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: `${FILES}/flag-webp/ghana-flag.webp`,
    description: 'Animated flag (WebP)',
  })
  flagWebpUrl: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: `${FILES}/flag-gif/ghana-flag.gif`,
    description: 'Animated flag (GIF)',
  })
  flagGifUrl: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: `${FILES}/flag-small/ghana-flag.gif`,
    description: 'Small animated flag (GIF)',
  })
  flagSmallGifUrl: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: `${FILES}/national-anthem/ghana-flag.mp3`,
    description: 'National anthem (MP3)',
  })
  anthemUrl: string | null;

  static fromGhanaWorks(country: GhanaWorksCountry): CountryDto {
    return {
      id: country.id,
      name: country.name,
      isoCode: country.iso_code ?? null,
      currency: country.currency ?? null,
      logoUrl: country.logo_url ?? null,
      flagWebpUrl: country.flag_webp_url ?? null,
      flagGifUrl: country.flag_gif_url ?? null,
      flagSmallGifUrl: country.flag_small_gif_url ?? null,
      anthemUrl: country.anthem_url ?? null,
    };
  }
}
