/** @file Exercises Little Say's iOS metadata checks with synthetic ad hoc and store records. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectIosMetadata } from './ios-metadata.mjs';

const googleScheme = 'com.googleusercontent.apps.123-example';
const now = Date.UTC(2026, 0, 1);

function fixture(profile = 'beta') {
  const dev = profile === 'development';
  const bundle = 'net.darkmachines.littlesay' + (dev ? '.development' : '');
  const entitlements = { 'application-identifier': 'TEAM.' + bundle, 'get-task-allow': false };
  return {
    info: {
      CFBundleIdentifier: bundle, CFBundleShortVersionString: '6.2.1', CFBundleVersion: '17',
      DTSDKName: 'iphoneos27.1', DTXcode: '2710', ITSAppUsesNonExemptEncryption: false,
      UIApplicationSceneManifest: { UISceneConfigurations: { UIWindowSceneSessionRoleApplication: [{ UISceneDelegateClassName: 'App.SceneDelegate' }] } },
      NSPhotoLibraryUsageDescription: 'Choose a card photo.', CFBundleURLTypes: [{ CFBundleURLSchemes: [googleScheme] }],
    },
    updates: {
      EXUpdatesEnabled: true, EXUpdatesURL: 'https://u.expo.dev/a0336055-a9d6-46b1-8eb4-120944304685',
      EXUpdatesRuntimeVersion: dev ? 'file:fingerprint' : '6', EXUpdatesRequestHeaders: dev ? {} : { 'expo-channel-name': profile },
    },
    entitlements,
    provisioning: {
      ExpirationDate: '2027-01-01T00:00:00Z', Entitlements: { ...entitlements },
      ...(dev ? { ProvisionedDevices: ['synthetic-device'] } : {}),
    },
    privacy: { NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] }] },
  };
}

const expected = { profile: 'beta', version: '6.2.1', buildNumber: 17, googleScheme };

test('separates fingerprint previews from both store channels without exposing provisioned devices', () => {
  for (const profile of ['development', 'beta', 'production']) {
    const report = inspectIosMetadata(fixture(profile), { ...expected, profile }, now);
    assert.equal(report.distribution, profile === 'development' ? 'ad hoc' : 'store');
    assert.doesNotMatch(JSON.stringify(report), /synthetic-device|TEAM|googleusercontent/);
  }
  assert.throws(() => inspectIosMetadata(fixture(), { ...expected, profile: 'internal' }, now), /profile/);
  assert.throws(() => inspectIosMetadata(fixture(), { ...expected, profile: 'production' }, now), /channel/);
  const dev = fixture('development');
  delete dev.provisioning.ProvisionedDevices;
  assert.throws(() => inspectIosMetadata(dev, { ...expected, profile: 'development' }, now), /ad hoc/);
});

test('rejects mismatched identity, permissions, signing, tooling, manifest and OTA settings', () => {
  for (const [change, message] of [
    [app => { app.info.CFBundleIdentifier += '.other'; }, /bundle identifier/],
    [app => { app.info.CFBundleShortVersionString = '6.1.0'; }, /app version/],
    [app => { app.info.CFBundleVersion = '16'; }, /build number/],
    [app => { app.info.DTXcode = '2630'; }, /Xcode/],
    [app => { app.info.DTSDKName = 'iphonesimulator27.1'; }, /SDK/],
    [app => { delete app.info.UIApplicationSceneManifest; }, /scene delegate/],
    [app => { delete app.info.NSPhotoLibraryUsageDescription; }, /photo library/],
    [app => { app.info.NSMicrophoneUsageDescription = 'Record'; }, /microphone/],
    [app => { app.info.NSCameraUsageDescription = 'Capture'; }, /camera/],
    [app => { delete app.info.ITSAppUsesNonExemptEncryption; }, /encryption/],
    [app => { app.info.CFBundleURLTypes = []; }, /Google/],
    [app => { app.updates.EXUpdatesURL += '-other'; }, /project/],
    [app => { app.updates.EXUpdatesRuntimeVersion = '6.2.1'; }, /runtime/],
    [app => { app.provisioning.Entitlements['application-identifier'] = 'TEAM.other'; }, /identifiers/],
    [app => { app.entitlements['get-task-allow'] = true; }, /debugger/],
    [app => { app.entitlements['com.apple.developer.applesignin'] = ['Default']; }, /Apple sign-in/],
    [app => { app.provisioning.ExpirationDate = '2025-01-01'; }, /Expired/],
    [app => { app.provisioning.ProvisionsAllDevices = true; }, /enterprise/],
    [app => { app.provisioning.ProvisionedDevices = ['synthetic-device']; }, /store distribution/],
    [app => { delete app.privacy; }, /privacy manifest/],
    [app => { app.privacy.NSPrivacyAccessedAPITypes[0].NSPrivacyAccessedAPITypeReasons = []; }, /API reasons/],
  ]) {
    const app = fixture();
    change(app);
    assert.throws(() => inspectIosMetadata(app, expected, now), message);
  }
});
