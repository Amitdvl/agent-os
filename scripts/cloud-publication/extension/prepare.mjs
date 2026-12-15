import {generateKeyPairSync, createHash} from 'node:crypto';
import {readFileSync, writeFileSync, mkdirSync, copyFileSync} from 'node:fs';
import {join, isAbsolute} from 'node:path';
const [config, out] = process.argv.slice(2);
if (!isAbsolute(out) || !isAbsolute(config)) throw Error('Use private absolute paths');
const {editUrl} = JSON.parse(readFileSync(config,'utf8'));
if (!/^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}(\?hostId=local)?$/.test(editUrl)) throw Error('Task URL');
const task = editUrl.split('?')[0];
const key = generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'});
const id = createHash('sha256').update(key).digest('hex').slice(0,32).replace(/./g,x=>'abcdefghijklmnop'[parseInt(x,16)]);
const origin = 'chrome-extension://'+id+'/';
mkdirSync(out);
const ext = join(out,'extension');
mkdirSync(ext);
const save = (file, content) => writeFileSync(file, content, {flag:'wx'});
save(join(ext,'target.js'),'const task = '+JSON.stringify(task)+';\n');
for (const name of ['worker.js','task.js']) copyFileSync(new URL(name,import.meta.url),join(ext,name));
save(join(ext,'manifest.json'),JSON.stringify({
  manifest_version:3, name:'Agent OS Cloud Publisher', version:'1.0.0',key:key.toString('base64'),
  description:'Connect the configured Agent OS task to the local release helper.',
  permissions:['nativeMessaging'],background:{service_worker:'worker.js'},
  content_scripts:[{matches:[task,task+'?hostId=local'],js:['target.js','task.js'],run_at:'document_idle'}]
},null,2));
copyFileSync(new URL('native.mjs',import.meta.url),join(out,'native.mjs'));
save(join(out,'binding.json'),JSON.stringify({origin, task}));
if (/[%"\r\n]/.test(out+process.execPath)) throw Error('Unsupported path');
save(join(out,'host.cmd'),'@echo off\r\n"'+process.execPath+'" "'+join(out,'native.mjs')+'" "%~1"\r\n');
save(join(out,'host.json'),JSON.stringify({
  name:'local.agent_os.publisher',description:'Agent OS local release helper',type:'stdio',
  path:join(out,'host.cmd'),allowed_origins:[origin]
},null,2));
console.log(JSON.stringify({id,ext}));
