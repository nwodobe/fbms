import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const js=fs.readFileSync(new URL('../operations/field-buying.js',import.meta.url),'utf8');
const sop=fs.readFileSync(new URL('../shared/rt-sop-ledger.js',import.meta.url),'utf8');
const cashPilot=fs.readFileSync(new URL('../operations/rt-cash-operations.js',import.meta.url),'utf8');
const c='C-FICTIF',rt='RT-FICTIF';
const row=(id,montant,extra={})=>({id,local_id:'LOC-'+id,campaign_id:c,rt_id:rt,rt_nom:'RT TEST',cluster:'CLUSTER TEST',date:'2027-02-01',montant,...extra});
const avance=row('A1',500000,{statut:'Active',source:'Finance',motif:'Déclaration fictive',cycle_id:'CYCLE-TEST',cycle_statut:'OPEN'});
const achat=row('P1',320000,{statut_validation:'Validé',cash_statut:'Réconcilié',mode_paiement:'Wave',numero_recu:'RECU-TEST'});
const readDefault={reconciliations:[{id:'H1',rt_id:rt,statut:'Réconcilié',created_at:'2026-11-01T12:00:00Z'},{id:'H0',rt_id:rt,statut:'En attente',created_at:'2026-10-01T12:00:00Z'}],avances:[avance,row('A2',999999,{campaign_id:'ANCIENNE'}),row('A3',999,{statut:'Annulee'})],achats:[achat,row('P2',1000000,{campaign_id:'AUTRE'}),row('P3',999,{rejet:true})]};
function clean(s){return s.replace(/[\u00a0\u202f]/g,' ')}
export async function routeCash({data=readDefault,fail=false,offline=false,campaign=c,role='Branch Manager',stage=false,capability=null}={}){
 const nodes=new Map(),queries=[],rpcCalls=[];
 const node=id=>{if(!nodes.has(id))nodes.set(id,{innerHTML:'',textContent:'',value:'',listeners:{},addEventListener(evt,fn){this.listeners[evt]=fn;}});return nodes.get(id)};
 const client={rpc(name,args){rpcCalls.push({name,args});if(name==='aflp_rt_cash_capabilities')return Promise.resolve(capability?{data:capability}:{error:{message:'RPC absent'}});if(name==='aflp_rt_cash_report')return Promise.resolve({data:{rt_count:1,funding:100000,payments:0,returns:0,balance:100000}});if(name==='aflp_rt_cash_available')return Promise.resolve({data:{available:100000}});if(name==='aflp_rt_cash_history'||name==='aflp_rt_cash_purchases')return Promise.resolve({data:{rows:[],total:0}});throw Error('write RPC forbidden in route test');},from(table){let filters=[];const audit={table,filters};queries.push(audit);let b={
  select(cols){audit.cols=cols;return b;},eq(k,v){filters.push([k,v]);return b;},
  order(){return b;},range(){return b;},limit(){return b;},then(resolve,reject){return Promise.resolve(fail&&table==='achats'?{error:{message:'TEST panne'}}:{data:(data[table]||[]).filter(r=>filters.every(([k,v])=>r[k]===v))}).then(resolve,reject);}
 };return b}};
 const ctx={document:{readyState:'loading',addEventListener(){},getElementById:node},location:{hash:'#cash'},console,setTimeout,clearInterval,setInterval,
 ANAGROCI_AUTH:{profile:{role}},ANAGROCI_CAMPAIGN:{id:()=>campaign,code:()=> 'TEST-2027'},ANAGROCI_SUPABASE_URL:'http://127.0.0.1',ANAGROCI_SUPABASE_ANON:'synthetic-only',supabase:{createClient:()=>client}};
 if(offline)ctx.ANAGROCI_OFFLINE={isOnline:()=>false,getBundle(){throw Error('old cache must not be used')}};
 if(stage)ctx.ANAGROCI_RT_CASH_STAGE=true;
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext(sop,ctx);vm.runInContext(cashPilot,ctx);vm.runInContext(js,ctx);
 await ctx.ANAGROCI_OPS_ROUTE();
 return {html:clean(node('opsRouteView').innerHTML),root:()=>clean(node('opsRouteView').innerHTML),queries,rpcCalls,node,tab(name){node('cashAuditTab_'+name).listeners.click();},panel(){return clean(node('cashAuditPanel').innerHTML);},rows(){return clean(node('cashAuditResults').innerHTML);}};
}
let r=await routeCash(),n=0;
const check=(v,m)=>{assert.ok(v,m);n++};
check(r.html.includes('Caisse &amp; Avances')&&!r.html.includes('Rubrique indisponible'),'native route rendered');
check(r.queries.filter(q=>q.table!=='reconciliations').length===2&&r.queries.filter(q=>q.table!=='reconciliations').every(q=>q.filters.some(([k,v])=>k==='campaign_id'&&v===c)),'both queries explicitly scoped');
check(r.html.includes('500 000 FCFA')&&r.html.includes('320 000 FCFA'),'declarations shown');
check(!r.html.includes('180 000 FCFA'),'difference not represented as available');
check(!r.html.includes('999 999 FCFA')&&!r.html.includes('1 000 000 FCFA'),'old campaigns excluded');
check(r.html.includes('Solde financier RT</small><b>Non renseigné'),'balance unknown');
check(r.html.includes('Fonds restitués</small><b>Non renseigné'),'refund never falsely zero');
r.tab('purchase');check(r.rows().includes('RECU-TEST')&&r.rows().includes('Wave'),'existing evidence reference and mode visible');r.tab('home');
check(r.panel().includes('Cycles en cours déclarés : 1')&&r.panel().includes('RT à contrôler : 1'),'cycle and RT warning retained');
r.tab('history');check(r.rows().includes('État historique : Réconcilié')&&r.rows().includes('État historique : En attente')&&!r.rows().includes('Dernier état historique')&&r.rows().includes('campagne non établie'),'historical reconciliation explicit, not proof');r.tab('home');
check(r.queries.find(x=>x.table==='reconciliations').cols==='id,rt_id,statut,created_at','only historical status and date read');
check(r.html.includes('Achats réellement payés</small><b>Non renseigné'),'mode and reconciled do not prove payment');
r=await routeCash({fail:true});
check(r.html.includes('Lecture de caisse impossible')&&r.panel().includes('avances enregistrées : Non renseigné'),'read failure not zero');
r=await routeCash({offline:true});
check(r.queries.length===0&&r.html.includes('Hors connexion'),'no remote query or stale cache offline');
r=await routeCash({campaign:null});
check(r.queries.length===0&&r.html.includes('Campagne active non renseignée'),'absent campaign no unscoped query');
r=await routeCash({data:{avances:[],achats:[]}});
check(r.panel().includes('avances enregistrées : 0 FCFA')&&r.html.includes('Solde financier RT</small><b>Non renseigné'),'empty declaration not falsely available zero');
const many=Array.from({length:205},(_,i)=>row('PX-'+i,1,{numero_recu:'RECU-'+String(i).padStart(3,'0')}));
r=await routeCash({data:{avances:[],achats:many,reconciliations:[]}});
r.tab('purchase');
check(r.node('cashAuditResults').innerHTML.includes('RECU-099')&&!r.node('cashAuditResults').innerHTML.includes('RECU-100'),'page 1 up to 100 lines');
r.node('cashAuditNext').listeners.click();
check(r.node('cashAuditResults').innerHTML.includes('RECU-199')&&!r.node('cashAuditResults').innerHTML.includes('RECU-000'),'page 2 works');
r.node('cashAuditReceipt').value='RECU-204';
r.node('cashAuditReceipt').listeners.input();
check(r.node('cashAuditResults').innerHTML.includes('RECU-204')&&!r.node('cashAuditResults').innerHTML.includes('RECU-099'),'receipt lookup after first 100');
check(r.queries.length===3,'search/pagination cause no new queries');
check(['Accueil','Avances','Achats payés','Restitutions','Historique'].every(t=>r.html.includes('>'+t+'</button>')),'five tabs visible');
r.tab('return');check(r.panel().includes('Non renseigné')&&!r.panel().includes('0 FCFA'),'no false returns');
const manyA=Array.from({length:205},(_,i)=>row('AX-'+i,1,{source:'REF-'+String(i).padStart(3,'0')}));
r=await routeCash({stage:true,data:{avances:manyA.concat(row('B',100,{rt_id:'OTHER',rt_nom:'OTHER RT',source:'OTHER SOURCE'})),achats:many,reconciliations:[]}});
r.tab('advance');check(r.rows().includes('REF-099')&&!r.rows().includes('REF-100'),'advance paging');
r.node('cashAuditNext').listeners.click();check(r.rows().includes('REF-199'),'advance page 2');
r.node('cashAuditReceipt').value='REF-204';r.node('cashAuditReceipt').listeners.input();check(r.rows().includes('REF-204'),'advance search beyond first page');
r.node('cashAuditRt').value='OTHER';r.node('cashAuditRt').listeners.change();check(r.rows().includes('OTHER SOURCE')&&!r.rows().includes('REF-204'),'RT filter');
r.tab('purchase');check(!r.rows().includes('RECU-000'),'RT filter persists across tabs');
r.tab('history');check(r.rows().includes('OTHER SOURCE')&&!r.rows().includes('RECU-000'),'scope history');
r.node('cashAuditRt').value='';r.node('cashAuditRt').listeners.change();r.node('cashAuditReceipt').value='RECU-204';r.node('cashAuditReceipt').listeners.input();check(r.rows().includes('RECU-204'),'history search beyond page');
check(r.queries.length===3,'tabs, filters and searches only reuse authorized reads even with staging flag');
const cap={campaign_id:c,enabled:true,scopes:[{rt_id:rt,rt_name:'RT PILOTE',cluster_code:'A',can_write:true,can_payment:true,can_return:true}]};
r=await routeCash({capability:cap});check(r.root().includes('Tous les RT pilotes autorisés')&&!r.root().includes('id="rtCashSave"'),'BM no write despite manipulated can_write');
await r.node('rtCashDeclarations').listeners.click();check(r.root().includes('Tous les RT autorisés')&&r.root().includes('cashAuditOpenPilot'),'BM authorized declarations return path');
await r.node('cashAuditOpenPilot').listeners.click();check(r.root().includes('Tous les RT pilotes autorisés')&&r.rpcCalls.filter(x=>x.name==='aflp_rt_cash_capabilities').length>=4,'fresh capability on return');
r=await routeCash({capability:{...cap,campaign_id:'WRONG'}});check(r.root().includes('cashAuditTab_home')&&!r.root().includes('rtCashScope'),'wrong campaign denied');
r=await routeCash({offline:true,capability:cap});check(r.rpcCalls.length===0&&r.root().includes('Hors connexion'),'offline no capability request');
r=await routeCash({role:'RT',capability:cap});check(r.rpcCalls.length===0&&!r.root().includes('rtCashSave'),'RT no operational access');
console.log('Native #cash route DOM-double: '+n+' checks OK');
