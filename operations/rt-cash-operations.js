/* STAGING ONLY: actual RPC connector for proof-based RT cash. No mock data or proof acceptance here.
 * Gate in field-buying.js remains false unless staging explicitly opts in.
 */
(function(global){
'use strict';
var generation=0;
function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(x){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x];});}
function prm(v){return Number.isSafeInteger(Number(v))&&String(v||'').trim()!==''?Number(v):null;}
function money(v){return v==null?'Non renseigné':new Intl.NumberFormat('fr-FR').format(Number(v))+' FCFA';}
function byId(id){return document.getElementById(id);}
function on(id,event,fn){var el=byId(id);if(el)el.addEventListener(event,fn);}
function val(id){var e=byId(id);return e?e.value:'';}
function dateNow(){return new Date().toISOString().slice(0,10);}
function uuid(){if(global.crypto&&typeof global.crypto.randomUUID==='function')return global.crypto.randomUUID();throw new Error('Appareil non compatible avec identifiant sécurisé.');}
function view(ctx){
 var token=++generation,cl=null,state={rt:null,rts:[],tab:'home',page:0,query:'',report:null,capacity:null,rows:[],total:0,error:'',busy:false,pending:null};
 var tabs=[['home','Accueil'],['funding','Avances'],['purchase','Achats payés'],['return','Restitutions'],['history','Historique']];
 function live(){return token===generation&&String(global.location.hash||'').split('/')[0]==='#cash';}
 function online(){return ctx.online();}
 function rpc(name,args){if(!online())return Promise.reject(new Error('Hors connexion : aucune écriture ou preuve confirmée.'));return cl.rpc(name,args).then(function(r){if(r.error)throw new Error(r.error.message||'Lecture indisponible');return r.data;});}
 function safeWrite(){return ctx.role==='Unit Head'&&state.rt&&state.rts.some(function(r){return r.rt_id===state.rt&&r.can_write===true;})&&online();}
 function tile(l,v,d){return '<div class="kpi"><small>'+esc(l)+'</small><b>'+esc(money(v))+'</b><span>'+esc(d)+'</span></div>';}
 function table(head,body){return '<div class="table-wrap"><table><thead><tr>'+head.map(function(h){return '<th>'+esc(h)+'</th>';}).join('')+'</tr></thead><tbody>'+ (body.length?body.join(''):'<tr><td colspan="'+head.length+'">Aucun résultat.</td></tr>')+'</tbody></table></div>';}
 function option(value,label,selected){return '<option value="'+esc(value)+'"'+(selected?' selected':'')+'>'+esc(label)+'</option>';}
 function field(label,id,type,extra){return '<div class="ops-field"><label for="'+id+'">'+esc(label)+'</label><input id="'+id+'" type="'+type+'" '+(extra||'')+'></div>';}
 function currentRows(){
  if(state.tab==='purchase'){
   return table(['Date','RT','Reçu','Montant achat','Mode déclaré','Preuve paiement','Référence preuve'],state.rows.map(function(r){return '<tr><td>'+esc(r.date)+'</td><td>'+esc(r.rt_id)+'</td><td>'+esc(r.numero_recu||'—')+'</td><td>'+esc(money(r.montant))+'</td><td>'+esc(r.mode_paiement||'—')+'</td><td>'+esc(({PROOF_RECORDED:'Preuve enregistrée',PROOF_TO_REVIEW:'Preuve à contrôler',UNPAID_ATTESTED:'Impayé attesté',NOT_ESTABLISHED:'Non renseigné'})[r.payment_evidence]||'Non renseigné')+'</td><td>'+esc(r.payment_reference||'—')+'</td></tr>';}));
  }
  return table(['Date','RT','Nature','Référence','Montant','Provenance','Carte papier'],state.rows.map(function(r){return '<tr><td>'+esc(r.transaction_date)+'</td><td>'+esc(r.rt_id)+'</td><td>'+esc(({FUNDING:'Avance Wave',PAYMENT:'Paiement',RETURN:'Restitution'})[r.kind]||r.kind)+'</td><td>'+esc(r.reference)+'</td><td>'+esc(money(r.amount_xof))+'</td><td>'+esc(r.proof_level==='OPERATOR_ATTESTED'?'Enregistré sur justificatif Finance (attestation Chef)':r.proof_level==='SOURCE_REGISTER_ATTESTED'?'Source attestée':'À contrôler')+'</td><td>'+esc(r.kind==='FUNDING'?(r.paper_reference||'À recueillir'):'—')+'</td></tr>';}));
 }
 function operationForm(){
  if(!safeWrite()||['funding','return','purchase'].indexOf(state.tab)<0)return '';
  var purchase=state.tab==='purchase',funding=state.tab==='funding';
  var choices=state.rows.filter(function(r){return r.payment_evidence==='NOT_ESTABLISHED'||r.payment_evidence==='UNPAID_ATTESTED';});
  var select=purchase?'<div class="ops-field"><label for="rtCashPurchase">Achat existant (montant auto)</label><select id="rtCashPurchase">'+option('','Choisir un reçu')+choices.map(function(r){return option(r.id,(r.numero_recu||r.id)+' · '+money(r.montant));}).join('')+'</select></div>':field('Montant (FCFA)','rtCashAmount','number','min="1" step="1" required');
  return '<section class="card"><h2>'+esc(funding?'Nouvelle avance':purchase?'Rapprocher une preuve de paiement (proposition à cadrer)':'Restitution reçue (preuve obligatoire)')+'</h2><p>'+esc(funding?'Recopiez le montant effectivement crédité au RT (hors frais), la date d’exécution et la référence individuelle Wave du justificatif Finance réussi. Pas de numéro de lot. Aucun contrôle Wave automatique.':'La référence doit correspondre à une trace source attestée. Un mode de paiement ou un simple numéro ne prouvent rien.')+'</p><form id="rtCashForm"><div class="ops-form-grid">'+select+
  field(funding?'Date réelle d’exécution':'Date réelle du mouvement','rtCashDate','date','value="'+dateNow()+'" required')+field(funding?'Référence individuelle Wave':'Référence preuve vérifiée','rtCashRef','text','maxlength="200" required')+'</div>'+ (funding?'<label><input id="rtCashAttestation" type="checkbox" required> J’ai consulté le justificatif Finance : transfert réussi, RT, montant crédité hors frais, date d’exécution et référence individuelle concordants.</label>':'')+'<div class="ops-actions"><button id="rtCashSave" class="btn primary" type="submit" '+(state.busy?'disabled':'')+'>'+esc(funding?'Enregistrer l’avance':purchase?'Rapprocher la preuve':'Enregistrer la restitution reçue')+'</button></div></form></section>';
 }
 function paperForm(){
  if(!safeWrite()||state.tab!=='funding')return '';
  var rows=state.rows.filter(function(r){return r.kind==='FUNDING'&&!r.paper_reference;});if(!rows.length)return '';
  return '<section class="card"><h2>Signature carte papier</h2><p>Suivi complémentaire : aucun effet sur le solde de l’avance Wave.</p><form id="rtPaperForm"><div class="ops-form-grid"><div class="ops-field"><label for="rtPaperEvent">Avance à compléter</label><select id="rtPaperEvent">'+option('','Choisir')+rows.map(function(r){return option(r.id,r.reference+' · '+money(r.amount_xof));}).join('')+'</select></div>'+field('Référence carte papier','rtPaperRef','text','required maxlength="200"')+'</div><button id="rtPaperSave" class="btn secondary" type="submit" '+(state.busy?'disabled':'')+'>Signature recueillie</button></form></section>';
 }
 function render(){
  if(!live())return;
  var r=state.report,body='';
  var title=ctx.head('Caisse & Avances','Journal de preuves RT · pilote isolé');
  var nav='<div class="ops-actions" style="margin-bottom:14px">'+tabs.map(function(t){return '<button type="button" id="rtCashTab_'+t[0]+'" class="btn '+(state.tab===t[0]?'primary':'secondary')+'">'+esc(t[1])+'</button>';}).join('')+'</div>';
  var pick='<div class="ops-form-grid"><div class="ops-field"><label for="rtCashScope">RT · campagne active</label><select id="rtCashScope">'+option('',ctx.role==='Branch Manager'?'Tous RT autorisés':'Choisir un RT',!state.rt)+state.rts.map(function(x){return option(x.rt_id,(x.rt_name||x.rt_id)+' · '+x.cluster_code,state.rt===x.rt_id);}).join('')+'</select></div></div>';
  if(state.tab==='home'){
   body='<section class="kpi-grid">'+tile('Argent reçu',r&&r.rt_count?r.funding:null,'Somme des preuves enregistrées')+tile('Achats payés',r&&r.rt_count?r.payments:null,'Paiements rapprochés')+tile('Argent rendu',r&&r.rt_count?r.returns:null,'Réceptions attestées')+tile('Solde documenté',r?r.balance:null,'Ouverture et preuves complètes requises')+'</section>';
   if(r)body+='<section class="card"><h2>À contrôler</h2><p>'+esc((r.unmatched_advances||0)+' avance(s) historique(s) sans preuve · '+(r.unmatched_purchases||0)+' achat(s) sans état établi · '+(r.unrecorded_success||0)+' preuve(s) à porter · '+(r.pending_returns||0)+' retour(s) en attente · '+(r.paper_missing||0)+' signature(s) papier à recueillir (non bloquant) · '+(r.drift||0)+' divergence(s) · '+(r.negative_accounts||0)+' compte(s) négatif(s) à examiner. Impayés attestés : '+money(r.unpaid))+'</p><p><b>Disponible pour nouveaux achats : '+esc(money(state.capacity&&state.capacity.available))+'</b> · Les achats engagés, même impayés, sont réservés une seule fois. Contrôle serveur activé uniquement pour les RT réconciliés du pilote.</p></section>';
  }else{
   body=operationForm()+paperForm()+'<section class="card"><form id="rtCashSearchForm"><div class="ops-form-grid">'+field('Recherche référence / date / RT','rtCashSearch','search','value="'+esc(state.query)+'"')+'</div><button class="btn secondary" type="submit">Rechercher</button></form>'+currentRows()+'<div class="ops-actions"><button id="rtCashPrevious" class="btn secondary" type="button" '+(state.page===0?'disabled':'')+'>Précédent</button><span>'+esc(state.total)+' ligne(s) · page '+(state.page+1)+' / '+Math.max(1,Math.ceil(state.total/10))+'</span><button id="rtCashNext" class="btn secondary" type="button" '+((state.page+1)*10>=state.total?'disabled':'')+'>Suivant</button></div></section>';
  }
  ctx.paint(title+'<div class="notice warn"><b>STAGING — non déployé.</b> Référence issue d’une source attestée ; aucun compte RT. Ni Wave ni Finance live n’est connecté dans ce pilote.</div>'+pick+nav+(state.error?'<div class="notice warn" role="status">'+esc(state.error)+'</div>':'')+body);
  bind();
 }
 function refresh(){
  if(!state.rt&&ctx.role!=='Branch Manager'){state.report=null;state.capacity=null;state.rows=[];state.total=0;render();return Promise.resolve();}
  var args={p_campaign:ctx.campaignId,p_rt:state.rt};
  var reads=[rpc('aflp_rt_cash_report',args),rpc('aflp_rt_cash_available',args)];
  if(state.tab!=='home')reads.push(rpc(state.tab==='purchase'?'aflp_rt_cash_purchases':'aflp_rt_cash_history',Object.assign({},args,{p_query:state.query,p_page:state.page},state.tab==='purchase'?{}:{p_kind:({funding:'FUNDING',return:'RETURN',history:'ALL'})[state.tab]})));
  var snapshot=state.rt+'|'+state.tab+'|'+state.page+'|'+state.query;
  return Promise.all(reads).then(function(rs){if(!live()||snapshot!==state.rt+'|'+state.tab+'|'+state.page+'|'+state.query)return;state.report=rs[0];state.capacity=rs[1];state.rows=rs[2]?rs[2].rows||[]:[];state.total=rs[2]?Number(rs[2].total||0):0;render();}).catch(function(e){if(live()){state.error=e.message;state.report=null;state.capacity=null;state.rows=[];state.total=0;render();}});
 }
 function requestId(payload){
  var key=JSON.stringify(payload);
  if(!state.pending||state.pending.key!==key)state.pending={key:key,id:uuid()};
  return state.pending.id;
 }
 function submitEvent(event){
  event.preventDefault();if(!online()){state.error='Hors connexion : aucune écriture ni confirmation envoyée. Reconnectez-vous puis contrôlez le justificatif.';state.report=null;state.capacity=null;render();return;}if(!safeWrite()||state.busy)return;
  var purchase=state.tab==='purchase',row=purchase?state.rows.find(function(x){return x.id===val('rtCashPurchase');}):null;
  var amount=prm(purchase?(row&&row.montant):val('rtCashAmount')),date=val('rtCashDate'),ref=val('rtCashRef').trim();
  if(!amount||amount<=0||!date||!ref||(purchase&&!row)){state.error='Montant entier positif, date, référence et achat si nécessaire.';render();return;}
  var funding=state.tab==='funding'; if(funding&&!(byId('rtCashAttestation')&&byId('rtCashAttestation').checked===true)){state.error='Attestation du justificatif Finance requise.';render();return;}
  var args={p_campaign:ctx.campaignId,p_rt:state.rt,p_kind:({funding:'FUNDING',return:'RETURN',purchase:'PAYMENT'})[state.tab],p_amount:amount,p_date:date,p_reference:ref,p_purchase:row?row.id:null};
  if(funding){delete args.p_kind;delete args.p_purchase;args.p_attested=true;args.p_document_reference=ref;}
  try{args.p_request=requestId(args);}catch(e){state.error=e.message;render();return;}
  state.busy=true;var save=byId('rtCashSave');if(save)save.disabled=true;
  return rpc(funding?'aflp_rt_cash_record_funding_attested':'aflp_rt_cash_record',args).then(function(r){state.pending=null;state.error=r.status==='ALREADY_RECORDED'?'Mouvement déjà enregistré, aucun doublon.':funding?'Avance enregistrée sur justificatif Finance (attestation du Chef, sans vérification automatique).':'Mouvement enregistré sur preuve attestée.';}).catch(function(e){state.error=e.message;}).finally(function(){state.busy=false;return refresh();});
 }
 function submitPaper(event){
  event.preventDefault();if(!online()){state.error='Hors connexion : aucune écriture ni confirmation envoyée. Reconnectez-vous puis contrôlez le justificatif.';state.report=null;state.capacity=null;render();return;}if(!safeWrite()||state.busy)return;
  var id=val('rtPaperEvent'),ref=val('rtPaperRef').trim();if(!id||!ref){state.error='Référence carte papier requise.';render();return;}
  var args={p_event:id,p_reference:ref};try{args.p_request=requestId(args);}catch(e){state.error=e.message;render();return;}
  state.busy=true;var save=byId('rtPaperSave');if(save)save.disabled=true;
  return rpc('aflp_rt_cash_mark_paper',args).then(function(){state.pending=null;state.error='Signature papier notée, sans effet financier.';}).catch(function(e){state.error=e.message;}).finally(function(){state.busy=false;return refresh();});
 }
 function bind(){
  on('rtCashScope','change',function(){state.rt=this.value||null;state.page=0;state.query='';state.error='';return refresh();});
  tabs.forEach(function(t){on('rtCashTab_'+t[0],'click',function(){state.tab=t[0];state.page=0;state.query='';state.error='';return refresh();});});
  on('rtCashSearchForm','submit',function(e){e.preventDefault();state.query=val('rtCashSearch');state.page=0;return refresh();});
  on('rtCashPrevious','click',function(){if(state.page>0){state.page--;return refresh();}});
  on('rtCashNext','click',function(){if((state.page+1)*10<state.total){state.page++;return refresh();}});
  on('rtCashForm','submit',submitEvent);on('rtPaperForm','submit',submitPaper);
 }
 if(!ctx.campaignId||!online()||['Unit Head','Branch Manager'].indexOf(ctx.role)<0){
  ctx.paint(ctx.head('Caisse & Avances','Pilote isolé')+'<div class="notice warn">Campagne active, connexion et rôle autorisé requis. Aucune saisie ni confirmation hors ligne.</div>');return Promise.resolve();
 }
 return ctx.client().then(function(c){if(!c)throw new Error('Client indisponible');cl=c;return rpc('aflp_rt_cash_rts',{p_campaign:ctx.campaignId});}).then(function(rows){
  state.rts=rows||[];state.rt=ctx.role==='Unit Head'&&state.rts.length?state.rts[0].rt_id:null;return refresh();
 }).catch(function(e){state.error=e.message;render();});
}
global.ANAGROCI_RT_CASH_OPERATIONS={render:view};
})(window);
