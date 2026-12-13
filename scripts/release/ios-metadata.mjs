/** @file Checks decoded iOS app metadata against Little Say's identity, update and permission contracts. */

import assert from 'node:assert/strict';
import { runtimeVersion } from '@darkmachines-net/expo-release/expo';
import config from '../../release.config.json' with { type: 'json' };

/**
 * Validate one application's decoded Info.plist, Expo.plist, entitlements, provisioning fields
 * and root privacy manifest. Supply the independently recorded profile, version, EAS build number
 * and Google callback. Throws on mismatch without logging provisioning data. The caller verifies
 * the archive signature and assesses SDK manifests, privacy labels and encryption separately.
 */
export function inspectIosMetadata({ info, updates, entitlements, provisioning, privacy }, expected, now = Date.now()) {
  const { profile, version, buildNumber, googleScheme } = expected;
  assert(['development', 'beta', 'production'].includes(profile), 'Unknown iOS build profile');
  const dev = profile === 'development';
  const target = config.mobile.targets.find(item => item.platform === 'ios');
  const bundle = target.applicationId + (dev ? '.development' : '');
  assert(info.CFBundleIdentifier === bundle, 'Unexpected iOS bundle identifier');
  assert(/^\d+\.\d+\.\d+$/.test(version) && info.CFBundleShortVersionString === version, 'Unexpected app version');
  assert(/^[1-9]\d*$/.test(buildNumber) && info.CFBundleVersion === String(buildNumber), 'Unexpected iOS build number');
  const sdk = /^iphoneos(\d+)\.\d+$/.exec(info.DTSDKName);
  assert(sdk && Number(sdk[1]) >= 26 && /^\d{4}$/.test(info.DTXcode) && Number(info.DTXcode) >= 2640,
    'Expected iOS SDK 26+ and Xcode 26.4+ for Expo SDK 58');
  if (Number(sdk[1]) >= 27) {
    const scenes = info.UIApplicationSceneManifest?.UISceneConfigurations?.UIWindowSceneSessionRoleApplication;
    assert(Array.isArray(scenes) && scenes.some(scene => scene.UISceneDelegateClassName?.trim()), 'Missing iOS scene delegate');
  }
  assert(info.NSPhotoLibraryUsageDescription?.trim(), 'Missing photo library purpose');
  assert(!('NSMicrophoneUsageDescription' in info || 'NSCameraUsageDescription' in info), 'Unexpected camera or microphone access');
  assert(info.ITSAppUsesNonExemptEncryption === false, 'Review the changed encryption declaration');
  assert(/^com\.googleusercontent\.apps\.[a-zA-Z0-9-]+$/.test(googleScheme)
    && info.CFBundleURLTypes?.some(entry => Array.isArray(entry.CFBundleURLSchemes) && entry.CFBundleURLSchemes.includes(googleScheme)),
  'Missing Google callback scheme');

  assert(updates.EXUpdatesEnabled === true && updates.EXUpdatesURL === 'https://u.expo.dev/' + config.mobile.projectId, 'Wrong EAS update project');
  assert(updates.EXUpdatesRuntimeVersion === (dev ? 'file:fingerprint' : runtimeVersion(version)), 'Wrong update runtime');
  assert(updates.EXUpdatesRequestHeaders?.['expo-channel-name'] === (dev ? undefined : profile), 'Wrong update channel');

  const id = entitlements['application-identifier'];
  const grants = provisioning.Entitlements;
  assert(typeof id === 'string' && id.slice(id.indexOf('.') + 1) === bundle && id.indexOf('.') > 0
    && grants?.['application-identifier'] === id, 'Provisioning and app identifiers must match the bundle');
  assert(entitlements['get-task-allow'] === false && grants['get-task-allow'] === false, 'Unexpected debugger entitlement');
  assert(!('com.apple.developer.applesignin' in entitlements), 'Unexpected Apple sign-in entitlement');
  assert(Date.parse(provisioning.ExpirationDate) > now, 'Expired or missing provisioning profile date');
  assert(!provisioning.ProvisionsAllDevices, 'Unexpected enterprise distribution');
  const devices = provisioning.ProvisionedDevices;
  assert(dev ? Array.isArray(devices) && devices.length > 0 : devices === undefined, 'Expected ad hoc Development or store distribution');
  const declarations = privacy?.NSPrivacyAccessedAPITypes;
  assert(Array.isArray(declarations) && declarations.length > 0 && declarations.every(item =>
    item.NSPrivacyAccessedAPIType && Array.isArray(item.NSPrivacyAccessedAPITypeReasons)
      && item.NSPrivacyAccessedAPITypeReasons.length && item.NSPrivacyAccessedAPITypeReasons.every(reason => typeof reason === 'string' && reason.trim())),
  'Missing app privacy manifest or required API reasons');
  return { bundle, version, buildNumber, profile, sdk: info.DTSDKName, xcode: info.DTXcode, distribution: dev ? 'ad hoc' : 'store' };
}
