import { describe, expect, it } from 'vitest';

import { parseFamilyEntryCookies } from '../src/cookies.js';

describe('Family Cookie boundary', () => {
  it('forwards exactly the two decoded Entry Cookies', () => {
    expect(parseFamilyEntryCookies(
      'family_ai_web_device_ref=device%3Aone; family_ai_web_device_credential=credential; family_ai_web_entry_session_ref=entry%3Aone; family_ai_web_entry_token=entry-token',
    )).toBe(
      'family_ai_web_entry_session_ref=entry%3Aone; family_ai_web_entry_token=entry-token',
    );
  });

  it.each([
    'family_ai_web_entry_session_ref=one; family_ai_web_entry_session_ref=two; family_ai_web_entry_token=token',
    'family_ai_web_entry_session_ref=%ZZ; family_ai_web_entry_token=token',
    'family_ai_web_entry_session_ref=one\r\nX-Injected: yes; family_ai_web_entry_token=token',
    `family_ai_web_entry_session_ref=${'x'.repeat(8193)}; family_ai_web_entry_token=token`,
  ])('rejects ambiguous or unsafe browser Cookie input', (header) => {
    expect(() => parseFamilyEntryCookies(header)).toThrow('AUTH_BRIDGE_COOKIE_INVALID');
  });
});
