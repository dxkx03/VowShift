import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { listRuns, readRun, stateRoot, validRunId } from './evidence.mjs';
import { assetTypes, pageAsset } from '../apps/site-assets.mjs';
import { createMemoryStudioBucket, handleStudioRequest } from '../apps/hosted/studio-session.mjs';

const webRoot = new URL('../apps/web/', import.meta.url);
const evidence = name => {
  const path = join(stateRoot, name);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};

export function createDashboard({host='127.0.0.1',readOnly=false} = {}) {
  let activeRun = null;
  const studioEnv = { BUCKET: createMemoryStudioBucket() };
  const canRun = ['localhost','127.0.0.1','::1'].includes(host) && !readOnly;
  return createServer(async (req,res) => {
    const send = (status, body, type='application/json') => {
      res.writeHead(status,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff',
        'referrer-policy':'no-referrer','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      const path = new URL(req.url,'http://localhost').pathname;
      if (path.startsWith('/api/studio/')) {
        const init = { method: req.method, headers: req.headers };
        if (!['GET','HEAD'].includes(req.method)) Object.assign(init, { body: Readable.toWeb(req), duplex:'half' });
        const request = new Request(new URL(req.url,'http://' + req.headers.host), init);
        const response = await handleStudioRequest(request,studioEnv);
        if (!response) return send(404,{error:'Studio route unavailable'});
        res.writeHead(response.status,Object.fromEntries(response.headers));
        return res.end(Buffer.from(await response.arrayBuffer()));
      }
      if (req.method === 'POST' && path === '/api/local-demo') {
        const authority = new URL('http://' + req.headers.host);
        const origin = req.headers.origin;
        if (!canRun || !['localhost','127.0.0.1','[::1]'].includes(authority.hostname) ||
            (origin && origin !== authority.origin) || req.headers['sec-fetch-site'] === 'cross-site') {
          return send(403,{error:'Local demo control is available on the loopback dashboard.'});
        }
        if (activeRun) return send(409,{id:activeRun,error:'A local run is in progress.'});
        activeRun = 'starting';
        try {
          const {runDemo} = await import('./demo.mjs');
          const task = runDemo({onStart: id => { activeRun = id; }});
          task.catch(() => {}).finally(() => {activeRun=null;});
          return send(202,{id:activeRun});
        } catch (error) { activeRun = null; throw error; }
      }
      if (req.method !== 'GET') return send(405,{error:'Method unavailable'});
      if (path === '/api/status') return send(200,{canRun,activeRun,governance:evidence('governance.json'),ledger:evidence('ledger.json'),discovery:evidence('discovery.json')});
      if (path === '/api/runs') return send(200,listRuns());
      const parts = path.split('/');
      if (parts[1] === 'api' && parts[2] === 'runs' && validRunId(parts[3] || '')) {
        const run = readRun(parts[3]);
        if (!run) return send(404,{error:'Run not found'});
        if (parts.length === 4) return send(200,run);
        if (parts.length === 5 && parts[4] === 'identities' && run.identities && process.env.ENS_SEPOLIA_RPC_URL) {
          const {ensClient,resolveAgent} = await import('../services/agent/discovery.mjs');
          const client = ensClient(process.env.ENS_SEPOLIA_RPC_URL);
          const [provider,verifier] = await Promise.all(['provider','verifier'].map(role => resolveAgent(client,run.identities[role].name,role)));
          return send(200,{provider,verifier});
        }
        if (parts.length === 5 && parts[4] === 'artifact' && run.measurement) {
          return send(200,run.measurement.rawArtifact,'application/json; charset=utf-8');
        }
        if (parts.length === 6 && parts[4] === 'receipt') {
          const entry = run.events.find(e => e.tx && e.tx.toLowerCase() === parts[5].toLowerCase());
          if (entry) return send(200,{network:run.network,chainId:run.chainId,receipt:entry.receipt,events:entry.logs});
        }
        return send(404,{error:'Evidence unavailable'});
      }
      const asset = pageAsset(path);
      if (asset) {
        const url = asset === 'studio-render.mjs' ? new URL('../services/provider/studio-render.mjs', import.meta.url) : new URL(asset,webRoot);
        if (existsSync(url)) return send(200,readFileSync(url),assetTypes[asset.split('.').at(-1)]);
      }
      return send(404,{error:'Not found'});
    } catch (error) {
      console.error('Dashboard request failed:', error.code || error.name);
      return send(500,{error:'Could not read this run.'});
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const host = process.env.HOST || '127.0.0.1', port = Number(process.env.PORT || 4173);
  const server = createDashboard({host,readOnly:process.env.READ_ONLY === '1'});
  server.on('error', error => {console.error(error.message);process.exitCode=1;});
  server.listen(port,host,() => console.log('Capacity Rights dashboard listening on http://' + host + ':' + server.address().port));
}
