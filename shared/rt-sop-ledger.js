/* FBMS AFLP RT SOP 2027 - deterministic read-only accounting helpers.
 * Does not create financial transactions or validate purchases.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ANAGROCI_RT_SOP = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';
  function amount(v) { var n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; }
  function status(v) { return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase(); }
  function purchaseState(p) {
    if (!p || p.rejet === true || /^(REJETE|ANNULE|VOID)$/.test(status(p.statut_validation))) return 'REJECTED';
    var s = status(p.statut_validation);
    if (p.validated_by && p.validated_at && status(p.validated_by_role) === 'UNIT HEAD' && /^(VALIDE|VALIDEE|APPROUVE|APPROUVEE|ACCEPTE|ACCEPTEE|CONFIRME|CONFIRMEE)$/.test(s)) return 'VALIDATED';
    return 'PENDING';
  }
  function fundingConfirmed(a) {
    return !!(a && a.wave_transaction_ref && a.finance_confirmed_at && a.finance_confirmed_by && a.rt_ack_at && a.rt_ack_document_ref && !/ANNULE/.test(status(a.statut)));
  }
  function summarizeCash(advances, purchases, refunds) {
    var out = { advancesRecorded: 0, advancesConfirmed: 0, advancesUnverified: 0,
      purchasesRecorded: 0, purchasesValidated: 0, purchasesPending: 0,
      refundsConfirmed: 0, refundsPending: 0, remainingToJustify: null, provisionalRemaining: null };
    (advances || []).forEach(function (a) {
      if (!a || /ANNULE/.test(status(a.statut))) return;
      var v = amount(a.montant);
      out.advancesRecorded += v;
      if (fundingConfirmed(a)) out.advancesConfirmed += v;
      else out.advancesUnverified += v;
    });
    (purchases || []).forEach(function (p) {
      var state = purchaseState(p);
      if (state === 'REJECTED') return;
      var v = amount(p.montant);
      out.purchasesRecorded += v;
      if (state === 'VALIDATED') out.purchasesValidated += v;
      else out.purchasesPending += v;
    });
    (refunds || []).forEach(function (r) {
      var v = amount(r.montant);
      if (r && r.confirmed_at && r.document_ref) out.refundsConfirmed += v;
      else out.refundsPending += v;
    });
    out.provisionalRemaining = out.advancesRecorded - out.purchasesRecorded - out.refundsConfirmed;
    if (out.advancesUnverified === 0) {
      out.remainingToJustify = out.advancesConfirmed - out.purchasesValidated - out.refundsConfirmed;
    }
    return out;
  }
  /* Déclarations historiques : une ligne d'achat n'est pas une preuve de décaissement.
     Pas de nom utilisé comme clé, pas de zéro si lecture incomplète ou périmètre absent. */
  function declaredCash(advances, purchases, scope) {
    scope = scope || {};
    var rows = Object.create(null), ids = Object.create(null), locals = Object.create(null);
    var anomalies = [], excluded = 0, orphan = 0, invalid = 0, duplicates = 0;
    var complete = scope.complete === true && !!scope.campaignId;
    function excludedStatus(r, kind) {
      return kind === 'ACHAT' ? (purchaseState(r) === 'REJECTED' || /^(REJETEE|ANNULEE|CANCELLED|REJECTED)$/.test(status(r.statut_validation)))
        : /^(ANNULE|ANNULEE|REJETE|REJETEE|VOID|CANCELLED)$/.test(status(r.statut));
    }
    function safeAmount(v) {
      if (v == null || String(v).trim() === '' || typeof v === 'boolean') return null;
      var x = Number(v); return Number.isSafeInteger(x) && x >= 0 ? x : null;
    }
    function accept(r, kind) {
      if (!r || !r.campaign_id || !scope.campaignId) { orphan++; return; }
      if (r.campaign_id !== scope.campaignId) { excluded++; return; }
      if (scope.rtId && r.rt_id !== scope.rtId) { excluded++; return; }
      if (excludedStatus(r, kind)) return;
      if (!r.rt_id || !r.id) { orphan++; return; }
      var key = kind + ':' + r.id, local = r.local_id ? kind + ':' + r.local_id : null;
      var value = safeAmount(r.montant);
      var fingerprint = JSON.stringify([r.rt_id, r.campaign_id, value, r.local_id || '', r.statut, r.statut_validation, r.rejet]);
      var old = ids[key] || (local && locals[local]);
      if (old) {
        duplicates++;
        if (old.key !== key || old.fingerprint !== fingerprint) { old.conflict = true; anomalies.push('Doublon à vérifier : ' + kind); }
        return;
      }
      var entry = { key:key, fingerprint:fingerprint, value:value, raw:r, kind:kind };
      ids[key] = entry; if (local) locals[local] = entry;
    }
    (advances || []).forEach(function(r){accept(r,'AVANCE');});
    (purchases || []).forEach(function(r){accept(r,'ACHAT');});
    Object.keys(ids).forEach(function(k) {
      var e=ids[k], r=e.raw;
      var v=rows[r.rt_id] || (rows[r.rt_id]={rtId:r.rt_id,nom:r.rt_nom||'',cluster:r.cluster||'',advances:0,purchases:0,advanceCount:0,purchaseCount:0,valid:true});
      if (e.conflict || e.value == null) { invalid++; v.valid=false; return; }
      if (e.kind==='AVANCE') { v.advances+=e.value; v.advanceCount++; }
      else { v.purchases+=e.value; v.purchaseCount++; }
    });
    var list=Object.keys(rows).sort().map(function(k){
      var v=rows[k]; if (!complete || !v.valid) {v.advances=null;v.purchases=null;} return v;
    });
    var totalKnown=complete && !orphan && !invalid;
    return {rows:list,advanceRecorded:totalKnown?list.reduce(function(n,v){return n+v.advances;},0):null,
      purchaseRecorded:totalKnown?list.reduce(function(n,v){return n+v.purchases;},0):null,
      fundingConfirmed:null,paymentsConfirmed:null,refundsConfirmed:null,cashBalance:null,
      missingEvidence:true,complete:totalKnown,orphans:orphan,invalid:invalid,duplicates:duplicates,excluded:excluded,anomalies:anomalies};
  }
  function rcnStock(purchasedKg, releasedBevKg, receivedGrnKg) {
    var purchased = amount(purchasedKg), bev = amount(releasedBevKg);
    return { rtKg: purchased - bev, inTransitKg: bev,
      bevVsGrnKg: receivedGrnKg == null ? null : bev - amount(receivedGrnKg) };
  }
  function juteBalance(receivedBags, usedBags, dispatchedFullBags) {
    var r = amount(receivedBags), u = amount(usedBags), d = amount(dispatchedFullBags);
    return { emptyBags: r - u, fullAtRtBags: u - d, underRtResponsibilityBags: r - d };
  }
  return { purchaseState: purchaseState, fundingConfirmed: fundingConfirmed,
    summarizeCash: summarizeCash, declaredCash: declaredCash, rcnStock: rcnStock, juteBalance: juteBalance };
});
