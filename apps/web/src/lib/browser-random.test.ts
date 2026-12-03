import { describe, expect, it } from 'vitest';

import { secureRandomUuid } from './browser-random';

describe('secureRandomUuid', () => {
  it('uses getRandomValues when randomUUID is unavailable', () => {
    const cryptoImpl = {
      getRandomValues(bytes: Uint8Array) {
        bytes.forEach((_, index) => { bytes[index] = index; });
        return bytes;
      },
    } as Crypto;
    expect(secureRandomUuid(cryptoImpl)).toBe(
      '00010203-0405-4607-8809-0a0b0c0d0e0f',
    );
  });

  it('fails closed without a cryptographic source', () => {
    expect(() => secureRandomUuid({} as Crypto)).toThrow(
      'Secure browser random source is unavailable',
    );
  });
});
