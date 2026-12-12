/** @file Verify dispatch-only release routing, isolated preview and infrastructure environments, and matching package, lockfile, and workflow pins. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import YAML from 'yaml';

const root = new URL('../../', import.meta.url);
const workflow = YAML.parse(fs.readFileSync(new URL('.github/workflows/release.yml', root), 'utf8'));
const development = YAML.parse(fs.readFileSync(new URL('.github/workflows/development.yml', root), 'utf8'));
const config = JSON.parse(fs.readFileSync(new URL('release.config.json', root), 'utf8'));

test('only Development runs on push and manual previews stay isolated', () => {
  assert.deepEqual(development.on.push.branches, ['master']);
  assert.deepEqual(development.on.workflow_dispatch.inputs.operation.options, ['build', 'update']);
  assert.equal(development.jobs.development.with.channel, undefined);
  assert.equal(config.development.channel, 'development');
  assert.deepEqual(config.development.platforms, ['android', 'ios']);
  assert.equal(config.development.promotionEnvironment, undefined);
});

test('both distribution profiles require an explicit dispatch with no legacy destination', () => {
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), ['profile', 'beta_run_id', 'override_reason', 'rebuild']);
  assert.deepEqual(inputs.profile.options, ['beta', 'production']);
  assert.equal(inputs.profile.default, 'beta');
  for (const key of Object.keys(inputs)) assert.equal(workflow.jobs.release.with[key], '${{ inputs.' + key + ' }}');
});

test('both delivery destinations review the same production Terraform workspace', () => {
  const infrastructure = config.terraform;
  assert.equal(infrastructure.directory, 'deploy/gcp');
  assert.ok(fs.existsSync(new URL(`${infrastructure.directory}/.terraform.lock.hcl`, root)));
  const releaseEnvironments = new Set([
    config.development.approvalEnvironment, config.deployEnvironment,
    ...Object.values(config.profiles).flatMap(profile => [profile.approvalEnvironment]),
  ]);
  assert.notEqual(infrastructure.planEnvironment, infrastructure.applyEnvironment);
  assert.ok(!releaseEnvironments.has(infrastructure.planEnvironment));
  assert.ok(!releaseEnvironments.has(infrastructure.applyEnvironment));
});

test('development, release, package and lock use the same immutable toolkit revision', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('package.json', root), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(new URL('package-lock.json', root), 'utf8'));
  const pin = pkg.devDependencies['@darkmachines-net/expo-release'].split('#')[1];
  assert.match(pin, /^[a-f0-9]{40}$/);
  for (const [name, job] of [['development', development.jobs.development], ['release', workflow.jobs.release]]) {
    assert.equal(job.uses, `darkmachines-net/expo-release-template/.github/workflows/${name}.yml@${pin}`);
  }
  assert.ok(lock.packages['node_modules/@darkmachines-net/expo-release'].resolved.endsWith('#' + pin));
});
