import {
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OpenAiImagesService } from './openai-images.service';

function make(key?: string) {
  const config = {
    get: (k: string) =>
      k === 'OPENAI_API_KEY'
        ? key
        : k === 'OPENAI_IMAGE_MODEL'
          ? 'gpt-image-2'
          : undefined,
  };
  return new OpenAiImagesService(config as never);
}

describe('OpenAiImagesService', () => {
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('is disabled and refuses without a key, never calling OpenAI', async () => {
    const svc = make(undefined);
    expect(svc.enabled).toBe(false);
    await expect(svc.generate('a cat', 'auto')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('generates: sends model/prompt/size and decodes base64', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ b64_json: Buffer.from('PNGDATA').toString('base64') }],
          output_format: 'png',
        }),
        { status: 200 },
      ),
    );
    const img = await make('k').generate('a banner', '1536x1024');
    expect(img.contentType).toBe('image/png');
    expect(img.data.toString()).toBe('PNGDATA');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/images/generations');
    expect(JSON.parse(init.body)).toEqual({
      model: 'gpt-image-2',
      prompt: 'a banner',
      size: '1536x1024',
      n: 1,
      output_format: 'jpeg',
      output_compression: 85,
    });
    expect(init.headers.Authorization).toBe('Bearer k');
  });

  it('edits: posts multipart with the image', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ b64_json: Buffer.from('X').toString('base64') }],
          output_format: 'jpeg',
        }),
        { status: 200 },
      ),
    );
    const img = await make('k').edit(
      { data: Buffer.from('src'), contentType: 'image/png', filename: 'a.png' },
      'make it blue',
      'auto',
    );
    expect(img.contentType).toBe('image/jpeg');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/images/edits');
    const form = init.body as FormData;
    expect(form.get('prompt')).toBe('make it blue');
    expect(form.get('image')).toBeInstanceOf(Blob);
    expect(form.get('output_format')).toBe('jpeg');
  });

  it("passes OpenAI's error message through as 502", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ error: { message: 'Your request was rejected' } }),
        { status: 400 },
      ),
    );
    await expect(make('k').generate('x', 'auto')).rejects.toThrow(
      new BadGatewayException('OpenAI: Your request was rejected'),
    );
  });
});
