import { DatabaseModule } from '@database/database.module.js';
import { Module } from '@nestjs/common';
import { MediaProcessingWorker } from './media-processing.worker.js';

/**
 * Background FFmpeg worker for watermarked copies (videos and photos) and
 * video qualities (360p / 480p / 720p). Runs inside the API process unless
 * WATERMARK_WORKER_ENABLED=false.
 */
@Module({
  imports: [DatabaseModule],
  providers: [MediaProcessingWorker],
})
export class MediaProcessingModule {}
