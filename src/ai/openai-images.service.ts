import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';

const OPENAI_URL = 'https://api.openai.com/v1/images';
/** Image generation can take a while, especially at high quality. */
const TIMEOUT_MS = 180_000;
/**
 * JPEG keeps images small enough for email: a 1536x1024 PNG is ~2 MB, while
 * JPEG at 85 is ~200-400 KB (Microsoft 365 allows ~3 MB per email).
 */
const OUTPUT_FORMAT = 'jpeg';
const OUTPUT_COMPRESSION = 85;

export const IMAGE_SIZES = [
  'auto',
  '1024x1024',
  '1536x1024',
  '1024x1536',
] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

export const OPENAI_NOT_CONFIGURED =
  'Image generation is not set up. Add OPENAI_API_KEY to sendors_API/.env and restart the API.';

export interface GeneratedImage {
  data: Buffer;
  contentType: string;
}

/**
 * OpenAI Image API (GPT Image models). Generate from a prompt, or edit an
 * uploaded image with a prompt. GPT Image models always return base64.
 */
@Injectable()
export class OpenAiImagesService {
  private readonly logger = new Logger(OpenAiImagesService.name);
  private readonly apiKey?: string;
  private readonly model: string;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.apiKey = config.get('OPENAI_API_KEY', { infer: true }) || undefined;
    this.model = config.get('OPENAI_IMAGE_MODEL', { infer: true });
  }

  get enabled(): boolean {
    return !!this.apiKey;
  }

  async generate(prompt: string, size: ImageSize): Promise<GeneratedImage> {
    const res = await this.call('generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        prompt,
        size,
        n: 1,
        output_format: OUTPUT_FORMAT,
        output_compression: OUTPUT_COMPRESSION,
      }),
    });
    return res;
  }

  async edit(
    image: { data: Buffer; contentType: string; filename: string },
    prompt: string,
    size: ImageSize,
  ): Promise<GeneratedImage> {
    const form = new FormData();
    form.append('model', this.model);
    form.append('prompt', prompt);
    form.append('size', size);
    form.append('n', '1');
    form.append('output_format', OUTPUT_FORMAT);
    form.append('output_compression', String(OUTPUT_COMPRESSION));
    form.append(
      'image',
      new Blob([new Uint8Array(image.data)], { type: image.contentType }),
      image.filename,
    );
    return this.call('edits', { method: 'POST', body: form });
  }

  private async call(
    path: 'generations' | 'edits',
    init: RequestInit,
  ): Promise<GeneratedImage> {
    if (!this.apiKey)
      throw new ServiceUnavailableException(OPENAI_NOT_CONFIGURED);
    let res: Response;
    try {
      res = await fetch(`${OPENAI_URL}/${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          Authorization: `Bearer ${this.apiKey}`,
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      throw new BadGatewayException(
        timedOut
          ? 'OpenAI took too long to make the image. Try again.'
          : "Couldn't reach OpenAI. Check the server's internet connection.",
      );
    }
    const data = (await res.json().catch(() => ({}))) as {
      data?: Array<{ b64_json?: string }>;
      output_format?: string;
      error?: { message?: string; code?: string };
    };
    if (!res.ok) {
      this.logger.warn(`OpenAI ${path} failed: HTTP ${res.status}`);
      // Pass OpenAI's own wording through (e.g. a safety rejection), never the key.
      throw new BadGatewayException(
        data.error?.message
          ? `OpenAI: ${data.error.message}`
          : `OpenAI rejected the request (HTTP ${res.status})`,
      );
    }
    const b64 = data.data?.[0]?.b64_json;
    if (!b64) throw new BadGatewayException('OpenAI returned no image');
    const format = (data.output_format ?? 'png').toLowerCase();
    return {
      data: Buffer.from(b64, 'base64'),
      contentType:
        format === 'jpeg' || format === 'jpg'
          ? 'image/jpeg'
          : `image/${format}`,
    };
  }
}
