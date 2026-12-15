import { createHash } from 'node:crypto';
import { readFile, realpath, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { checkBase } from './provenance.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export async function clearanceFor(config, sshConfig, reserve = 550000) {
  const { evidence, revision } = config;
  const path = resolve(evidence, 'current-release.json');
  const nativePath = resolve(await realpath(config.bridge), '..', 'evidence', 'current-release.json');
  if (!(await lstat(path)).isFile() || !(await lstat(nativePath)).isFile() || await realpath(path) !== await realpath(nativePath)) throw Error('Different clearance paths');
  const data = await readFile(path);
  const approval = JSON.parse(data);
  const keys = ['revision', 'previous', 'sourceConfig', 'priorVersion', 'editUrl', 'bridge', 'setupSshAlias'];
  if (approval.decision !== 'GO' || !keys.every(key => config[key] && approval[key] === config[key]) ||
      approval.private !== true || approval.branch !== 'main' || approval.repository !== 'Amitdvl/agent-os' ||
      approval.safeToUpdate !== true || !Number.isSafeInteger(approval.expires) ||
      approval.expires <= Date.now() + reserve || approval.expires > Date.now() + 900000 ||
      approval.sshSha256 !== digest(await readFile(sshConfig)) ||
      approval.reviewSha256 !== digest(await readFile(resolve(evidence, revision + '-review.json')))) {
    throw new Error('Missing or changed release clearance');
  }
  checkBase(config, approval.base);
  return digest(data);
}
