const root = document.querySelector('#workspace');
const notice = document.querySelector('#notice');
const views = { deal: 'Deal room', market: 'Market', verify: 'Verification', ledger: 'Agent ledger', trust: 'Trust' };
let runs = [], run = null, status = {}, selectedId, loading = false, launching = false, revision = 0;
let firstLoad = true, polling, refreshedIdentities, refreshingNames = false;
const observationHashes = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const short = (v, n = 7) => v ? String(v).length > 2*n+2 ? String(v).slice(0,n+2) + '…' + String(v).slice(-n) : String(v) : '—';
const code = v => '<span class="mono" title="' + esc(v) + '">' + esc(short(v)) + '</span>';
const api = suffix => '/api/runs/' + encodeURIComponent(run.id) + suffix;
const tab = () => Object.hasOwn(views, location.hash.slice(1)) ? location.hash.slice(1) : 'deal';
const dealAtPath = () => location.pathname.match(/^\/deal\/(0x[\da-f]{64})\/?$/i)?.[1]?.toLowerCase();
const formatDate = value => {
  if (value == null) return '—';
  const date = new Date(typeof value === 'string' && !/^\d+$/.test(value) ? value : Number(value) * 1000);
  return Number.isFinite(date.valueOf()) ? date.toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '—';
};
function credits(value, decimals=6) {
  if (value == null || !/^-?\d+$/.test(String(value))) return '—';
  const amount=BigInt(value), sign=amount<0n?'-':'', v=amount<0n?-amount:amount, scale=10n**BigInt(decimals);
  const fragment=String(v%scale).padStart(decimals,'0').replace(/0+$/,'');
  return sign+(v/scale).toLocaleString()+(fragment?'.'+fragment:'');
}
const pct = v => v == null ? '—' : Number(v) / 100 + '%';
const entry = () => run?.offers?.find(item => String(item.slotId)===String(run.slotId)) || run?.selection?.selected;
function tag(value,tone='') { return '<span class="tag '+tone+'">'+esc(value)+'</span>'; }
function details(rows) { return '<dl class="detail-list">'+rows.map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+v+'</dd></div>').join('')+'</dl>'; }
function card(title,body,action='',caption='') {
  return '<section class="card"><div class="card-head"><div><h2>'+esc(title)+'</h2>'+(caption?'<p>'+esc(caption)+'</p>':'')+'</div>'+action+'</div>'+body+'</section>';
}
function jsonDetails(title,data) {
  return '<details class="details"><summary>'+esc(title)+'</summary><pre>'+esc(JSON.stringify(data,null,2))+'</pre></details>';
}
function setNotice(message) { notice.innerHTML=message?'<div class="notice">'+esc(message)+'</div>':''; }
function localButton() {
  if (!status.canRun) return '';
  const unavailable = launching || status.activeRun;
  return '<button class="primary" data-action="start" '+(unavailable?'disabled':'')+'>'+ (unavailable?'Demo running…':'Run local demo') +'</button>';
}
function header(title,subtitle) {
  const chooser = runs.length?'<select id="run-select" aria-label="Select evidence run">'+runs.map(item=>'<option value="'+esc(item.id)+'" '+(item.id===selectedId?'selected':'')+'>'+esc(item.network+' · '+formatDate(item.createdAt))+'</option>').join('')+'</select>':'';
  return '<div class="title-row"><div><h1>'+esc(title)+'</h1><p class="subtitle">'+esc(subtitle)+'</p></div><div class="toolbar">'+chooser+(run?localButton():'')+'</div></div>';
}
function txLink(tx, label='Receipt') {
  if (!/^0x[0-9a-f]{64}$/i.test(tx || '')) return '';
  const explorer=({11155111:'https://sepolia.etherscan.io',84532:'https://sepolia.basescan.org'})[run.chainId];
  const path=explorer?explorer+'/tx/'+tx:api('/receipt/'+tx);
  return '<a href="'+esc(path)+'" target="_blank" rel="noopener">'+esc(label)+' ↗</a>';
}
function chooseStatus(state) {
  return tag(({running:'In progress',settled:'Settled',failed:'Failed'})[state] || state, state==='settled'?'good':state==='failed'?'bad':'');
}
function emptyCard(title,text,action='') {
  return '<section class="card empty"><h2>'+esc(title)+'</h2><p>'+esc(text)+'</p>'+action+'</section>';
}
function downloadButton(kind,label) { return '<button data-download="'+esc(kind)+'">'+esc(label)+'</button>'; }
function selectedListing(e) {
  const listed=e.logs?.find(l=>l.name==='OfferListed');
  return !listed || !run.slotId || String(listed.args.slotId)===String(run.slotId);
}
async function hashServiceObservations(events) {
  await Promise.all(events.filter(e => !e.tx && !e.hash).map(async event => {
    const record = JSON.stringify([event.time, event.kind, event.title, event.detail]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(record));
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    observationHashes.set(event, { algorithm: 'SHA-256', digest: hex, record });
  }));
}
function timeline() {
  const events=(run.events || []).filter(e=>e.kind!=='setup' && selectedListing(e));
  const body=events.length?'<ol class="timeline">'+events.map(e=>{
    const observation = observationHashes.get(e);
    const proof=e.tx?txLink(e.tx):e.hash?'<span title="'+esc(e.hash)+'">'+esc(short(e.hash))+'</span>':
      observation?jsonDetails('Observation record',observation):'';
    return '<li class="'+(e.tx?'chain ':'')+(e.logs?.some(l=>l.name==='Settled')?'settled':'')+'"><strong>'+esc(e.title)+'</strong><p>'+esc(e.detail)+'</p><div class="evidence"><time>'+esc(formatDate(e.time))+'</time><span>'+esc(e.tx?run.network:'Service evidence')+'</span>'+proof+'</div></li>';
  }).join('')+'</ol>':'<p class="pending">Waiting for the first signed listing.</p>';
  return card('Reservation timeline',body);
}
function plot(samples) {
  if (!samples?.length) return '<p class="pending">Sample timings appear when the verifier publishes its report.</p>';
  const width=480,height=125,left=38,right=12,top=12,bottom=23;
  const usable=samples.filter(s=>Number.isFinite(s.elapsedMs) && s.elapsedMs>=0);
  if (!usable.length) return '<p class="pending">No sample timings were recorded.</p>';
  // Bucket long reservations into at most 96 columns so every column has a readable width.
  const stride=Math.ceil(usable.length/96), groups=[];
  for(let i=0;i<usable.length;i+=stride) {
    const group=usable.slice(i,i+stride);
    groups.push({elapsed:group.reduce((n,s)=>n+s.elapsedMs,0)/group.length,ok:group.every(s=>s.status==='ok'),first:group[0].index,last:group.at(-1).index});
  }
  const maximum=Math.max(50,Math.ceil(Math.max(...groups.map(g=>g.elapsed))/50)*50);
  const inner=width-left-right, base=height-bottom, y=n=>base-(base-top)*n/maximum, step=inner/groups.length;
  let svg='<svg class="plot" viewBox="0 0 '+width+' '+height+'" role="img" aria-label="Actual verifier sample latency in milliseconds, in chronological order">';
  for(const tick of [0,0.5,1]) {
    const val=tick*maximum, pos=y(val);
    svg+='<line x1="'+left+'" x2="'+(width-right)+'" y1="'+pos+'" y2="'+pos+'" stroke="#d9e1d6" stroke-dasharray="'+(tick?'3 4':'0')+'"/><text x="'+(left-5)+'" y="'+(pos+3)+'" text-anchor="end">'+val+'</text>';
  }
  groups.forEach((g,i)=>{
    const h=Math.max(1,base-y(g.elapsed));
    const title=(g.first===g.last?'Sample '+(g.first+1):'Samples '+(g.first+1)+'–'+(g.last+1))+': '+g.elapsed.toFixed(1)+' ms';
    svg+='<rect x="'+(left+step*(i+0.18))+'" y="'+(base-h)+'" width="'+(step*.64)+'" height="'+h+'" fill="'+(g.ok?'#54855d':'#ab5a33')+'"><title>'+esc(title)+'</title></rect>';
  });
  svg+='<text x="'+left+'" y="'+(height-4)+'">First sample</text><text x="'+(width-right)+'" y="'+(height-4)+'" text-anchor="end">Last sample</text></svg>';
  return svg+'<div class="legend"><span><i></i>Success · milliseconds</span><span>'+(stride>1?'Mean per '+stride+' samples':samples.length+' samples')+(groups.some(g=>!g.ok)?' · <i class="loss"></i>Failure':'')+'</span></div>';
}
function benchmarkCard(link=true) {
  const measurement=run.measurement;
  const m=measurement?.report;
  if (run.settlement?.missingReport) return card('Reporting deadline','<p>The reporting window closed without an accepted verifier report. Escrow paid the full bond to the slot holder.</p>');
  const summary=m?'<div class="plot-metrics"><div><b>'+esc(m.measuredThroughput)+'</b><small>Jobs per second</small></div><div><b>'+pct(m.measuredAvailability)+'</b><small>Availability</small></div></div>':'';
  return card('Benchmark latency',plot(measurement?.artifact?.samples)+summary,link?'<a href="#verify">Inspect report →</a>':'','Verifier round-trip time for each controlled workload.');
}
function payoutCard() {
  const s=run.settlement;
  if (!s) return card('Bond distribution','<p class="pending">Awaiting an onchain settlement event.</p>');
  const rows=[['Buyer B payout',credits(s.payout)+' TCR'],['Provider funder refund',credits(s.refund)+' TCR'],...(s.missingReport?[['Settlement basis','Reporting deadline passed']]:[['Quality score',pct(s.qualityBps)],['Report hash',code(s.reportHash)]])];
  return card('Bond distribution',details(rows),txLink(run.events.find(e=>e.logs?.some(l=>l.name==='Settled'))?.tx));
}
function dealView() {
  const o=entry()?.offer;
  const resale=run.events?.flatMap(e=>e.logs || []).find(l=>l.name==='Resold');
  const metrics=[['Primary price',credits(o?.price),'TCR'],['Resale price',credits(resale?.args?.price),'TCR'],
    ['Funded bond',credits(o?.bondAmount),'TCR'],['Holder payout',credits(run.settlement?.payout),'TCR']];
  const hero='<section class="deal-head"><div class="deal-banner"><span class="context">'+esc(run.network)+' · '+(run.slotId?'Slot '+esc(run.slotId):'Reservation')+' · Test credits (TCR)</span>'+chooseStatus(run.status)+'</div><h2>'+esc(o?.machineClass || 'Preparing reservation')+'</h2><div class="metrics">'+metrics.map(([label,value,unit])=>'<div class="metric"><small>'+label+'</small><strong>'+esc(value)+' <span class="unit">'+unit+'</span></strong></div>').join('')+'</div></section>';
  const selected=entry(), contents=details([['Provider',esc(o?.providerName || '—')],['Region',esc(o?.region || '—')],['Start',esc(formatDate(o?.slotStart))],['End',esc(formatDate(o?.slotEnd))],['Holder',code(run.holder)],['Deal ID',code(run.dealId)],...(run.evidenceSource?[['Evidence source',esc(run.evidenceSource)]]:[])]);
  return hero+'<div class="grid"><div class="stack">'+timeline()+'</div><div class="stack">'+benchmarkCard()+payoutCard()+card('Signed reservation',contents+(selected?jsonDetails('Inspect signed terms',selected):''))+'</div></div>';
}
function marketView() {
  const offers=run.offers || [], ranked=run.selection?.ranked || [];
  let selection='';
  if (run.selection) {
    const rows=ranked.map(r=>'<tr><td>'+esc(r.slotId)+'</td><td>'+credits(r.price)+'</td><td>'+credits(r.bond)+'</td><td>'+pct(r.expectedDeliveryBps)+'</td><td>'+credits(r.netCost)+'</td><td>'+esc(r.dealId===run.selection.selected?.dealId?'Selected':'Eligible')+'</td></tr>').join('');
    const decision=run.selection;
    const mode=['apple','ollama'].includes(decision.decisionMode)?decision.model:
      decision.decisionMode==='deterministic-fallback'?'Rule-based fallback':'Rule-based comparison';
    const explanation=['apple','ollama'].includes(decision.decisionMode)?decision.rationale:
      [decision.modelStatus,decision.selected?.provenance || 'The evaluation has no eligible candidates.'].filter(Boolean).join('. ');
    const body='<div class="table-wrap"><table class="catalog"><thead><tr><th>Slot</th><th>Signed price, TCR</th><th>Funded bond, TCR</th><th>Scenario quality</th><th>Scenario net cost, TCR</th><th>Decision</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class="note">'+'<strong>'+esc(mode)+'.</strong> '+esc(explanation)+'</p>'+(['apple','ollama'].includes(decision.decisionMode)?'<p class="note">'+esc(decision.selected?.provenance)+'</p>':'')+jsonDetails('Inspect full RFQ decision',run.selection);
    selection='<div class="section-gap">'+card('Agent offer comparison',body,'','Eligible offers ranked by expected net cost per delivered unit.')+'</div>';
  }
  return selection+'<div class="offers">'+offers.map(item=>{
    const o=item.offer;
    return '<article class="card"><div class="offer-title"><h2>Slot '+esc(item.slotId)+'</h2>'+tag(String(item.slotId)===String(run.slotId)?'Selected':'Signed offer',String(item.slotId)===String(run.slotId)?'good':'')+'</div><p class="subtitle">'+esc(o.machineClass)+' · '+esc(o.region)+'</p><br>'+details([['Primary price',credits(o.price)+' TCR'],['Bond cap',credits(o.bondAmount)+' TCR'],['Window',esc(formatDate(o.slotStart))+' – '+esc(formatDate(o.slotEnd))],['Resale permitted',o.resaleAllowed?'Yes':'No'],['Provider',esc(o.providerName)]])+jsonDetails('Signed terms and provider signature',item)+'</article>';
  }).join('')+'</div>'+(offers.length?'':emptyCard('No listed slots yet','The signed offers appear here as their bonds are locked.'));
}
function verifyView() {
  const m=run.measurement, o=entry()?.offer, s=run.settlement;
  const recorded=m?details([['Verifier',code(run.actors?.verifier)],['Benchmark hash',code(m.report.benchmarkSpecHash)],['Artifact hash',code(m.report.reportHash)],['Throughput target',esc(o?.throughputThreshold)+' jobs/s'],['Availability target',pct(o?.availabilityThreshold)],['Signed window',esc(formatDate(m.report.windowStart))+' – '+esc(formatDate(m.report.windowEnd))]]) : s?.missingReport?'<p>The chain recorded a missing-report settlement.</p>':'<p class="pending">The report will appear after the slot ends.</p>';
  const actions=m?'<div class="actions details"><a class="button" href="'+api('/artifact')+'" target="_blank" rel="noopener">Open raw artifact ↗</a>'+downloadButton('report','Download signed report')+'</div>'+jsonDetails('Inspect benchmark manifest',m.artifact?.benchmarkManifest):'';
  const results=s?'<div class="table-wrap"><table class="balance-table"><thead><tr><th>Account</th><th>Before, TCR</th><th>After, TCR</th></tr></thead><tbody>'+[['holder','Buyer B'],['funder','Provider funder'],['escrow','Escrow']].map(([key,title])=>'<tr><td>'+title+'</td><td>'+credits(s.before?.[key])+'</td><td>'+credits(s.after?.[key])+'</td></tr>').join('')+'</tbody></table></div>':'<p class="pending">Awaiting balance reconciliation.</p>';
  return '<div class="grid"><div class="stack">'+benchmarkCard(false)+card('Signed verifier report',recorded+actions)+'</div><div class="stack">'+payoutCard()+card('Settlement balances',results)+card('Settlement formula',s?.missingReport?'<p class="note">After the signed reporting deadline the holder receives the entire funded bond.</p>':'<p class="note">Quality is throughput divided by the target, capped at one, multiplied by measured availability. The holder receives the lesser of the funded bond and the undelivered fraction of the primary price, rounded down in the smallest token unit.</p>')+'</div></div>';
}
function ledgerView() {
  const ledger=status.ledger;
  if (!Array.isArray(ledger?.rows)) return emptyCard('No Hedera ledger recorded','A paid RFQ evaluation and an independently purchased input appear here once their receipts reconcile with Hedera Mirror Node. Reservation sales and bond payments are recorded on the EVM.');
  const money=n=>credits(n,8)+' HBAR';
  const info=details([['Agent account',esc(ledger.agent)],['Network',esc(ledger.network)],['Period from, exclusive',esc(ledger.fromExclusive)],['Period to, inclusive',esc(ledger.throughInclusive)],['Starting balance',money(ledger.openingBalance)],['Ending balance',money(ledger.closingBalance)]]);
  const amounts=details([['External service revenue',money(ledger.externalRevenue)],['Purchased inputs',money(ledger.inputCost)],['Agent-paid fees',money(ledger.agentFees)],['Net earnings',money(ledger.net)],['Other balance changes',money(ledger.otherBalanceChanges)]]);
  const rows=ledger.rows.map(row=>{
    const link=/^https:\/\/hashscan\.io\/(?:testnet|mainnet)\/transaction\/[\d.-]+$/.test(row.hashScan)?'<a href="'+esc(row.hashScan)+'" target="_blank" rel="noopener">HashScan ↗</a>':'';
    const deal=/^0x[0-9a-f]{64}$/i.test(row.dealId || '')?'<a href="/deal/'+esc(row.dealId)+'">'+esc(short(row.dealId))+'</a>':'—';
    return '<tr><td>'+esc(row.kind)+'</td><td>'+deal+'</td><td>'+money(row.accountDelta)+'</td><td>'+money(row.agentFee)+'</td><td>'+esc(short(row.transactionId))+' '+link+'</td></tr>';
  }).join('');
  return '<div class="split section-gap">'+card('Account and period',info)+card('Economic result',amounts+(ledger.independenceBasis?'<p class="note">'+esc(ledger.independenceBasis)+'</p>':''))+'</div>'+card('Hedera transactions','<div class="table-wrap"><table class="catalog"><thead><tr><th>Activity</th><th>EVM deal</th><th>Account change</th><th>Agent fees</th><th>Receipt</th></tr></thead><tbody>'+rows+'</tbody></table></div>');
}
function identitiesView() {
  if (!run?.identities) return card('ENS discovery','<p class="note">This run used a directly configured provider endpoint. No ENS resolution was recorded.</p>');
  const live=refreshedIdentities?.runId===run.id?refreshedIdentities.value:null;
  const list=['provider','verifier'].map(role=>{
    const booked=run.identities[role], current=live?.[role];
    if (!booked) return '';
    const rows=[['Registered name',esc(booked.name)],['Signed identity',code(booked.address)],['Booked endpoint',esc(booked.records?.endpoint)]];
    if(current) rows.push(['Current endpoint',esc(current.records?.endpoint)],['Current identity',code(current.address)]);
    return '<div><h3>'+esc(role[0].toUpperCase()+role.slice(1))+'</h3><div class="details">'+details(rows)+jsonDetails('Inspect '+role+' records',current?.records || booked.records)+'</div></div>';
  }).join('');
  const action='<button data-action="names" '+(refreshingNames?'disabled':'')+'>'+(refreshingNames?'Resolving…':'Refresh ENS records')+'</button>';
  let history = '';
  const proof = status.discovery;
  if (proof?.runId === run.id && proof.market.toLowerCase() === run.contracts.market.toLowerCase()) {
    const phases = [['Before change',proof.before],['Changed endpoint',proof.after],['Restored endpoint',proof.restored]];
    const rows = phases.map(([label,row]) => [label,esc(new URL(row.endpoint).pathname)+' · Slot '+esc(row.slotId)+' · Block '+esc(row.resolverBlock)]);
    rows.push(['Change transaction',txLink(proof.changeTransaction)],['Restore transaction',txLink(proof.restoreTransaction)]);
    history = '<h3>Three fresh buyer requests</h3>'+details(rows)+jsonDetails('Inspect endpoint and offer evidence',proof);
  }
  return card('ENS discovery','<div class="split">'+list+'</div>'+history,action,'A new lookup can change how the next RFQ discovers the provider. Signed reservations retain their original terms.');
}
function governanceView(g) {
  if (!g?.allowed || !g?.rejected) return '<p class="note">A governed funding receipt and an onchain policy rejection are required to show Bloxchain enforcement.</p>';
  const link=hash=>{
    const host=({11155111:'sepolia.etherscan.io',84532:'sepolia.basescan.org'})[g.chainId];
    return host && /^0x[0-9a-f]{64}$/i.test(hash)?'<a target="_blank" rel="noopener" href="https://'+host+'/tx/'+esc(hash)+'">'+code(hash)+' ↗</a>':code(hash);
  };
  return details([['Proof network',esc(g.network)],['Governed account',code(g.account)],['Escrow',code(g.escrow)],['Slot',esc(g.slotId)],['Bond',credits(g.bondAmount)+' TCR'],['Allowed funding',link(g.allowed)],['Rejected call',link(g.rejected)],['Policy result',esc(g.rejection)]])+jsonDetails('Inspect governance transactions',g.transactions);
}
function trustView() {
  const o=entry()?.offer, governance=run?.governance || status.governance;
  const blocks=[
    ['Provider authority',o?'The provider signed the reservation with resale '+(o.resaleAllowed?'enabled':'disabled')+'. Its service checks the current holder and ownership version before granting access.':'Provider authority is established by signed resale terms and an access check against the current onchain holder.'],
    ['Measurement operator','The controlled CPU workload runs on the demo provider. A separately keyed, team-operated verifier measures delivery and signs the report. Its raw observations remain a trust assumption.'],
    ['Funded claim','Escrow holds a bond for each listed slot. Reported shortfalls use the primary price and the signed thresholds. A missing report after the deadline pays the holder the entire funded bond.'],
    ['Network boundary','The EVM settles reservation payments and claims. Hedera accounts for RFQ evaluation fees and input purchases. A deal ID correlates evidence across these two independent flows.'],
  ];
  let body='<div class="split section-gap">'+blocks.map(([t,p])=>'<section class="card trust"><h2>'+t+'</h2><p>'+esc(p)+'</p></section>').join('')+'</div>';
  const roles=run?.actors?Object.entries(run.actors).map(([k,v])=>[['Buyer A','Buyer B'][['buyerA','buyerB'].indexOf(k)] || k[0].toUpperCase()+k.slice(1),code(v)]):[];
  const gov=governanceView(governance);
  body+='<div class="split">'+card('Signing roles',roles.length?details(roles):'<p class="pending">Role addresses appear with a recorded run.</p>')+card('Governed funding',gov)+'</div>';
  if(run) body+='<div class="details">'+identitiesView()+'</div><div class="details actions">'+downloadButton('run','Download complete run')+'</div>';
  return body;
}
function render() {
  const view=tab(), title=views[view];
  document.title='Capacity Rights · '+title;
  for(const a of document.querySelectorAll('[data-tab]')) {
    if(a.dataset.tab===view) a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current');
  }
  const captions={deal:'Track ownership, delivered capacity and bond settlement.',market:'Inspect signed offers and the procurement agent’s selection.',verify:'Trace the verifier’s observations to the onchain payout.',ledger:'Reconcile paid evaluations, operating costs and account balances.',trust:'Inspect the parties and assumptions behind the reservation.'};
  const wasOpen=new Set([...root.querySelectorAll('details[open]')].map(el=>el.querySelector('summary')?.textContent));
  const previousFocus=document.activeElement?.id;
  let body;
  if(firstLoad) body=emptyCard('Loading evidence','Reading available runs and service status.');
  else if(view==='ledger') body=ledgerView();
  else if(view==='trust') body=trustView();
  else if(!run) {
    const wanted=dealAtPath();
    if(wanted && !selectedId) body=emptyCard('Deal not found','This workspace has no recorded execution for that deal ID.','<a class="button" href="/evidence">Open evidence workspace</a>');
    else if(loading) body=emptyCard('Loading run','Reading the selected run’s receipts and measurements.');
    else body=emptyCard('No reservation recorded',(status.canRun?'Run the local demonstration to list a bonded slot, transfer access, measure performance and settle a claim.':'Completed reservation runs published to this workspace will appear here.'),localButton());
  } else {
    body=({deal:dealView,market:marketView,verify:verifyView})[view]();
    if(run.status==='failed') body='<div class="notice"><strong>Run stopped.</strong>'+esc(run.error || 'The run ended before settlement. Recorded evidence remains available below.')+'</div>'+body;
  }
  root.innerHTML=header(title,captions[view])+body;
  for(const el of root.querySelectorAll('details')) if(wasOpen.has(el.querySelector('summary')?.textContent)) el.open=true;
  if(previousFocus==='run-select') document.getElementById('run-select')?.focus();
}
async function read(path, options) {
  const r=await fetch(path,{cache:'no-store',...options});
  if(!r.ok) {
    let reason='';
    try { reason=(await r.json()).error; } catch {}
    throw Object.assign(new Error(reason || 'Evidence service returned HTTP '+r.status),{status:r.status});
  }
  return r.json();
}
function schedule() {
  clearTimeout(polling);
  polling=setTimeout(refresh,(status.activeRun || run?.status==='running')?1200:12000);
}
async function refresh() {
  const ticket=++revision;
  try {
    const [updated,service]=await Promise.all([read('/api/runs'),read('/api/status')]);
    if(ticket!==revision) return;
    runs=updated; status=service;
    const wanted=dealAtPath();
    if(!selectedId) selectedId=(wanted?runs.find(r=>r.dealId?.toLowerCase()===wanted):runs[0])?.id;
    const data=selectedId?await read('/api/runs/'+encodeURIComponent(selectedId)):null;
    if(data?.events && globalThis.crypto?.subtle) await hashServiceObservations(data.events);
    if(ticket!==revision) return;
    run=data; firstLoad=false; loading=false; setNotice('');
    if (data?.dealId && !wanted) history.replaceState(null,'','/deal/'+encodeURIComponent(data.dealId)+(location.hash || ''));
    render();
  } catch(error) {
    if(ticket!==revision) return;
    firstLoad=false; loading=false;
    setNotice('Could not refresh evidence. '+error.message+' · Retrying automatically.');
    render();
  } finally { if(ticket===revision) schedule(); }
}
async function refreshNames() {
  if(!run?.identities || refreshingNames) return;
  const id=run.id;
  refreshingNames=true; render();
  try {
    const value=await read(api('/identities'));
    if(run?.id===id) refreshedIdentities={runId:id,value};
  } catch(error) {
    if(run?.id===id) setNotice('ENS lookup failed. '+error.message);
  } finally {refreshingNames=false;render();}
}
async function start() {
  if(launching || !status.canRun) return;
  launching=true; render();
  try {
    const r=await read('/api/local-demo',{method:'POST'});
    selectedId=r.id; run=null; loading=true;
    history.replaceState(null,'','/evidence#deal');
  } catch(error) {
    if(error.status===409) setNotice('Another local run is already in progress.');
    else {setNotice('Could not start the demo. '+error.message);return;}
  } finally {launching=false;render();}
  await refresh();
}
root.addEventListener('change',e=>{
  if(e.target.id==='run-select'){
    selectedId=e.target.value;run=null;refreshedIdentities=null;loading=true;
    const target=runs.find(r=>r.id===selectedId);
    history.replaceState(null,'',(target?.dealId?'/deal/'+encodeURIComponent(target.dealId):'/evidence')+location.hash);
    render();refresh();
  }
});
root.addEventListener('click',e=>{
  if(e.target.closest('[data-action="start"]')) return void start();
  if(e.target.closest('[data-action="names"]')) return void refreshNames();
  const button=e.target.closest('[data-download]');
  if(button && run) {
    const report=run.measurement;
    const data=button.dataset.download==='run'?run:report?{report:report.report,signature:report.signature}:null;
    if(!data) return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='capacity-rights-'+button.dataset.download+'-'+run.id+'.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
});
window.addEventListener('hashchange',()=>{render();document.getElementById('main')?.focus({preventScroll:true});});
void refresh();
