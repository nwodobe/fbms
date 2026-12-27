/* RT & Villages regression tests. No database connection or writes. */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const source = fs.readFileSync('operations/field-buying.js', 'utf8');
const html = fs.readFileSync('operations/field-buying.html', 'utf8');
const norm = source.slice(source.indexOf('function normName('), source.indexOf('function normPhone('));
const helper = source.slice(source.indexOf('function rtClusterResolver('), source.indexOf("var rtTab = '"));
assert.ok(helper.startsWith('function rtClusterResolver('), 'Cluster resolver is missing');
const sandbox = {};
vm.runInNewContext(norm + helper + '\nthis.resolve = rtClusterResolver;', sandbox);
const clusters = [
  { code: 'BEOUMI', label: 'B\u00e9oumi', aliases: ['BEOUMI'] },
  { code: 'BOTRO', label: 'Botro', aliases: ['BOTRO'] },
  { code: 'BROBO', label: 'Brobo', aliases: ['BROBO'] },
  { code: 'DIABO', label: 'Diabo', aliases: ['DIABO'] },
  { code: 'DJEBONOUA', label: 'Dj\u00e9bonoua', aliases: ['DJEBONOUA', "N'DJEBONOUA", 'DJEBONOU', 'DJEBONOA'] },
  { code: 'SAKASSOU', label: 'Sakassou', aliases: ['SAKASSOU'] }
];
const c = {clusters, vm:{v1:{cluster_code:'DJEBONOUA', cluster:"N'DJEBONOUA"}}};
const before = JSON.stringify(c);
const resolve = sandbox.resolve(c);
let checked = 0;
for (const ref of clusters) {
  for (const alias of [ref.code, ref.label, ref.label.toLowerCase(), '  ' + ref.label + '  ', ...(ref.aliases || [])]) {
    assert.equal(resolve(alias), ref.code, alias); checked++;
    assert.equal(resolve({cluster:alias}), ref.code); checked++;
  }
  assert.equal(resolve({cluster_code:ref.code, cluster:'outdated label'}), ref.code); checked++;
}
for (const alias of ["N'Dj\u00e9bonoua", 'N\u2019DJEBONOUA', ' n djebonoua ']) {
  assert.equal(resolve(alias),'DJEBONOUA'); checked++;
}
for (const val of ['', null, undefined, {}]) {assert.equal(resolve(val), ''); checked++;}
assert.equal(resolve({village_id:'v1'}), 'DJEBONOUA'); checked++;
assert.equal(resolve({cluster_label:'B\u00e9oumi'}), 'BEOUMI'); checked++;
assert.notEqual(resolve('BEOUMI UNKNOWN'), 'BEOUMI'); checked++;
assert.equal(sandbox.resolve({clusters:[], vm:{}})(' b\u00e9oumi '), 'BEOUMI'); checked++;
assert.equal(JSON.stringify(c), before, 'No mutation of source data'); checked++;
const section = source.slice(source.indexOf('function renderRt(sub,'), source.indexOf('function rtToFarmer('));
assert.match(section, /return \[clusterOf\(x.code\), x.label\]/); checked++;
assert.ok(!section.includes('cluster === rtFilter.cluster')); checked++;
assert.equal((section.match(/return inCluster\(/g) || []).length, 6, 'All four tabs filter rows'); checked++;
assert.match(section, /rtFilter.cluster = clusterOf\(this.value\)/); checked++;
assert.match(source, /q\('aflp_clusters', 'code,label,zone_code,aliases,active'/); checked++;
assert.match(html, /field-buying\.js\?v=20261227-bilan-quotidien-1/); checked++;
console.log('rt-cluster-filter-static: ' + checked + ' assertions passed');

/* Bilan quotidien : tests isolés et fictifs, aucune connexion ni écriture. */
const dailySource = source.slice(source.indexOf('/* Bilan quotidien BM :'), source.indexOf('function renderPurchases(sub, farmerId)'));
assert.ok(dailySource.includes('function renderDailyBuying()'));
const ds={};
vm.runInNewContext(dailySource+'\nthis.model=dailyModel; this.read=dailyRead; this.sum=dailySum;', ds);
const cluster = v => ['BOTRO','BROBO'].includes(String(v||'').toUpperCase()) ? String(v).toUpperCase() : '';
const normalize = v => String(v||'').toUpperCase().trim();
const fixture = {
  "scopes": [
    {
      "rt_id": "rt1",
      "cluster_code": "BOTRO",
      "rt_name": "Demo A"
    },
    {
      "rt_id": "rt2",
      "cluster_code": "BROBO",
      "rt_name": "Demo B"
    }
  ],
  "purchases": [
    {
      "id": "p1",
      "rt_id": "rt1",
      "cluster": "BOTRO",
      "sourcing_channel": "AFLP_DIRECT",
      "poids_net": "595",
      "montant": "238000",
      "rejet": false,
      "numero_recu": "R1",
      "qualite_statut": "OK"
    },
    {
      "id": "p2",
      "rt_id": "rt2",
      "cluster": "BROBO",
      "sourcing_channel": "AFLP_DIRECT",
      "poids_net": "200",
      "montant": "80000",
      "rejet": false,
      "numero_recu": "",
      "qualite_statut": null,
      "prix_hors_bareme": true
    },
    {
      "id": "p3",
      "rt_id": "rt1",
      "cluster": "BROBO",
      "sourcing_channel": "AFLP_DIRECT",
      "poids_net": 600,
      "montant": 240000
    },
    {
      "id": "p4",
      "rt_id": "rt1",
      "cluster": "BOTRO",
      "sourcing_channel": "COOPERATIVE",
      "poids_net": 1000,
      "montant": 400000
    },
    {
      "id": "p5",
      "rt_id": "rt1",
      "cluster": "BOTRO",
      "poids_net": 100,
      "montant": 40000
    },
    {
      "id": "p6",
      "rt_id": "rt1",
      "cluster": "BOTRO",
      "sourcing_channel": "AFLP_DIRECT",
      "rejet": true,
      "poids_net": 100,
      "montant": 40000
    }
  ],
  "accounts": [
    {
      "rt_id": "rt1",
      "funding": 300000,
      "payments": 238000,
      "unpaid": 0,
      "documented_balance": 62000,
      "unmatched_purchases": 0,
      "paper_missing": 1
    },
    {
      "rt_id": "rt2",
      "funding": 100000,
      "payments": 0,
      "unpaid": 80000,
      "documented_balance": 100000,
      "unmatched_purchases": 0,
      "paper_missing": 0
    }
  ],
  "capacity": [
    {
      "rt_id": "rt1",
      "available": 62000
    },
    {
      "rt_id": "rt2",
      "available": 20000
    }
  ],
  "bags": [
    {
      "rt_id": "rt1",
      "cluster": "BOTRO",
      "vides": 20,
      "pleins": 8
    },
    {
      "rt_id": "rt2",
      "cluster": "BROBO",
      "vides": 0,
      "pleins": 2
    }
  ],
  "villages": [
    {
      "id": "v1",
      "village": "Village A",
      "cluster": "BOTRO"
    },
    {
      "id": "v2",
      "village": "Village B",
      "cluster": "BROBO"
    }
  ],
  "shipments": [
    {
      "id": "s1",
      "origin_type": "VILLAGE",
      "origin_id": "v1",
      "status": "DISPATCHED",
      "dispatched_qty_kg": 595,
      "document_ref": "BEV-01"
    },
    {
      "id": "s2",
      "origin_type": "VILLAGE",
      "origin_id": "v2",
      "status": "RECEIVED",
      "dispatched_qty_kg": 100,
      "document_ref": ""
    },
    {
      "id": "s3",
      "origin_type": "VILLAGE",
      "origin_id": "v2",
      "status": "DRAFT",
      "dispatched_qty_kg": 1000
    }
  ],
  "stock": [
    {
      "lot_id": "l1",
      "location_type": "VILLAGE",
      "location_label": "Village A",
      "balance_kg": 30,
      "lot_status": "SEALED"
    },
    {
      "lot_id": "l2",
      "location_type": "VILLAGE",
      "location_label": "Village B",
      "balance_kg": 100,
      "lot_status": "SEALED"
    }
  ]
};
const model = input => ds.model(input,cluster,normalize);
const m=model(fixture);
const row=id=>m.rtRows.find(r=>r.id===id);
const cr=code=>m.clusterRows.find(r=>r.code===code);
assert.equal(row('rt1').kg,595);
assert.equal(row('rt1').amount,238000);
assert.equal(row('rt1').count,1);
assert.equal(row('rt2').count,1);
assert.equal(m.unknown.purchase,1);
assert.equal(m.unknown.coop,1);
assert.equal(m.unknown.channel,1);
assert.equal(row('rt2').paid,0);
assert.equal(row('rt2').unpaid,80000);
assert.equal(row('rt2').available,20000);
assert.equal(row('rt1').available,62000);
assert.equal(row('rt2').missingReceipt,1);
assert.equal(row('rt2').quality,1);
assert.equal(row('rt2').price,1);
assert.equal(row('rt2').empty,0);
assert.equal(cr('BOTRO').villageStock,30);
assert.equal(cr('BROBO').villageStock,100);
assert.equal(cr('BROBO').dispatchKg,100);
assert.equal(cr('BROBO').shipments,1);
assert.equal(cr('BROBO').missingBev,1);
assert.ok(model({...fixture,capacity:[fixture.capacity[0]]}).rtRows.every(x=>x.available===null));
assert.equal(model({...fixture,bags:[fixture.bags[0]]}).rtRows.find(x=>x.id==='rt2').empty,null);
assert.ok(model({...fixture,purchases:null}).rtRows.every(x=>x.count===null&&x.amount===null));
assert.ok(model({...fixture,purchases:[]}).rtRows.every(x=>x.count===0&&x.amount===0));
assert.ok(model({...fixture,stock:[...fixture.stock,{lot_id:'l3',location_type:'VILLAGE',location_label:'unknown',balance_kg:5,lot_status:'SEALED'}]}).clusterRows.every(x=>x.villageStock===null));
assert.ok(model({...fixture,stock:[...fixture.stock,{lot_id:'l3',location_type:'VILLAGE',location_label:'Village A',balance_kg:5,lot_status:'CANCELLED'}]}).clusterRows.every(x=>x.villageStock===null));
assert.ok(model({...fixture,villages:[...fixture.villages,{id:'v3',village:'Village A',cluster:'BROBO'}]}).clusterRows.every(x=>x.villageStock===null));
assert.equal(model({...fixture,shipments:[...fixture.shipments,{id:'s4',origin_type:'VILLAGE',origin_id:'unknown',status:'DISPATCHED',dispatched_qty_kg:5,document_ref:'BEV'}]}).unknown.shipment,1);
assert.ok(!model({...fixture,purchases:[...fixture.purchases,fixture.purchases[0]]}).complete.purchases);
assert.equal(ds.sum([{x:1},{x:null}],'x',false,true),null);
assert.equal(ds.sum([{x:1},{x:true}],'x',false,true),null);
const fake=(records,reportedCount=records.length,change=false)=>({from(){return {select(){return this},order(){return this},range(a,b){return Promise.resolve({data:records.slice(a,b+1),count:reportedCount+(change&&a>0?1:0),error:null})}}}});
const pages=Array.from({length:1100},(_,i)=>({id:String(i)}));
assert.equal((await ds.read(fake(pages),'x','id',null,['id'],5000)).length,1100);
await assert.rejects(ds.read(fake(pages,1000),'x','id',null,['id'],500),/Lecture non exhaustive/);
await assert.rejects(ds.read(fake(pages,1100,true),'x','id',null,['id'],5000),/Lecture non exhaustive/);
assert.match(source,/if\(sub==='daily'\)return renderDailyBuying\(\)/);
assert.match(dailySource,/p\.actif!==true\|\|p\.role!=='Branch Manager'/);
assert.match(dailySource,/!cid\|\|!online\(\)/);
assert.ok(!/\.(insert|update|delete|upsert)\(/.test(dailySource));
assert.match(dailySource,/aflp_rt_cash_capabilities/);
assert.match(dailySource,/aflp_rt_cash_report/);
assert.match(dailySource,/aflp_rt_cash_available/);
assert.match(dailySource,/field_stock_balance_v/);
assert.match(dailySource,/field_shipments/);
assert.match(dailySource,/actualis|Actualis/);
console.log('bilan-quotidien-achats: 45 assertions synthétiques passées');

/* Entrée réelle du rendu via client et DOM fictifs : aucune donnée réelle. */
const renderHarness = `
let capCalls=0,reads=0,output='',handlers={},role='Branch Manager',isOnline=true;
var global={ANAGROCI_OFFLINE:{isOnline:()=>isOnline}};
var renderToken=1;
function render(){return renderDailyBuying()}
function campId(){return 'camp-demo'}
function campCode(){return '0002'}
function routeParts(){return ['purchases','daily']}
function currentRole(){return role}
function loadProfile(){return Promise.resolve({actif:true,role})}
function esc(v){return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function normName(v){return String(v||'').toUpperCase().trim()}
function rtClusterResolver(c){return v=>normName(v)}
function head(t,s,a){return '<h1>'+t+'</h1>'+s+(a||'')}
function skeletonPage(){return '<div>loading</div>'}
function paint(h){output=h}
function field(t,h){return '<label>'+t+'</label>'+h}
function selOptions(rows,v){return rows.map(x=>'<option value="'+x[0]+'">'+x[1]+'</option>').join('')}
function num(v){return String(v)}
function kpis(r){return r.map(x=>'<b>'+x[0]+': '+x[1]+'</b>').join('')}
function table(cols,rows){return '<table>'+cols.join('|')+rows.join('')+'</table>'}
var document={getElementById:id=>({addEventListener:(name,fn)=>{handlers[id]=fn}})};
var fixture=${JSON.stringify(fixture)};
var sources={aflp_clusters:[{code:'BOTRO',label:'Botro',aliases:[],active:true},{code:'BROBO',label:'Brobo',aliases:[],active:true}],villages_light_v:fixture.villages,achats:fixture.purchases,sacherie_ct_rt_stock:fixture.bags,field_shipments:fixture.shipments.filter(x=>x.status!=='DRAFT'),field_lots:[{id:'l1',campaign_id:'camp-demo',status:'SEALED'},{id:'l2',campaign_id:'camp-demo',status:'SEALED'}],field_stock_balance_v:fixture.stock};
var cl={from(name){reads++;return {select(){return this},eq(){return this},in(){return this},gte(){return this},lt(){return this},order(){return this},range(a,b){let data=sources[name];return Promise.resolve({data:data.slice(a,b+1),count:data.length,error:null})}}},rpc(name,args){capCalls++;return Promise.resolve({data:name==='aflp_rt_cash_capabilities'?{enabled:true,campaign_id:'camp-demo',scopes:fixture.scopes}:{accounts:name==='aflp_rt_cash_report'?fixture.accounts:fixture.capacity},error:null})}};
function client(){return Promise.resolve(cl)}
this.h={run:()=>renderDailyBuying(),get:()=>({capCalls,reads,output,handlers}),setRole:x=>role=x,setOnline:x=>isOnline=x};
`;
const rsbox={};
vm.runInNewContext(dailySource+renderHarness,rsbox);
await rsbox.h.run();
let rs=rsbox.h.get();
assert.ok(rs.output.includes('Demo A') && rs.output.includes('Demo B') && rs.output.includes('595 kg') && rs.output.includes('Disponible actuel') && rs.output.includes('BEV'));
const rReads=rs.reads,rCalls=rs.capCalls;
rs.handlers.dailyBuyingCluster.call({value:'BROBO'});
rs=rsbox.h.get();
assert.ok(!rs.output.includes('Demo A') && rs.output.includes('Demo B') && rs.reads===rReads && rs.capCalls===rCalls);
rsbox.h.setRole('Unit Head');
await rsbox.h.run();
rs=rsbox.h.get();
assert.ok(rs.output.includes('réservé au Branch Manager') && rs.reads===rReads && rs.capCalls===rCalls);
rsbox.h.setRole('Branch Manager');
rsbox.h.setOnline(false);
await rsbox.h.run();
rs=rsbox.h.get();
assert.ok(rs.output.includes('Connexion et campagne active nécessaires') && rs.reads===rReads && rs.capCalls===rCalls);
console.log('bilan quotidien: 4 scénarios de rendu fictif passés');

/* Deux jours, un seul BEV : le bilan courant n'est jamais une clôture historique. */
const replay={scopes:[{rt_id:'R-demo',cluster_code:'BOTRO',rt_name:'RT fictif'}],
 villages:[{id:'V-demo',village:'Village test',cluster:'BOTRO'}],
 accounts:[{rt_id:'R-demo',funding:520000,payments:320000,unpaid:0,documented_balance:150000,unmatched_purchases:0,paper_missing:0}],
 capacity:[{rt_id:'R-demo',available:150000}],bags:[{rt_id:'R-demo',cluster:'BOTRO',vides:113,pleins:10}],
 stock:[{lot_id:'L-demo',location_type:'VILLAGE',location_label:'Village test',balance_kg:200,lot_status:'RECEIVED'}]};
const dayA=model({...replay,purchases:[{id:'A-demo',rt_id:'R-demo',cluster:'BOTRO',sourcing_channel:'AFLP_DIRECT',poids_net:800,montant:320000,numero_recu:'R-demo',qualite_statut:'OK'}],
 shipments:[{id:'S-demo',origin_type:'VILLAGE',origin_id:'V-demo',status:'RECEIVED',dispatched_qty_kg:600,document_ref:'BEV-demo'}]});
const dayB=model({...replay,purchases:[],shipments:[]});
assert.equal(dayA.rtRows[0].kg,800);
assert.equal(dayB.rtRows[0].kg,0);
assert.equal(dayA.clusterRows[0].dispatchKg,600);
assert.equal(dayB.clusterRows[0].dispatchKg,0);
assert.equal(dayA.rtRows[0].balance,150000);
assert.equal(dayB.rtRows[0].balance,150000);
assert.equal(dayA.rtRows[0].empty,113);
assert.equal(dayB.rtRows[0].empty,113);
assert.equal(dayA.clusterRows[0].villageStock,200);
assert.equal(dayB.clusterRows[0].villageStock,200);
assert.match(dailySource,/\.eq\('date',day\)/);
assert.match(dailySource,/\.gte\('departed_at',day\+'T00:00:00Z'\)\.lt\('departed_at',next\.toISOString\(\)\)/);
assert.match(dailySource,/Avances attestées actuelles/);
assert.match(dailySource,/Stock théorique village actuel/);
console.log('bilan quotidien: 14 contrôles sur les deux jours et le libellé courant');
