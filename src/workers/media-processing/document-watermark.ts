import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, type RunOptions } from './ffmpeg.js';

/** Document types that can be watermarked, by MIME type. */
export const DOCUMENT_KINDS: Record<string, 'pdf' | 'docx'> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    'docx',
};

const MAX_HEAP_MB = 1024;

// Next to this file: .js in dist, .ts when tests run the sources.
const SCRIPT = fileURLToPath(
  new URL(`./document-stamp${extname(import.meta.url)}`, import.meta.url),
);

/**
 * Stamps `badge` (PNG) on every page of `input`, in a process of its own
 * that can neither exhaust the API's memory nor read its secrets. Files are
 * relative to `options.cwd`.
 */
export async function stampDocument(
  kind: 'pdf' | 'docx',
  files: { input: string; badge: string; output: string },
  options: RunOptions,
): Promise<void> {
  await run(
    process.execPath,
    [
      `--max-old-space-size=${MAX_HEAP_MB}`,
      SCRIPT,
      kind,
      files.input,
      files.badge,
      files.output,
    ],
    // Windows needs SystemRoot to start a process.
    { ...options, env: { SystemRoot: process.env.SystemRoot } },
  );
}
