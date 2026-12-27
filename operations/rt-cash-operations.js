/* STAGING ONLY: actual RPC connector for proof-based RT cash. No mock data or proof acceptance here.
 * Gate in field-buying.js requires live server capability; no browser opt-in.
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
 var token=++generation,cl=null,refreshSeq=0,state={cluster:'',rt:null,rts:[],tab:'home',page:0,query:'',report:null,capacity:null,rows:[],total:0,error:'',busy:false,pending:null};
 var tabs=[['home','Accueil'],['funding','Avances'],['purchase','Achats payés intégralement'],['return','Restitutions'],['history','Historique']];
 function live(){return token===generation&&String(global.location.hash||'').split('/')[0]==='#cash';}
 function online(){return ctx.online();}
 function leave(next){if(!live())return Promise.resolve();++generation;state.rts=[];state.rows=[];state.report=null;state.capacity=null;return next();}
 function rpc(name,args){if(!online())return Promise.reject(new Error('Hors connexion : aucune écriture ou preuve confirmée.'));return cl.rpc(name,args).then(function(r){if(r.error)throw new Error(r.error.message||'Lecture indisponible');return r.data;});}
 function safeWrite(kind){
  return ctx.role==='Unit Head'&&state.rt&&scopedRts().some(function(r){return r.rt_id===state.rt&&r.can_write===true&&(kind!=='PAYMENT'||r.can_payment===true)&&(kind!=='RETURN'||r.can_return===true);})&&online();
 }
 function applyCapability(cap){
  if(!cap||cap.campaign_id!==ctx.campaignId||cap.enabled!==true||!Array.isArray(cap.scopes)||!cap.scopes.length)return false;
  state.rts=cap.scopes.filter(function(r){return r&&r.rt_id&&r.cluster_code;});
  if(!state.rts.length)return false;
  if(state.cluster&&!state.rts.some(function(r){return r.cluster_code===state.cluster;}))state.cluster='';
  var scoped=scopedRts();
  if(state.rt&&!scoped.some(function(r){return r.rt_id===state.rt;}))state.rt=null;
  if(!state.rt&&ctx.role==='Unit Head')state.rt=scoped[0].rt_id;
  return true;
 }

 function scopedRts(){return state.rts.filter(function(r){return !state.cluster||r.cluster_code===state.cluster;});}
 function clusterLabel(code){return ({BEOUMI:'Béoumi',BOTRO:'Botro',BROBO:'Brobo',DIABO:'Diabo',DJEBONOUA:'N’Djébonoua',SAKASSOU:'Sakassou'})[code]||code;}
 function scopedRows(payload){
  if(!payload||!Array.isArray(payload.accounts))return null;
  var ids=scopedRts().map(function(r){return r.rt_id;}), rows=payload.accounts.filter(function(r){return r&&ids.indexOf(r.rt_id)>=0;});
  if(rows.length!==ids.length||new Set(rows.map(function(r){return r.rt_id;})).size!==ids.length)return null;
  return rows;
 }
 // Aggregate only the full, server-authorized per-RT response. Missing or
 // unestablished values stay unknown; never infer a zero from absent data.
 function strictSum(rows,key){
  if(!rows||!rows.length)return null;
  var total=0;
  for(var i=0;i<rows.length;i++){
   var v=rows[i][key];if(v==null||typeof v==='boolean'||String(v).trim()===''||!Number.isSafeInteger(Number(v)))return null;
   total+=Number(v);if(!Number.isSafeInteger(total))return null;
  }
  return total;
 }
 function clusterReport(report){
  var rows=scopedRows(report);if(!rows)return null;
  var result={rt_count:rows.length,accounts:rows};
  ['funding','payments','returns','paper_missing','unmatched_advances','unmatched_purchases','unpaid','drift','unrecorded_success','pending_returns'].forEach(function(k){result[k]=strictSum(rows,k);});
  if(Object.keys(result).some(function(k){return result[k]===null;}))return null;
  result.balance=strictSum(rows,'documented_balance');
  result.negative_accounts=rows.filter(function(a){return a.documented_balance!=null&&Number(a.documented_balance)<0;}).length;
  return result;
 }
 function clusterCapacity(capacity){
  var rows=scopedRows(capacity);if(!rows)return null;
  return {available:strictSum(rows,'available'),active_count:rows.filter(function(r){return r.enabled===true;}).length,accounts:rows};
 }
 function resetRead(){state.report=null;state.capacity=null;state.rows=[];state.total=0;}
 function tile(l,v,d){return '<div class="kpi"><small>'+esc(l)+'</small><b>'+esc(money(v))+'</b><span>'+esc(d)+'</span></div>';}
 function table(head,body){return '<div class="table-wrap"><table><thead><tr>'+head.map(function(h){return '<th>'+esc(h)+'</th>';}).join('')+'</tr></thead><tbody>'+ (body.length?body.join(''):'<tr><td colspan="'+head.length+'">Aucun résultat.</td></tr>')+'</tbody></table></div>';}
 function option(value,label,selected){return '<option value="'+esc(value)+'"'+(selected?' selected':'')+'>'+esc(label)+'</option>';}
 function field(label,id,type,extra){return '<div class="ops-field"><label for="'+id+'">'+esc(label)+'</label><input id="'+id+'" type="'+type+'" '+(extra||'')+'></div>';}
 function currentRows(){
  if(state.tab==='purchase'){
   return table(['Date','RT','Reçu','Montant achat','Mode déclaré','Preuve paiement','Référence preuve'],state.rows.map(function(r){return '<tr><td>'+esc(r.date)+'</td><td>'+esc(r.rt_id)+'</td><td>'+esc(r.numero_recu||'—')+'</td><td>'+esc(money(r.montant))+'</td><td>'+esc(r.mode_paiement||'—')+'</td><td>'+esc(({PROOF_RECORDED:'Paiement intégral attesté',PROOF_TO_REVIEW:'Preuve à contrôler',PARTIAL_CONFIRMED_ANOMALY:'Anomalie Finance partielle — non payé intégralement, à rapprocher',UNPAID_ATTESTED:'Impayé attesté',NOT_ESTABLISHED:'Engagé, non payé'})[r.payment_evidence]||'Non renseigné')+'</td><td>'+esc(r.payment_reference||'—')+(r.partial_evidence_amount!=null?' · preuve partielle hors FBMS : '+esc(money(r.partial_evidence_amount))+(r.partial_evidence_count>1?' ('+esc(r.partial_evidence_count)+' pièces à rapprocher)':''):'')+'</td></tr>';}));
  }
  return table(['Date','RT','Nature','Référence','Montant','Provenance','Carte papier'],state.rows.map(function(r){return '<tr><td>'+esc(r.transaction_date)+'</td><td>'+esc(r.rt_id)+'</td><td>'+esc(({FUNDING:'Avance Wave',PAYMENT:'Paiement',RETURN:'Restitution'})[r.kind]||r.kind)+'</td><td>'+esc(r.reference)+'</td><td>'+esc(money(r.amount_xof))+'</td><td>'+esc(r.proof_level==='PRODUCER_PAYMENT_ATTESTED'?'Paiement producteur attesté (Chef)':r.proof_level==='FINANCE_RETURN_ATTESTED'?'Réception Finance attestée (Chef)':r.proof_level==='OPERATOR_ATTESTED'?'Enregistré sur justificatif Finance (attestation Chef)':r.proof_level==='SOURCE_REGISTER_ATTESTED'?'Source attestée':'À contrôler')+'</td><td>'+esc(r.kind==='FUNDING'?(r.paper_reference||'À recueillir'):'—')+'</td></tr>';}));
 }
 function operationForm(){
  if(['funding','return','purchase'].indexOf(state.tab)<0||!state.rt)return '';
  var action=({funding:'FUNDING',return:'RETURN',purchase:'PAYMENT'})[state.tab];
  if(!safeWrite(action)){
   return '<div class="notice warn">'+esc(action==='FUNDING'?'Compte pilote en lecture seule.':'Collecte de la preuve en lecture seule jusqu’à validation de la procédure et du périmètre.')+'</div>';
  }
  var purchase=state.tab==='purchase',funding=state.tab==='funding',returning=state.tab==='return';
  var choices=state.rows.filter(function(r){return r.payment_evidence==='NOT_ESTABLISHED'||r.payment_evidence==='UNPAID_ATTESTED';});
  var select=purchase?'<div class="ops-field"><label for="rtCashPurchase">Achat existant (montant auto)</label><select id="rtCashPurchase">'+option('','Choisir un reçu')+choices.map(function(r){return option(r.id,(r.numero_recu||r.id)+' · '+money(r.montant));}).join('')+'</select></div>':field('Montant (FCFA)','rtCashAmount','number','min="1" step="1" required');
  var returnMethod=purchase?'<div class="ops-field"><label for="rtCashReturnMethod">Mode du paiement intégral</label><select id="rtCashReturnMethod" required><option value="">Choisir</option><option value="WAVE">Wave — transaction individuelle réussie</option><option value="CASH">Espèces — reçu d’achat signé</option></select></div>':returning?'<div class="ops-field"><label for="rtCashReturnMethod">Mode de réception Finance</label><select id="rtCashReturnMethod" required><option value="">Choisir</option><option value="WAVE">Wave — reçu par Finance</option><option value="CASH">Espèces — reçu Finance signé</option></select></div>':'';
  return '<section class="card"><h2>'+esc(funding?'Nouvelle avance':purchase?'Confirmer paiement producteur intégral':'Restitution reçue (preuve obligatoire)')+'</h2><p>'+esc(funding?'Recopiez le montant effectivement crédité au RT (hors frais), la date d’exécution et la référence individuelle Wave du justificatif Finance réussi. Pas de numéro de lot. Aucun contrôle Wave automatique.':returning?'Le RT remet directement à Finance, par Wave ou espèces. Recopiez montant effectivement reçu, date de réception et référence individuelle Wave réussie ou reçu Finance signé. Une copie du RT seule ne confirme pas la réception Finance. Pas de contrôle automatique.':'Choisir le reçu de l’achat exact : montant repris automatiquement. Attester paiement intégral effectif, référence individuelle Wave réussie ou reçu d’achat signé attestant la remise des espèces. Aucun partiel compté payé.')+'</p><form id="rtCashForm"><div class="ops-form-grid">'+select+
  returnMethod+field(funding?'Date réelle d’exécution':returning?'Date réelle de réception Finance':'Date réelle du paiement intégral','rtCashDate','date','value="'+dateNow()+'" required')+field(funding?'Référence individuelle Wave':returning?'Référence Wave ou reçu Finance signé':'Référence Wave ou numéro du reçu achat signé','rtCashRef','text','maxlength="200" required')+'</div>'+ (funding?'<label><input id="rtCashAttestation" type="checkbox" required> J’ai consulté le justificatif Finance : transfert réussi, RT, montant crédité hors frais, date d’exécution et référence individuelle concordants.</label>':returning?'<label><input id="rtCashAttestation" type="checkbox" required> J’ai consulté la preuve Finance de réception effective : transfert Wave reçu ou reçu espèces Finance signé (pas une copie du RT seule), RT, montant et date concordants.</label>':purchase?'<label><input id="rtCashAttestation" type="checkbox" required> J’ai consulté la preuve : le producteur a reçu le montant intégral de cet achat exact, référence Wave individuelle réussie ou reçu d’achat signé attestant remise des espèces.</label>':'')+'<div class="ops-actions"><button id="rtCashSave" class="btn primary" type="submit" '+(state.busy?'disabled':'')+'>'+esc(funding?'Enregistrer l’avance':purchase?'Confirmer paiement intégral':'Enregistrer la restitution reçue')+'</button></div></form></section>';
 }
 function paperForm(){
  if(!safeWrite('PAPER')||state.tab!=='funding')return '';
  var rows=state.rows.filter(function(r){return r.kind==='FUNDING'&&!r.paper_reference;});if(!rows.length)return '';
  return '<section class="card"><h2>Signature carte papier</h2><p>Suivi complémentaire : aucun effet sur le solde de l’avance Wave.</p><form id="rtPaperForm"><div class="ops-form-grid"><div class="ops-field"><label for="rtPaperEvent">Avance à compléter</label><select id="rtPaperEvent">'+option('','Choisir')+rows.map(function(r){return option(r.id,r.reference+' · '+money(r.amount_xof));}).join('')+'</select></div>'+field('Référence carte papier','rtPaperRef','text','required maxlength="200"')+'</div><button id="rtPaperSave" class="btn secondary" style="min-height:44px" type="submit" '+(state.busy?'disabled':'')+'>Signature recueillie</button></form></section>';
 }
 function render(){
  if(!live())return;
  var r=state.report,body='';
  var title=ctx.head('Caisse & Avances','Journal de preuves RT · pilote isolé');
  var nav='<div class="ops-actions" style="margin-bottom:14px">'+tabs.map(function(t){return '<button type="button" id="rtCashTab_'+t[0]+'" class="btn '+(state.tab===t[0]?'primary':'secondary')+'">'+esc(t[1])+'</button>';}).join('')+'</div>';
  var clubs=Array.from(new Set(state.rts.map(function(x){return x.cluster_code;}))).sort(function(a,b){return clusterLabel(a).localeCompare(clusterLabel(b),'fr');});
  var visibleRts=scopedRts();
  var pick='<div class="ops-form-grid"><div class="ops-field"><label for="rtCashCluster">Cluster</label><select id="rtCashCluster">'+option('','Tous les clusters autorisés',!state.cluster)+clubs.map(function(c){return option(c,clusterLabel(c)+' ('+state.rts.filter(function(r){return r.cluster_code===c;}).length+' RT)',state.cluster===c);}).join('')+'</select></div><div class="ops-field"><label for="rtCashScope">RT · campagne active</label><select id="rtCashScope">'+option('',ctx.role==='Branch Manager'?(state.cluster?'Tous les RT du cluster':'Tous les RT pilotes autorisés'):'Choisir un RT pilote',!state.rt)+visibleRts.map(function(x){return option(x.rt_id,(x.rt_name||x.rt_id)+' · '+clusterLabel(x.cluster_code),state.rt===x.rt_id);}).join('')+'</select></div></div>';
  if(state.tab==='home'){
   body='<section class="kpi-grid">'+tile('Argent reçu',r&&r.rt_count?r.funding:null,'Somme des preuves enregistrées')+tile('Achats payés intégralement',r&&r.rt_count?r.payments:null,'Paiements rapprochés')+tile('Argent rendu',r&&r.rt_count?r.returns:null,'Réceptions attestées')+tile('Solde documenté',r?r.balance:null,'Ouverture et preuves complètes requises')+'</section>';
   if(r)body+='<section class="card"><h2>À contrôler</h2><p>'+esc((r.unmatched_advances||0)+' avance(s) historique(s) sans preuve · '+(r.unmatched_purchases||0)+' achat(s) avec preuve à rapprocher · '+(r.unrecorded_success||0)+' preuve(s) à porter · '+(r.pending_returns||0)+' retour(s) en attente · '+(r.paper_missing||0)+' signature(s) papier à recueillir (non bloquant) · '+(r.drift||0)+' divergence(s) · '+(r.negative_accounts||0)+' compte(s) négatif(s) à examiner. Achats engagés non payés : '+money(r.unpaid))+'</p><p><b>Disponible pour nouveaux achats : '+esc(money(state.capacity&&state.capacity.available))+'</b> · Les achats engagés, même impayés, sont réservés une seule fois. Contrôle serveur activé uniquement pour les RT réconciliés du pilote.</p></section>';
  }else{
   body=(!state.rt?'<div class="notice info">Choisir un RT dans le périmètre sélectionné pour afficher ses mouvements.</div>':'')+operationForm()+paperForm()+'<section class="card"><form id="rtCashSearchForm"><div class="ops-form-grid">'+field('Recherche référence / date / RT','rtCashSearch','search','value="'+esc(state.query)+'"')+'</div><button class="btn secondary" style="min-height:44px" type="submit">Rechercher</button></form>'+currentRows()+'<div class="ops-actions"><button id="rtCashPrevious" class="btn secondary" type="button" '+(state.page===0?'disabled':'')+'>Précédent</button><span>'+esc(state.total)+' ligne(s) · page '+(state.page+1)+' / '+Math.max(1,Math.ceil(state.total/10))+'</span><button id="rtCashNext" class="btn secondary" type="button" '+((state.page+1)*10>=state.total?'disabled':'')+'>Suivant</button></div></section>';
  }
  ctx.paint(title+'<div class="notice warn"><b>Périmètre pilote contrôlé par le serveur.</b> Attestation Chef sur justificatif Finance ; aucune vérification Wave automatique ni compte RT.</div>'+(ctx.onDeclarations?'<div class="ops-actions"><button type="button" class="btn secondary" id="rtCashDeclarations">Déclarations de tous mes RT autorisés (lecture seule)</button></div>':'')+pick+nav+(state.error?'<div class="notice warn" role="status">'+esc(state.error)+'</div>':'')+body);
  bind();
 }
 function refresh(){
  var seq=++refreshSeq;
  if(!online()){state.error='Hors connexion : aucune écriture ni confirmation envoyée.';state.report=null;state.capacity=null;state.rows=[];state.total=0;render();return Promise.resolve();}
  var requested=state.rt,cluster=state.cluster,tab=state.tab,page=state.page,query=state.query;
  return rpc('aflp_rt_cash_capabilities',{p_campaign:ctx.campaignId}).then(function(cap){
    if(!live()||seq!==refreshSeq||cluster!==state.cluster||requested!==state.rt||tab!==state.tab||page!==state.page||query!==state.query)return;
    if(!applyCapability(cap)){state.report=null;state.capacity=null;state.rows=[];state.total=0;return leave(ctx.onCapabilityLost);}
    if(!state.rt&&ctx.role!=='Branch Manager'){state.report=null;state.capacity=null;state.rows=[];state.total=0;render();return;}
    var args={p_campaign:ctx.campaignId,p_rt:state.rt};
    var reads=[rpc('aflp_rt_cash_report',args),rpc('aflp_rt_cash_available',args)];
    if(state.rt&&state.tab!=='home')reads.push(rpc(state.tab==='purchase'?'aflp_rt_cash_purchases':'aflp_rt_cash_history',Object.assign({},args,{p_query:state.query,p_page:state.page},state.tab==='purchase'?{}:{p_kind:({funding:'FUNDING',return:'RETURN',history:'ALL'})[state.tab]})));
    var snapshot=state.cluster+'|'+state.rt+'|'+state.tab+'|'+state.page+'|'+state.query;
    return Promise.all(reads).then(function(rs){
     if(!live()||seq!==refreshSeq||snapshot!==state.cluster+'|'+state.rt+'|'+state.tab+'|'+state.page+'|'+state.query)return;
     if(state.cluster&&!state.rt){
      state.report=clusterReport(rs[0]);state.capacity=clusterCapacity(rs[1]);
      if(!state.report||!state.capacity)state.error='Lecture du cluster incomplète : actualiser pour obtenir les montants.';
     }else{state.report=rs[0];state.capacity=rs[1];}
     state.rows=rs[2]?rs[2].rows||[]:[];state.total=rs[2]?Number(rs[2].total||0):0;render();
    });
  }).catch(function(e){if(live()&&seq===refreshSeq){state.error=e.message;resetRead();state.rts=[];render();}});
 }
 function requestId(payload){
  var key=JSON.stringify(payload);
  if(!state.pending||state.pending.key!==key)state.pending={key:key,id:uuid()};
  return state.pending.id;
 }
 function submitEvent(event){
  event.preventDefault();if(!online()){state.error='Hors connexion : aucune écriture ni confirmation envoyée. Reconnectez-vous puis contrôlez le justificatif.';state.report=null;state.capacity=null;render();return;}if(!safeWrite(({funding:'FUNDING',return:'RETURN',purchase:'PAYMENT'})[state.tab])||state.busy)return;
  var purchase=state.tab==='purchase',row=purchase?state.rows.find(function(x){return x.id===val('rtCashPurchase');}):null;
  var amount=prm(purchase?(row&&row.montant):val('rtCashAmount')),date=val('rtCashDate'),ref=val('rtCashRef').trim();
  if(!amount||amount<=0||!date||!ref||(purchase&&!row)){state.error='Montant entier positif, date, référence et achat si nécessaire.';render();return;}
  var funding=state.tab==='funding',returning=state.tab==='return'; if((funding||returning||purchase)&&!(byId('rtCashAttestation')&&byId('rtCashAttestation').checked===true)){state.error=purchase?'Attestation du paiement producteur intégral requise.':'Attestation du justificatif Finance requise.';render();return;}
  var args={p_campaign:ctx.campaignId,p_rt:state.rt,p_kind:({funding:'FUNDING',return:'RETURN',purchase:'PAYMENT'})[state.tab],p_amount:amount,p_date:date,p_reference:ref,p_purchase:row?row.id:null};
  if(funding||returning||purchase){delete args.p_kind;if(!purchase)delete args.p_purchase;args.p_attested=true;args.p_document_reference=ref;if(returning||purchase){args.p_method=val('rtCashReturnMethod');if(['WAVE','CASH'].indexOf(args.p_method)<0){state.error='Mode de preuve requis.';render();return;}}}
  try{args.p_request=requestId(args);}catch(e){state.error=e.message;render();return;}
  state.busy=true;var save=byId('rtCashSave');if(save)save.disabled=true;
  return rpc(funding?'aflp_rt_cash_record_funding_attested':returning?'aflp_rt_cash_record_return_attested':'aflp_rt_cash_record_payment_attested',args).then(function(r){state.pending=null;state.error=r.status==='ALREADY_RECORDED'?'Mouvement déjà enregistré, aucun doublon.':funding?'Avance enregistrée sur justificatif Finance (attestation du Chef, sans vérification automatique).':returning?'Restitution enregistrée sur justificatif de réception Finance (attestation Chef).':'Paiement producteur intégral enregistré sur justificatif attesté (Chef).';}).catch(function(e){state.error=e.message;}).finally(function(){state.busy=false;return refresh();});
 }
 function submitPaper(event){
  event.preventDefault();if(!online()){state.error='Hors connexion : aucune écriture ni confirmation envoyée. Reconnectez-vous puis contrôlez le justificatif.';state.report=null;state.capacity=null;render();return;}if(!safeWrite('PAPER')||state.busy)return;
  var id=val('rtPaperEvent'),ref=val('rtPaperRef').trim();if(!id||!ref){state.error='Référence carte papier requise.';render();return;}
  var args={p_event:id,p_reference:ref};try{args.p_request=requestId(args);}catch(e){state.error=e.message;render();return;}
  state.busy=true;var save=byId('rtPaperSave');if(save)save.disabled=true;
  return rpc('aflp_rt_cash_mark_paper',args).then(function(){state.pending=null;state.error='Signature papier notée, sans effet financier.';}).catch(function(e){state.error=e.message;}).finally(function(){state.busy=false;return refresh();});
 }
 function bind(){
  on('rtCashDeclarations','click',function(){if(!state.busy&&ctx.onDeclarations)return leave(ctx.onDeclarations);});
  on('rtCashCluster','change',function(){
   if(state.busy){this.value=state.cluster;return;}
   state.cluster=this.value||'';state.rt=null;state.page=0;state.query='';state.error='';resetRead();render();return refresh();
  });
  on('rtCashScope','change',function(){
   if(state.busy){this.value=state.rt||'';return;}
   state.rt=this.value||null;state.page=0;state.query='';state.error='';resetRead();render();return refresh();
  });
  tabs.forEach(function(t){on('rtCashTab_'+t[0],'click',function(){state.tab=t[0];state.page=0;state.query='';state.error='';return refresh();});});
  on('rtCashSearchForm','submit',function(e){e.preventDefault();state.query=val('rtCashSearch');state.page=0;return refresh();});
  on('rtCashPrevious','click',function(){if(state.page>0){state.page--;return refresh();}});
  on('rtCashNext','click',function(){if((state.page+1)*10<state.total){state.page++;return refresh();}});
  on('rtCashForm','submit',submitEvent);on('rtPaperForm','submit',submitPaper);
 }
 if(!ctx.campaignId||!online()||['Unit Head','Branch Manager'].indexOf(ctx.role)<0){
  ctx.paint(ctx.head('Caisse & Avances','Pilote isolé')+'<div class="notice warn">Campagne active, connexion et rôle autorisé requis. Aucune saisie ni confirmation hors ligne.</div>');return Promise.resolve();
 }
 if(!applyCapability(ctx.capability))return leave(ctx.onCapabilityLost);
 return ctx.client().then(function(c){if(!c)throw new Error('Client indisponible');cl=c;return refresh();
 }).catch(function(e){state.error=e.message;render();});
}
global.ANAGROCI_RT_CASH_OPERATIONS={render:view};
})(window);
