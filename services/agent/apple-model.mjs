import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function appleSelection(candidates) {
  if (process.platform !== 'darwin') throw new Error('Apple Foundation Models requires macOS.');
  const moduleCache = join(tmpdir(), 'capacity-rights-swift-modules');
  await mkdir(moduleCache,{ recursive:true, mode:0o700 });
  // The subprocess receives only the OS environment needed for the Swift system
  // runtime. API credentials and wallet roles remain in the parent process.
  const env = Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL','USER','LOGNAME'].filter(
    name=>process.env[name]!==undefined).map(name=>[name,process.env[name]]));
  const script = fileURLToPath(new URL('./native/SelectOffer.swift',import.meta.url));
  return new Promise((resolve,reject)=>{
    const child = execFile('/usr/bin/swift',['-module-cache-path',moduleCache,script], {
      env,timeout:35_000,maxBuffer:64*1024,encoding:'utf8',
    },(error,stdout)=>{
      if (error) return reject(new Error('Apple Foundation Models is unavailable or generation did not complete.'));
      try {resolve(JSON.parse(stdout));} catch {reject(new Error('Invalid Apple Foundation Models response.'));}
    });
    child.stdin.on('error',reject);
    child.stdin.end(JSON.stringify(candidates));
  });
}
