import { describe, expect, test } from 'vitest';
import { auditHmacKeyFromEnv } from './hmac-key.js';

describe('auditHmacKeyFromEnv', () => {
  test('unset or blank means no key', () => {
    expect(auditHmacKeyFromEnv({})).toBeUndefined();
    expect(auditHmacKeyFromEnv({ ORBITAL_AUDIT_HMAC_KEY: '' })).toBeUndefined();
    expect(auditHmacKeyFromEnv({ ORBITAL_AUDIT_HMAC_KEY: ' \n' })).toBeUndefined();
  });
  test('drops the trailing newline a mounted Secret carries', () => {
    expect(auditHmacKeyFromEnv({ ORBITAL_AUDIT_HMAC_KEY: 'k3y\n' })).toBe('k3y');
  });
});
