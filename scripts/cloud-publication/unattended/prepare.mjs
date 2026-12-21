import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assetHash} from './assets.mjs';
import {enrolledStopPath} from './stop-policy.mjs';

// Prepare an inspectable successor using the already installed extension identity.
export async function prepare(config,out){
  const stopPath=enrolledStopPath(config),stateDirectory=resolve(config.stateDirectory);
  if(!isAbsolute(out)||!isAbsolute(config.existingManifest))throw Error('absolute private paths');
  const prior=JSON.parse(await readFile(config.existingManifest,'utf8'));
  if(typeof prior.key!=='string'||prior.manifest_version!==3||
    !/^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}$/.test(config.setupUrl)||
    typeof config.sourceConfig!=='string'||typeof config.reviewer!=='string')throw Error('existing identity and scope required');
  const id=createHash('sha256').update(Buffer.from(prior.key,'base64')).digest('hex').slice(0,32)
    .replace(/./g,x=>'abcdefghijklmnop'[parseInt(x,16)]);
  const origin='chrome-extension://'+id+'/';
  await mkdir(out,{mode:0o700});
  await mkdir(join(out,'extension'),{mode:0o700});
  const write=(path,value)=>writeFile(path,value,{flag:'wx',mode:0o600});
  const manifest={manifest_version:3,name:prior.name,version:'2.0.0',key:prior.key,
    description:'Publish the configured private Agent OS setup and verify owned fresh tasks.',
    permissions:['nativeMessaging'],host_permissions:['https://chatgpt.com/*'],
    background:{service_worker:'browser-worker.js'},
    content_scripts:[{matches:['https://chatgpt.com/','https://chatgpt.com/local/*'],
      js:['target.js','browser-content.js'],run_at:'document_idle'}],
    web_accessible_resources:[{resources:['setup.js','primary.js'],matches:['https://chatgpt.com/*']}]};
  // Canonical source bytes and the complete target scope identify the loaded worker build.
  const sourceNames=['native.mjs','stop-policy.mjs','retirement.mjs','browser-worker.js','browser-content.js','setup.js','primary.js',
    ...(config.tunnel?['tunnel-proxy.mjs']:[])];
  const sources=await Promise.all(sourceNames.map(async name=>({name,
    sha256:assetHash((await readFile(new URL(name,import.meta.url),'utf8')).replace(/\r\n/g,'\n'))})));
  const buildId=assetHash(JSON.stringify({schemaVersion:1,sources,manifest,scope:{origin,
    task:config.setupUrl,sourceConfig:config.sourceConfig,reviewer:config.reviewer,stopPath,stateDirectory,
    bridge:config.bridge,tunnel:config.tunnel,knownHostsFile:config.knownHostsFile,
    sshAlias:config.sshAlias,sshHostKeyAlias:config.sshHostKeyAlias,node:config.tunnel?process.execPath:undefined}}));
  await write(join(out,'extension','manifest.json'),JSON.stringify(manifest,null,2));
  await write(join(out,'extension','target.js'),'const task='+JSON.stringify(config.setupUrl)+';\nconst publisherBuildId='+JSON.stringify(buildId)+';\n');
  for(const name of ['browser-worker.js','browser-content.js','setup.js','primary.js'])
    await copyFile(new URL(name,import.meta.url),join(out,'extension',name),1);
  await copyFile(new URL('native.mjs',import.meta.url),join(out,'native.mjs'),1);
  await copyFile(new URL('stop-policy.mjs',import.meta.url),join(out,'stop-policy.mjs'),1);
  await copyFile(new URL('retirement.mjs',import.meta.url),join(out,'retirement.mjs'),1);
  if(config.tunnel){
    if(!/^ccarenv_b64_[A-Za-z0-9_-]+$/.test(config.tunnel.runtimeId??'')||
      config.tunnel.packageFamily!=='OpenAI.Codex_2p2nqsd0c76g0'||
      !isAbsolute(config.bridge??'')||!isAbsolute(config.knownHostsFile??'')||
      !/^[A-Za-z0-9._-]+$/.test(config.sshAlias??'')||
      !/^[A-Za-z0-9._-]+$/.test(config.sshHostKeyAlias??'')||
      /[%"\r\n]/.test(config.bridge+config.knownHostsFile+process.execPath))throw Error('Exact tunnel enrollment required');
    await copyFile(new URL('tunnel-proxy.mjs',import.meta.url),join(out,'tunnel-proxy.mjs'),1);
    await write(join(out,'tunnel.json'),JSON.stringify({...config.tunnel,port:22}));
    const quote=value=>'"'+value.replace(/\\/g,'/')+'"';
    const profile=['Host '+config.sshAlias,'    User agent','    Port 22',
      '    HostKeyAlias '+config.sshHostKeyAlias,'    BatchMode yes','    StrictHostKeyChecking yes',
      '    GlobalKnownHostsFile none','    UpdateHostKeys no','    ConnectTimeout 12',
      '    UserKnownHostsFile '+quote(config.knownHostsFile),
      '    ProxyCommand '+quote(process.execPath)+' '+quote(join(config.bridge,'tunnel-proxy.mjs'))+' '+quote(join(config.bridge,'tunnel.json')),''].join('\n');
    await write(join(out,'setup.ssh'),profile);
  }
  await write(join(out,'binding.json'),JSON.stringify({origin,task:config.setupUrl,
    sourceConfig:config.sourceConfig,reviewer:config.reviewer,stopPath,stateDirectory,buildId},null,2));
  const assetNames=['native.mjs','stop-policy.mjs','retirement.mjs','binding.json','extension/manifest.json','extension/target.js',
    'extension/browser-worker.js','extension/browser-content.js','extension/setup.js','extension/primary.js',
    ...(config.tunnel?['tunnel-proxy.mjs','tunnel.json','setup.ssh']:[])];
  const assets=await Promise.all(assetNames.map(async path=>({path,sha256:assetHash(await readFile(join(out,path)))})));
  const manifestPath=join(out,'assets.json'),assetBytes=JSON.stringify({schemaVersion:1,buildId,assets},null,2);
  await write(manifestPath,assetBytes);
  return {id,origin,out,existingManifest:config.existingManifest,
    publisherBuildId:buildId,packageManifest:join(config.bridge??out,'assets.json'),
    packageManifestSha256:assetHash(assetBytes),preparedManifest:manifestPath,
    permissions:manifest.permissions,matches:manifest.content_scripts[0].matches};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [configPath,out]=process.argv.slice(2);
  if(!isAbsolute(configPath??''))throw Error('private config path');
  console.log(JSON.stringify(await prepare(JSON.parse(await readFile(configPath,'utf8')),out)));
}
