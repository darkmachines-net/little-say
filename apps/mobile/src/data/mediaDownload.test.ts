/** @file Checks protected media requests, WAV limits and timeout, and PNG integrity before offline storage. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { downloadAudio } from './audioDownload';
import { downloadPicture } from './pictureDownload';

vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digest: (algorithm: string, bytes: Uint8Array<ArrayBuffer>) => crypto.subtle.digest(algorithm, bytes),
}));
vi.mock('../services/accountSession', () => ({
  loadAccountSession: async () => ({ server: 'https://app.test', account: { id: 'family' } }),
}));
vi.mock('../services/firebaseAccount', () => ({ accountAuthHeaders: async () => ({ Authorization: 'Bearer fixture' }) }));

const request = vi.fn<typeof fetch>();
const audioUrl = 'https://app.test/api/speech/clip.wav';
// A one-pixel PNG and its SHA-256 asset ID.
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII='), char => char.charCodeAt(0));
const id = 'd735a4d82ef1e06c3bf73c30268a4e80428c46f941fb44a1386e3381d5656245';
const pictureUrl = `https://app.test/api/pictures/assets/${id}.png`;
const owner = { redirect: 'error', headers: { Authorization: 'Bearer fixture', 'X-Little-Say-Account': 'family' } };

function wav(length = 46) {
  const bytes = new Uint8Array(length);
  bytes.set(new TextEncoder().encode('RIFF'));
  bytes.set(new TextEncoder().encode('WAVE'), 8);
  return bytes;
}

beforeEach(() => { vi.stubGlobal('fetch', request); });
afterEach(() => { request.mockReset(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('downloads owner-bound WAV bytes and clears the deadline on success', async () => {
  vi.useFakeTimers();
  const bytes = wav();
  request.mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': 'audio/wav' } }));
  expect(await downloadAudio(audioUrl)).toEqual(bytes);
  expect(request).toHaveBeenCalledWith(audioUrl, expect.objectContaining(owner));
  expect(vi.getTimerCount()).toBe(0);
});

it.each([[403, 'audio/wav'], [200, 'text/html']] as const)('rejects HTTP %i with %s before reading audio', async (status, type) => {
  vi.useFakeTimers();
  const response = new Response(wav(), { status, headers: { 'Content-Type': type } });
  request.mockResolvedValue(response);
  await expect(downloadAudio(audioUrl)).rejects.toThrow('could not be downloaded');
  expect(response.bodyUsed).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ['truncated', wav(45)], ['oversized', wav(960045)],
  ['missing RIFF', wav().fill(0, 0, 4)], ['missing WAVE', wav().fill(0, 8, 12)],
] as const)('rejects %s audio even with the correct MIME type', async (_reason, bytes) => {
  request.mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': 'audio/wav' } }));
  await expect(downloadAudio(audioUrl)).rejects.toThrow('invalid');
});

it('aborts a stalled audio request at 30 seconds', async () => {
  vi.useFakeTimers();
  request.mockImplementation((_url, { signal } = {}) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason));
  }));
  const rejected = expect(downloadAudio(audioUrl)).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(29_999);
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await rejected;
});

it('forwards cancellation and verifies the PNG digest before returning the bytes', async () => {
  const { signal } = new AbortController();
  request.mockResolvedValue(new Response(png, { headers: { 'Content-Type': 'image/png; charset=binary' } }));
  expect(await downloadPicture(id, pictureUrl, signal)).toEqual(png);
  expect(request).toHaveBeenCalledWith(pictureUrl, expect.objectContaining(owner));
  expect(request.mock.calls[0][1]?.signal).toBe(signal);
});

it.each([
  ['missing signature', png.slice(1), 'Invalid picture data'],
  ['mismatched digest', png.slice(0, -1), 'incomplete'],
] as const)('rejects PNG data with a %s', async (_reason, bytes, message) => {
  request.mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': 'image/png' } }));
  await expect(downloadPicture(id, pictureUrl)).rejects.toThrow(message);
});

it('checks the declared PNG size before reading and enforces the limit even without a length header', async () => {
  const length = 8 * 1024 * 1024 + 1;
  const response = new Response(png, { headers: { 'Content-Type': 'image/png', 'Content-Length': String(length) } });
  const oversized = new Uint8Array(length);
  oversized.set(png);
  request.mockResolvedValueOnce(response).mockResolvedValueOnce(new Response(oversized, { headers: { 'Content-Type': 'image/png' } }));
  await expect(downloadPicture(id, pictureUrl)).rejects.toThrow('download failed');
  expect(response.bodyUsed).toBe(false);
  await expect(downloadPicture(id, pictureUrl)).rejects.toThrow('Invalid picture data');
});
