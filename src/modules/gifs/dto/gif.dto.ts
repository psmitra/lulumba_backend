import { GifSource } from '@app-types/comment.types.js';
import { Trim } from '@common/decorators/transform.decorators.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

export const MAX_GIF_PAGE = 50;
export const DEFAULT_GIF_PAGE = 24;

/** A GIF to show: in GIF search results, and on comments and replies. */
export class GifDto {
  @ApiProperty({
    enum: GifSource,
    description:
      "`giphy`: picked from GIF search; `upload`: the author's own .gif",
  })
  source: GifSource;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'xT9IgG50Fb7Mi0prBC',
    description: 'GIPHY GIFs only; send it as `gif.giphyId` to use the GIF',
  })
  giphyId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Uploaded GIFs only',
  })
  mediaId: string | null;

  @ApiProperty({
    example: 'https://media.giphy.com/media/xT9IgG50Fb7Mi0prBC/200w.gif',
  })
  url: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Same GIF as a much smaller MP4 (GIPHY only): play it muted and looped',
  })
  mp4Url: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'First frame, e.g. for reduced motion (GIPHY only)',
  })
  stillUrl: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 200 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 150 })
  height: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'For alt text (GIPHY only)',
  })
  title: string | null;
}

export class GifPageDto {
  @ApiProperty({ type: [GifDto] })
  items: GifDto[];

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Pass as `offset` for the next page; null on the last one',
  })
  nextOffset: number | null;
}

export class TrendingGifsQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_GIF_PAGE,
    default: DEFAULT_GIF_PAGE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_GIF_PAGE)
  limit: number = DEFAULT_GIF_PAGE;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(4999)
  offset: number = 0;
}

export class SearchGifsQueryDto extends TrendingGifsQueryDto {
  @ApiProperty({ minLength: 1, maxLength: 50, example: 'thank you' })
  @Trim()
  @IsString()
  @Length(1, 50)
  q: string;
}

/** The GIF on a new or edited comment: exactly one of the two. */
export class GifInputDto {
  @ApiPropertyOptional({
    example: 'xT9IgG50Fb7Mi0prBC',
    description: '`giphyId` of a GIF search result',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{1,64}$/, { message: 'giphyId is not a GIPHY id' })
  giphyId?: string;

  @ApiPropertyOptional({
    example: '665f1c2e8b3a4d0012ab34cd',
    description:
      'Your own .gif, uploaded with POST /media/uploads (mediaType image)',
  })
  @IsOptional()
  @IsMongoId()
  mediaId?: string;
}
