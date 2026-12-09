import {
  MediaStatus,
  MediaType,
  type MediaEntity,
} from '@app-types/media.types.js';
import { WatermarkStatus } from '@app-types/video-processing-job.types.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** One clean, smaller copy of a video, for slower connections. */
export class VideoQualityDto {
  @ApiProperty({
    example: 480,
    description: 'Short side in pixels: 360, 480 or 720',
  })
  quality: number;

  @ApiProperty({ type: String, nullable: true, format: 'uri' })
  url: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 854 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 480 })
  height: number | null;

  @ApiProperty({ description: 'Bytes' })
  size: number;

  /** Ready renditions as the API shows them, smallest first. */
  static listFrom(
    renditions: MediaEntity[],
    urlOf: (key: string) => string | null,
  ): VideoQualityDto[] {
    return renditions
      .filter((item) => item.quality)
      .sort((a, b) => a.quality! - b.quality!)
      .map((item) => ({
        quality: item.quality!,
        url: urlOf(item.storageKey),
        width: item.width ?? null,
        height: item.height ?? null,
        size: item.size,
      }));
  }
}

/** API docs for the `qualities` list on videos (posts and media). */
export const QUALITIES_DESCRIPTION =
  'Videos: clean copies at 360p, 480p and 720p (only those at or below ' +
  "the video's own size), smallest first, to pick from by connection " +
  'speed. Filled in a little after upload; empty until then, and for ' +
  'other types. `url` (the original) stays the full-quality version.';

export class MediaResponseDto {
  @ApiProperty({ example: '665f1c2e8b3a4d0012ab34cd' })
  id: string;

  @ApiProperty({ enum: MediaType })
  mediaType: MediaType;

  @ApiProperty({ example: 'table.jpg' })
  fileName: string;

  @ApiProperty({ example: 'image/jpeg', description: 'Detected from the file' })
  mimeType: string;

  @ApiProperty({ description: 'Bytes' })
  size: number;

  @ApiProperty({ enum: MediaStatus })
  status: MediaStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    format: 'uri',
    description: 'Null until the file is ready, or without a public URL',
  })
  fileUrl: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    format: 'uri',
    description:
      'Videos: a JPEG preview frame (at most 720px), to show as the ' +
      "player's poster before the video loads. Null for a few seconds " +
      'after upload, and for photos and documents',
  })
  thumbnailUrl: string | null;

  @ApiProperty({ type: Number, nullable: true })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true })
  height: number | null;

  @ApiProperty({ type: Number, nullable: true })
  durationSeconds: number | null;

  @ApiProperty({ type: [VideoQualityDto], description: QUALITIES_DESCRIPTION })
  qualities: VideoQualityDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Safe message when status is failed',
  })
  failureReason: string | null;

  @ApiProperty({ description: 'The caller uploaded it' })
  isMine: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;
}

export class MediaStatusResponseDto {
  @ApiProperty({ enum: MediaStatus })
  status: MediaStatus;

  @ApiPropertyOptional({ type: String, nullable: true })
  failureReason: string | null;
}

export class WatermarkResponseDto {
  @ApiProperty({
    enum: WatermarkStatus,
    description:
      '`ready`: download `downloadUrl`. `queued` / `processing`: ask again ' +
      'in a few seconds. `failed`: could not be made. `none`: not requested ' +
      'yet (POST to request it). `unavailable`: switched off on this server.',
  })
  status: WatermarkStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    format: 'uri',
    description: 'Set when `ready`',
  })
  downloadUrl: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'forest-stream-watermarked.mp4',
    description: 'Suggested name for the saved file',
  })
  fileName: string | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Bytes' })
  size: number | null;
}

export class DeleteMediaResponseDto {
  @ApiProperty({ enum: [true] })
  deleted: true;
}
