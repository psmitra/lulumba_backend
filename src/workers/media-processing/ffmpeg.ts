import { spawn } from 'node:child_process';

/** Raised for any FFmpeg/ffprobe failure; `stderr` is the tail, for logs. */
export class FfmpegError extends Error {
  constructor(
    message: string,
    readonly stderr = '',
    readonly timedOut = false,
  ) {
    super(message);
    this.name = 'FfmpegError';
  }
}

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** The whole environment; this process's when not given. */
  env?: NodeJS.ProcessEnv;
}

const STDERR_TAIL = 4000;

/**
 * Runs an executable without a shell (arguments are never interpreted), and
 * resolves with its stdout. Rejects on a non-zero exit, timeout or abort.
 */
export function run(
  command: string,
  args: string[],
  options: RunOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new FfmpegError('Aborted'));
      return;
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL);
    });

    const kill = () => child.kill('SIGKILL');
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          kill();
        }, options.timeoutMs)
      : undefined;
    options.signal?.addEventListener('abort', kill, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', kill);
    };

    child.on('error', (error) => {
      cleanup();
      reject(new FfmpegError(`Could not start ${command}: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      cleanup();
      if (code === 0) {
        resolve(Buffer.concat(stdout).toString());
        return;
      }
      const reason = timedOut
        ? 'timed out'
        : options.signal?.aborted
          ? 'was stopped'
          : `exited with ${code ?? signal}`;
      reject(new FfmpegError(`${command} ${reason}`, stderr.trim(), timedOut));
    });
  });
}

/** True when the executable starts and answers `-version`. */
export async function isAvailable(command: string): Promise<boolean> {
  try {
    await run(command, ['-version'], { timeoutMs: 15_000 });
    return true;
  } catch {
    return false;
  }
}

export interface VideoInfo {
  /** Displayed size: already swapped for videos recorded in portrait. */
  width: number;
  height: number;
  durationSeconds: number | null;
}

interface ProbeOutput {
  streams?: {
    codec_type?: string;
    width?: number;
    height?: number;
    tags?: { rotate?: string };
    side_data_list?: { rotation?: number }[];
  }[];
  format?: { duration?: string };
}

/**
 * Size of a photo as stored, before any EXIF rotation (the worker applies
 * that itself, see image-orientation.ts).
 */
export async function probeImage(
  ffprobe: string,
  file: string,
  options: RunOptions = {},
): Promise<{ width: number; height: number }> {
  const output = await run(
    ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'json',
      file,
    ],
    { timeoutMs: 60_000, ...options },
  );
  const parsed = JSON.parse(output) as ProbeOutput;
  const [image] = parsed.streams ?? [];
  if (!image?.width || !image.height) {
    throw new FfmpegError('No picture found');
  }
  return { width: image.width, height: image.height };
}

export async function probe(
  ffprobe: string,
  file: string,
  options: RunOptions = {},
): Promise<VideoInfo> {
  const output = await run(
    ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_type,width,height:stream_tags=rotate:' +
        'stream_side_data=rotation:format=duration',
      '-of',
      'json',
      file,
    ],
    { timeoutMs: 60_000, ...options },
  );
  const parsed = JSON.parse(output) as ProbeOutput;
  const video = parsed.streams?.find((s) => s.codec_type === 'video');
  if (!video?.width || !video.height) {
    throw new FfmpegError('No video stream found');
  }
  const rotation = Math.abs(
    Number(
      video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ??
        video.tags?.rotate ??
        0,
    ),
  );
  const sideways = rotation % 180 === 90;
  const duration = Number(parsed.format?.duration);
  return {
    width: sideways ? video.height : video.width,
    height: sideways ? video.width : video.height,
    durationSeconds:
      Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
  };
}
