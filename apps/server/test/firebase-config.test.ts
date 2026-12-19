/** @file Verifies Firebase provider selection, emulator isolation, and when local test credentials are advertised. */
import { expect, it } from 'vitest';
import { firebaseConfig } from '../src/accounts/firebase';

const hosted = { NODE_ENV: 'production', FIREBASE_PROJECT_ID: 'hosted-little-say', FIREBASE_API_KEY: 'public-key', FIREBASE_APP_ID: 'public-app' };
const emulator = { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' };

it('advertises Google and email by default without Apple setup', () => {
  expect(firebaseConfig(hosted).providers).toEqual(['password', 'google.com']);
});

it('rejects unsupported auth providers', () => {
  expect(() => firebaseConfig({ ...hosted, FIREBASE_AUTH_PROVIDERS: 'password,apple.com' })).toThrow();
});

it('does not silently enable Google when the operator selects email only', () => {
  expect(firebaseConfig({ ...hosted, FIREBASE_AUTH_PROVIDERS: 'password' }).providers).toEqual(['password']);
});

it('rejects mixed hosted and emulator configuration before initializing Firebase', () => {
  expect(() => firebaseConfig({ ...hosted, ...emulator })).toThrow('forbidden');
  expect(() => firebaseConfig({ ...hosted, FIREBASE_AUTH_EMULATOR_URL: 'http://localhost:9099' })).toThrow('forbidden');
  expect(() => firebaseConfig({ ...hosted, FIREBASE_PROJECT_ID: 'demo-little-say' })).toThrow('demo-');
  expect(() => firebaseConfig({ ...emulator, FIREBASE_PROJECT_ID: hosted.FIREBASE_PROJECT_ID })).toThrow('demo-');
  expect(() => firebaseConfig({ FIREBASE_AUTH_EMULATOR_HOST: 'https://example.test:9099' })).toThrow('host:port');
  expect(() => firebaseConfig({ ...emulator, FIREBASE_AUTH_EMULATOR_URL: 'http://localhost:9099/path' })).toThrow('origin');
});

it('offers a test login only for development emulators with password sign-in', () => {
  for (const NODE_ENV of ['development', 'test', 'production']) {
    expect(firebaseConfig({ ...hosted, NODE_ENV }).developmentAccount).toBeUndefined();
  }
  for (const NODE_ENV of ['test', undefined]) {
    expect(firebaseConfig({ ...emulator, NODE_ENV }).developmentAccount).toBeUndefined();
  }
  const local = { ...emulator, NODE_ENV: 'development' };
  expect(firebaseConfig({ ...local, FIREBASE_AUTH_PROVIDERS: 'google.com' }).developmentAccount).toBeUndefined();
  expect(firebaseConfig(local).developmentAccount).toBeDefined();
});
