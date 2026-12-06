import test from 'node:test';
import assert from 'node:assert/strict';
import { originalStudioOrigin, publicStudioOrigin, projectSetting } from '../packages/shared/config.mjs';
import { hostedClient } from '../scripts/hosted-client.mjs';
import { benchmarkSpecHash } from '../services/verifier/index.mjs';

const siteUrl='https://capacity.example';
const market='0x1111111111111111111111111111111111111111';
const identities={
  provider:{address:'0x2222222222222222222222222222222222222222',name:'capacity-provider.example.eth',records:{endpoint:siteUrl+'/provider-v2'}},
  verifier:{address:'0x3333333333333333333333333333333333333333',name:'capacity-verifier.example.eth',records:{endpoint:siteUrl+'/verifier'}},
};
const token='unit-test-ingest-token-only';

test('hosted bridge binds publication to configured site and compares live evidence with the signed report',async()=>{
  const calls=[];
  const measured={report:{slotId:'5'},signature:'test signature',artifact:{},rawArtifact:'{}',reportHash:'test hash'};
  const client=hostedClient({siteUrl,token,fetchImpl:async(url,options)=>{
    const path=url.pathname;
    assert.equal(url.origin,siteUrl);
    assert.equal(options.redirect,'error');
    if(options.method==='PUT') assert.equal(options.headers.authorization,'Bearer '+token);
    else assert.equal(options.headers.authorization,undefined);
    calls.push(path);
    if(path==='/provider-v2/benchmark') return Response.json({benchmarkSpecHash});
    if(path==='/verifier/identity') return Response.json({role:'verifier',chainId:'11155111',market,
      address:identities.verifier.address,endpoint:identities.verifier.records.endpoint,name:identities.verifier.name});
    if(path==='/ingest/capacity/config') return Response.json({ok:true});
    if(path==='/ingest/capacity/offers') {
      const {candidates}=JSON.parse(options.body);
      assert.equal(candidates[0].offer.price,'12000000');
      assert.equal(candidates[0].unused,undefined);
      return Response.json({ok:true,count:candidates.length+1});
    }
    if(path==='/ingest/capacity/reports/5') return Response.json({ok:true,reportHash:measured.reportHash});
    if(path==='/verifier/reports/5') return Response.json(measured);
    return Response.error();
  }});
  await assert.rejects(client.prepare({...identities,provider:{...identities.provider,records:{endpoint:'https://other.example/provider'}}}),/configured hosted/);
  assert.equal(calls.length,0);
  await client.prepare(identities);
  await client.configure(11155111n,market,identities);
  await client.publishOffers([{slotId:5,offer:{price:12_000_000n},signature:'test signature',unused:'extra data'}]);
  await client.publishReport(5,measured);
  assert.deepEqual(calls,['/provider-v2/benchmark','/ingest/capacity/config','/verifier/identity','/ingest/capacity/offers','/ingest/capacity/reports/5','/verifier/reports/5']);
});


test('original studio URLs resolve to Vowshift without sending the token to the retired host', async () => {
  const oldSite = projectSetting('SITE_URL', { CAPACITY_SITE_URL: originalStudioOrigin });
  assert.equal(oldSite, publicStudioOrigin);
  const roles = {
    provider: { ...identities.provider, records: { endpoint: originalStudioOrigin + '/provider-v2' } },
    verifier: { ...identities.verifier, records: { endpoint: originalStudioOrigin + '/verifier' } },
  };
  const calls = [];
  const bridge = hostedClient({ siteUrl: originalStudioOrigin, token, fetchImpl: async (url, options) => {
    assert.equal(url.origin, publicStudioOrigin);
    assert.equal(options.redirect, 'error');
    calls.push(url.pathname);
    if (url.pathname.endsWith('/benchmark')) return Response.json({ benchmarkSpecHash });
    if (url.pathname === '/ingest/capacity/config') return Response.json({ ok: true });
    return Response.json({ role: 'verifier', chainId: '11155111', market, name: roles.verifier.name,
      address: roles.verifier.address, endpoint: publicStudioOrigin + '/verifier' });
  } });
  await bridge.prepare(roles);
  await bridge.configure(11155111n, market, roles);
  assert.deepEqual(calls, ['/provider-v2/benchmark', '/ingest/capacity/config', '/verifier/identity']);
  roles.provider.records.endpoint = originalStudioOrigin + '.example/provider';
  await assert.rejects(bridge.prepare(roles), /configured hosted/);
});
