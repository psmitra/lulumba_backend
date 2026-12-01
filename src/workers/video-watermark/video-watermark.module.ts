import { DatabaseModule } from '@database/database.module.js';
import { Module } from '@nestjs/common';
import { VideoWatermarkWorker } from './video-watermark.worker.js';

/**
 * Background FFmpeg worker for watermarked video copies. Runs inside the
 * API process unless WATERMARK_WORKER_ENABLED=false.
 */
@Module({
  imports: [DatabaseModule],
  providers: [VideoWatermarkWorker],
})
export class VideoWatermarkModule {}
