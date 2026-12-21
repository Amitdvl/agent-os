import {lstat,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname,isAbsolute,join,resolve} from 'node:path';

export const assetHash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const validBuildId=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const required=['native.mjs','stop-policy.mjs','retirement.mjs','binding.json','extension/manifest.json','extension/target.js',
  'extension/browser-worker.js','extension/browser-content.js','extension/setup.js','extension/primary.js'];
const tunnel=['tunnel-proxy.mjs','tunnel.json','setup.ssh'];

// Refuse redirected leaves and parent directories while admitting ordinary installed hardlinks.
export async function regularAsset(path){
  if(!isAbsolute(path))throw Error('absolute asset path required');
  let current=resolve(path),leaf=true;
  while(true){
    const stat=await lstat(current);
    if(stat.isSymbolicLink()||(leaf?!stat.isFile():!stat.isDirectory()))throw Error('unsafe publisher asset');
    const parent=dirname(current);if(parent===current)break;current=parent;leaf=false;
  }
  return readFile(path);
}

// Independently pin the manifest and every installed asset before browser admission.
export async function verifyAssets(config){
  if(!isAbsolute(config.bridge??'')||!isAbsolute(config.packageManifest??'')||
    resolve(config.packageManifest)!==join(resolve(config.bridge),'assets.json')||
    !validBuildId(config.publisherBuildId)||!validBuildId(config.packageManifestSha256))
    throw Error('pinned publisher asset manifest required');
  const bytes=await regularAsset(config.packageManifest);
  if(assetHash(bytes)!==config.packageManifestSha256)throw Error('publisher asset manifest drift');
  const manifest=JSON.parse(bytes);
  if(manifest.schemaVersion!==1||manifest.buildId!==config.publisherBuildId||!Array.isArray(manifest.assets))
    throw Error('publisher asset build mismatch');
  const paths=manifest.assets.map(x=>x.path),expected=[...required,...(paths.includes('tunnel.json')?tunnel:[])].sort();
  if(JSON.stringify([...paths].sort())!==JSON.stringify(expected))throw Error('publisher asset coverage');
  for(const entry of manifest.assets){
    if(!validBuildId(entry.sha256)||assetHash(await regularAsset(join(config.bridge,entry.path)))!==entry.sha256)
      throw Error('publisher asset drift: '+entry.path);
  }
  const binding=JSON.parse(await regularAsset(join(config.bridge,'binding.json')));
  if(binding.buildId!==config.publisherBuildId)throw Error('publisher binding build mismatch');
  return manifest;
}
