import { Binary } from 'mongodb';
import { toBuffer } from './files.service';

describe('toBuffer', () => {
  it('reads the bytes of a BSON Binary (what .lean() returns)', () => {
    const out = toBuffer(new Binary(Buffer.from('PNGDATA')));
    expect(out.toString()).toBe('PNGDATA');
  });

  it('passes Buffers and Uint8Arrays through', () => {
    expect(toBuffer(Buffer.from('a')).toString()).toBe('a');
    expect(toBuffer(new Uint8Array([98])).toString()).toBe('b');
  });

  it('refuses anything else', () => {
    expect(() => toBuffer({})).toThrow();
  });
});
