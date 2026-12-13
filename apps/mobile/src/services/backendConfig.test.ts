/** @file Checks development precedence, web and native origins, and validation of service addresses. */

import { describe, expect, it } from 'vitest';
import { resolveBackendUrl } from './backendConfig';

describe('backend URL selection', () => {
  it('uses the development launcher URL ahead of the built-in service', () => {
    expect(resolveBackendUrl('http://192.168.1.20:8788/', 'http://localhost:8081')).toBe('http://192.168.1.20:8788');
  });
  it('uses the built-in native or web origin when no development URL is supplied', () => {
    expect(resolveBackendUrl('', 'https://web.example')).toBe('https://web.example');
    expect(resolveBackendUrl('', 'https://native.example/')).toBe('https://native.example');
    expect(() => resolveBackendUrl('')).toThrow('not configured in this build');
  });
  it('rejects unsafe schemes, embedded credentials, and malformed URL configuration', () => {
    for (const url of ['javascript:alert(1)', 'https://user:password@example.com', 'https://example.com?key=secret', 'http://example.com#part']) expect(() => resolveBackendUrl(url)).toThrow();
  });
});
