import {lstatSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute,join,resolve} from 'node:path';

// One enrolled directory owns STOP; explicit alternate paths and redirected roots fail closed.
export function enrolledStopPath(config,binding){
  if(!isAbsolute(config?.stateDirectory??''))throw Error('Canonical enrolled stateDirectory required');
  const state=resolve(config.stateDirectory);
  let current=state;
  while(true){
    const info=lstatSync(current);
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('Redirected enrolled stateDirectory');
    const parent=dirname(current);if(parent===current)break;current=parent;
  }
  if(realpathSync(state)!==state)throw Error('Noncanonical enrolled stateDirectory');
  const stop=join(state,'STOP');
  if(config.stopPath!==undefined&&(!isAbsolute(config.stopPath)||resolve(config.stopPath)!==stop))throw Error('STOP differs from enrolled stateDirectory');
  if(binding&&(binding.stateDirectory!==state||binding.stopPath!==stop))throw Error('Existing STOP binding requires explicit reviewed migration');
  return stop;
}

// Any leaf, directory or dangling link at STOP revokes; unreadable state is never treated as absent.
export function stopRequested(stop){
  try{lstatSync(stop);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}
}
