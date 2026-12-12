/** @file Verify tracked prompt inputs, metadata stamping, native compatibility, and beta delivery with the shared release engine. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { stamp } from './hooks.mjs';
import { sourceEnvironment } from '@darkmachines-net/expo-release';
import { selectRelease } from '@darkmachines-net/expo-release/engine';
const root=fileURLToPath(new URL('../../',import.meta.url));
const config=JSON.parse(fs.readFileSync(path.join(root,'release.config.json')));
const allocation={server:true,native:true,bump:'major',versions:{server:'0.99.0',mobile:'1.0.0'},pair:[101,102]};

test('version stamping changes only declared application metadata', t => {
  const copy=fs.mkdtempSync(path.join(os.tmpdir(),'release-metadata-'));
  t.after(()=>fs.rmSync(copy,{recursive:true,force:true}));
  for(const file of config.metadataFiles){const destination=path.join(copy,file);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.copyFileSync(path.join(root,file),destination);}
  stamp(copy,allocation);
  const app=JSON.parse(fs.readFileSync(path.join(copy,'apps/mobile/app.json')));
  assert.equal(app.expo.version,'1.0.0');
  const release=JSON.parse(fs.readFileSync(path.join(copy,'native-release.json')));
  assert.equal(release.version,'1.0.0');assert.equal(release.androidVersionCode,5);assert.equal(release.iosBuildNumber,'5');
});

test('OTA patch stamps the bundle version without manufacturing a new binary build number', t => {
  const copy=fs.mkdtempSync(path.join(os.tmpdir(),'release-ota-metadata-'));
  t.after(()=>fs.rmSync(copy,{recursive:true,force:true}));
  for(const file of config.metadataFiles){const destination=path.join(copy,file);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.copyFileSync(path.join(root,file),destination);}
  stamp(copy,{...allocation,server:false,native:false,bump:'patch',versions:{mobile:'1.1.2'}});
  const release=JSON.parse(fs.readFileSync(path.join(copy,'native-release.json')));
  assert.equal(release.version,'1.1.2');assert.equal(release.androidVersionCode,5);assert.equal(release.iosBuildNumber,'5');
});

test('the real Expo SDK ignores stamped versions but retains native compatibility', {timeout:180000}, () => {
  const app=path.join(root,'apps/mobile'),require=createRequire(path.join(app,'package.json'));
  const sdk=require.resolve('@expo/fingerprint');
  const platforms=['android','ios'];
  const fingerprint=(platform,profile='production')=>JSON.parse(execFileSync(process.execPath,['-e',
    'require(process.argv[1]).createFingerprintAsync(process.cwd(),{platforms:[process.argv[2]],silent:true}).then(x=>console.log(JSON.stringify(x)))',sdk,platform],
    {cwd:app,env:{...sourceEnvironment(JSON.parse(fs.readFileSync(path.join(app,'eas.json'))).build[profile].env),EAS_BUILD_PLATFORM:platform,EAS_BUILD_PROFILE:profile},encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024}));
  const before=Object.fromEntries(platforms.map(p=>[p,fingerprint(p)]));
  const originals=new Map([...config.metadataFiles,'apps/mobile/eas.json'].map(file=>[file,fs.readFileSync(path.join(root,file))]));
  try {
    stamp(root,allocation);
    for(const platform of platforms){const after=fingerprint(platform);assert.equal(after.hash,before[platform].hash);
      assert.ok(after.sources.some(source=>source.id=== 'expoAutolinkingConfig:'+platform || source.reasons.some(reason=>reason.includes('Autolinking'))));}
    const store=Object.fromEntries(platforms.map(platform=>[platform,fingerprint(platform,'beta').hash]));
    const easFile=path.join(app,'eas.json'),directInstall=JSON.parse(originals.get('apps/mobile/eas.json'));
    directInstall.build.beta.distribution='internal';directInstall.build.beta.android.buildType='apk';
    fs.writeFileSync(easFile,JSON.stringify(directInstall));
    for(const platform of platforms)assert.notEqual(fingerprint(platform,'beta').hash,store[platform],'Store builds require a fresh native compatibility baseline.');
    fs.writeFileSync(easFile,originals.get('apps/mobile/eas.json'));
    const file=path.join(app,'app.json'),changed=JSON.parse(fs.readFileSync(file));
    changed.expo.android.permissions=[...(changed.expo.android.permissions??[]),'android.permission.VIBRATE'];
    fs.writeFileSync(file,JSON.stringify(changed));
    assert.notEqual(fingerprint('android').hash,before.android.hash,'Native permission changes must invalidate compatibility.');
  } finally {for(const [file,bytes] of originals)fs.writeFileSync(path.join(root,file),bytes);}
});

test('configured identity, approval environments and destinations remain explicit', () => {
  assert.equal(config.schemaVersion,3);assert.equal(config.server.deployment.provider,'gcp');assert.equal(config.server.deployment.api,'little-say-api');
  assert.ok(config.profiles.production.approvalEnvironment);assert.equal(config.deployEnvironment,'gcp-production');
  const eas=JSON.parse(fs.readFileSync(path.join(root,'apps/mobile/eas.json')));
  assert.equal(eas.cli.version,'25.3.0');
  assert.equal(eas.cli.appVersionSource,'remote');
  assert.equal(eas.build.beta.autoIncrement,true);assert.equal(eas.build.production.autoIncrement,true);
  for (const profile of ['beta', 'production']) {
    assert.equal(config.profiles[profile].submit,true);
    assert.equal(eas.build[profile].distribution,'store');
    assert.equal(eas.build[profile].android.buildType,'app-bundle');
    assert.notEqual(eas.build[profile].ios?.simulator,true);
    assert.equal(eas.submit[profile].ios.ascAppId,'6826487372');
  }
  assert.equal(config.profiles.beta.approvalEnvironment,'internal');
  assert.equal(eas.build.beta.environment,'preview');assert.equal(eas.build.beta.channel,'beta');
  assert.deepEqual(eas.submit.beta.android,{track:'internal',releaseStatus:'completed'});
  assert.deepEqual(eas.submit.production.android,{track:'production',releaseStatus:'draft'});
});

test('beta native releases submit both platforms while compatible OTA releases skip submission', () => {
  const releaseConfig={...config,mobile:{...config.mobile,platforms:['android','ios']}};
  const observation={server:'server',family:'native',js:{android:'bundle',ios:'bundle'},fingerprints:{beta:{android:'android',ios:'ios'}}};
  const native=selectRelease(releaseConfig,'beta',observation);
  assert.equal(native.native,true);
  for(const platform of releaseConfig.mobile.platforms)assert.ok(native.operations.includes(`beta/submit/${platform}`));
  const history={mobile:{version:native.versions.mobile,family:observation.family},server:{version:native.versions.server},baselines:{'beta/deploy/server':{input:observation.server}}};
  for(const platform of releaseConfig.mobile.platforms){
    history.baselines[`beta/build/${platform}`]={runtime:native.runtime,fingerprint:observation.fingerprints.beta[platform]};
    history.baselines[`beta/js/${platform}`]={input:'previous-bundle'};
  }
  const ota=selectRelease(releaseConfig,'beta',observation,history);
  assert.equal(ota.native,false);assert.equal(ota.bump,'patch');assert.deepEqual(ota.ota,['android','ios']);
  assert.ok(ota.operations.every(operation=>!operation.includes('/submit/')));
});

test('prompt-only edits and root build files reach the intended release components', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'little-inputs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
  git('commit', '-q', '--allow-empty', '-m', 'base', '--author=Test <test@example.invalid>', '--no-gpg-sign');
  const inspect = () => JSON.parse(execFileSync(process.execPath, config.hook.slice(1), { cwd: root, encoding: 'utf8',
    input: JSON.stringify({ action: 'inspect', root: dir, source: 'HEAD', config }) }));
  let before = inspect();
  for (const file of ['prompts/shared/demo.json', 'prompts/server/demo.json', 'tsconfig.base.json', 'package.json', '.dockerignore']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), '{}');
    git('add', '-f', file);
    git('commit', '-qm', file);
    const after = inspect();
    assert.notEqual(after.server, before.server, file);
    for (const platform of ['android', 'ios']) assert.equal(after.js[platform] !== before.js[platform], !file.includes('server') && file !== '.dockerignore', file);
    before = after;
  }
  assert.equal(config.server.deployment.noStoreApi, true);
});
