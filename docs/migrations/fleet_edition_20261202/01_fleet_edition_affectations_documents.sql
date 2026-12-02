-- =============================================================================
-- AFLP FLEET — édition des affectations et des documents de moto (02/12/2026)
-- -----------------------------------------------------------------------------
-- À APPLIQUER PAR UN HUMAIN (SQL Editor Supabase, projet jmbdgpdthzpszfnddwzi),
-- après 00_PRECHECK.sql, puis contrôler par 02_VERIFY.sql.
-- Retour arrière : 03_ROLLBACK.sql (supprime les deux fonctions, rien d'autre).
--
-- Purement ADDITIF : deux fonctions nouvelles. Aucune table, colonne, contrainte,
-- politique RLS ni fonction existante n'est modifiée. Les tables gardent leur
-- seul droit SELECT pour « authenticated » : toute écriture passe par ces
-- fonctions SECURITY DEFINER, comme le reste d'AFLP FLEET.
-- Le journal immuable (trigger moto_journaliser) enregistre ancienne et
-- nouvelle valeur, l'auteur et le motif de chaque modification.
--
-- Constat qui motive la migration (lecture seule de la production, 02/12/2026) :
--   * moto_documents : aucune fonction de modification ; 12 documents de type
--     « AUTRE » (6 en vérification) ne peuvent être ni reclassés ni corrigés.
--   * moto_affectations : on ne peut que préaffecter (moto non affectée),
--     transférer (moto remise) ou retirer. Une préaffectation au mauvais
--     bénéficiaire exige « Retirer » puis « Préaffecter » ; une date ou un
--     cluster erroné ne se corrige pas.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Modifier un document de moto
--    Qui : BM, ABM, coordinateur logistique (mêmes comptes que le dépôt),
--          dans leur périmètre.
--    Quoi : type, numéro/référence, dates, et remplacement du fichier scanné.
--    Règle de contrôle :
--      * BM ou ABM (habilités à vérifier) : le document garde sa décision,
--        re-signée à leur nom avec le motif (« corrigé et revalidé ») ; un
--        document CONFORME dont la nouvelle date d'expiration est passée est
--        refusé, comme à la vérification.
--      * Coordinateur : un document déjà vérifié repasse EN_VERIFICATION.
--    Interdits : modifier un document REMPLACE ; transformer un document en
--    PERMIS (le permis appartient au conducteur, espace Permis de conduire).
-- -----------------------------------------------------------------------------
create or replace function public.moto_document_modifier(p_document uuid, p jsonb, p_motif text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_classe text; d public.moto_documents;
  v_type text; v_ref text; v_em date; v_exp date; v_path text; v_nom text;
  v_statut text; v_verif_par uuid; v_verif_at timestamptz; v_motif_verif text;
  v_peut_valider boolean;
begin
  v_classe := private.moto_exiger_classe(array['BM','ABM','LOGISTIQUE']);
  perform private.moto_motif(p_motif, 5);
  p := coalesce(p, '{}'::jsonb);

  select * into d from public.moto_documents where id = p_document for update;
  if not found then perform private.moto_erreur('Document introuvable.'); end if;
  perform private.moto_charger(d.moto_id, true);
  if not private.moto_peut_operer(d.moto_id) then perform private.moto_refus('Moto hors de votre périmètre.'); end if;
  if d.statut = 'REMPLACE' then
    perform private.moto_erreur('Ce document a été remplacé par une version plus récente : modifiez le document en vigueur.');
  end if;

  v_type := upper(coalesce(nullif(btrim(p ->> 'type_document'), ''), d.type_document));
  if v_type not in ('CARTE_GRISE','PLAQUE','ASSURANCE','RAPPORT_MECANICIEN','PV_REMISE','PHOTO','PERMIS','FACTURE','JUSTIFICATIF','AUTRE') then
    perform private.moto_erreur('Type de document inconnu.');
  end if;
  if v_type = 'PERMIS' and d.type_document <> 'PERMIS' then
    perform private.moto_erreur('Le permis de conduire se rattache au conducteur : enregistrez-le dans l''espace « Permis de conduire ».');
  end if;

  -- Une clé absente conserve la valeur ; une clé présente et vide l'efface.
  v_ref := case when p ? 'numero_reference' then nullif(btrim(p ->> 'numero_reference'), '') else d.numero_reference end;
  v_em  := case when p ? 'date_emission'    then nullif(p ->> 'date_emission', '')::date     else d.date_emission end;
  v_exp := case when p ? 'date_expiration'  then nullif(p ->> 'date_expiration', '')::date   else d.date_expiration end;
  v_path := coalesce(nullif(btrim(p ->> 'storage_path'), ''), d.storage_path);
  v_nom  := case when v_path is distinct from d.storage_path then nullif(btrim(p ->> 'nom_fichier'), '') else d.nom_fichier end;

  if v_path is distinct from d.storage_path then
    perform private.moto_stockage_valide(d.moto_id, v_path, array['document','controle','incident','maintenance','photo','justificatif']);
  end if;
  if v_type in ('CARTE_GRISE','ASSURANCE','PV_REMISE','RAPPORT_MECANICIEN','FACTURE') and v_path is null then
    perform private.moto_erreur('Ce document exige le fichier numérisé.');
  end if;
  if v_exp is not null and v_em is not null and v_exp < v_em then
    perform private.moto_erreur('La date d''expiration précède la date d''émission.');
  end if;

  if v_type = d.type_document and v_ref is not distinct from d.numero_reference and v_em is not distinct from d.date_emission
     and v_exp is not distinct from d.date_expiration and v_path is not distinct from d.storage_path then
    perform private.moto_erreur('Aucune modification à enregistrer.');
  end if;

  v_peut_valider := v_classe in ('BM','ABM');
  v_statut := d.statut; v_verif_par := d.verifie_par; v_verif_at := d.verifie_at; v_motif_verif := d.motif_verification;
  if d.statut in ('CONFORME','NON_CONFORME') then
    if v_peut_valider then
      if d.statut = 'CONFORME' and v_exp is not null and v_exp < current_date then
        perform private.moto_erreur('Date d''expiration passée : un document expiré ne peut pas rester conforme. Déposez le document renouvelé.');
      end if;
      v_verif_par := auth.uid(); v_verif_at := now();
      v_motif_verif := 'Corrigé et revalidé : ' || btrim(p_motif);
    else
      v_statut := 'EN_VERIFICATION'; v_verif_par := null; v_verif_at := null;
      v_motif_verif := 'Modifié après vérification, à revérifier : ' || btrim(p_motif);
    end if;
  end if;

  update public.moto_documents
     set type_document = v_type, numero_reference = v_ref, date_emission = v_em, date_expiration = v_exp,
         storage_path = v_path, nom_fichier = v_nom,
         statut = v_statut, verifie_par = v_verif_par, verifie_at = v_verif_at, motif_verification = v_motif_verif
   where id = d.id;

  -- Un reclassement CONFORME vers carte grise, plaque ou assurance rend caduc l'ancien document de ce type,
  -- exactement comme une vérification (moto_document_verifier).
  if v_statut = 'CONFORME' and v_type <> d.type_document and v_type in ('CARTE_GRISE','PLAQUE','ASSURANCE') then
    update public.moto_documents set statut = 'REMPLACE'
     where moto_id = d.moto_id and type_document = v_type and id <> d.id and statut in ('CONFORME','EN_VERIFICATION','NON_CONFORME');
  end if;

  perform private.moto_recalculer_statuts(d.moto_id);
  return jsonb_build_object('id', d.id, 'statut', v_statut, 'revalide', d.statut in ('CONFORME','NON_CONFORME') and v_peut_valider,
    'note', case when v_statut = 'EN_VERIFICATION' and d.statut <> 'EN_VERIFICATION'
                 then 'Document modifié : il repasse en vérification (Branch Manager ou ABM).'
                 else 'Document modifié.' end);
end
$function$;

-- -----------------------------------------------------------------------------
-- 2. Modifier l'affectation active d'une moto
--    Qui : Branch Manager uniquement (comme préaffecter, retirer, transférer).
--    a) Changer le bénéficiaire d'une PRÉAFFECTATION : l'ancienne est annulée
--       et la nouvelle passe par moto_preaffecter (mêmes contrôles : compte
--       actif, rôle éligible, cluster du Chef d'unité). Une seule opération,
--       une seule transaction.
--       Sur une moto déjà REMISE ou TRANSFÉRÉE, le changement de conducteur
--       reste un transfert (compteur, équipements, permis contrôlé) : refusé ici.
--    b) Corriger l'affectation en cours : cluster, date de début, équipements.
--       Le compteur ne se corrige pas ici : onglet Kilométrage › Corriger,
--       pour que relevés et compteur actuel restent cohérents.
-- -----------------------------------------------------------------------------
create or replace function public.moto_affectation_modifier(p_moto uuid, p jsonb, p_motif text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  m public.moto_motos; a public.moto_affectations;
  v_benef uuid; v_cluster text; v_debut date; v_equip jsonb; v_zone text; r jsonb;
begin
  perform private.moto_exiger_classe(array['BM']);
  perform private.moto_motif(p_motif, 10);
  p := coalesce(p, '{}'::jsonb);
  m := private.moto_charger(p_moto, true);

  select * into a from public.moto_affectations where moto_id = p_moto and statut = 'ACTIVE'
   order by created_at desc limit 1 for update;
  if not found then perform private.moto_erreur('Aucune affectation en cours : utilisez « Préaffecter ».'); end if;

  -- a) Nouveau bénéficiaire
  v_benef := private.moto_uuid(p, 'beneficiaire_id');
  if v_benef is not null and v_benef is distinct from a.beneficiaire_id then
    if a.type_affectation <> 'PREAFFECTATION' then
      perform private.moto_erreur('La moto est déjà remise à son conducteur : un changement de conducteur se fait par « Transférer » (compteur, équipements et permis contrôlés).');
    end if;
    update public.moto_affectations
       set statut = 'ANNULEE', date_fin = current_date, cloture_par = auth.uid(), cloture_at = now()
     where id = a.id;
    update public.moto_motos set statut_affectation = 'NON_AFFECTEE', updated_at = now() where id = p_moto;
    r := public.moto_preaffecter(p_moto, v_benef, p_motif);
    return r || jsonb_build_object('modification', 'BENEFICIAIRE', 'ancienne_affectation', a.id,
                                   'note', 'Préaffectation transférée au nouveau bénéficiaire. L''ancienne est annulée et reste au journal.');
  end if;

  -- b) Corrections de l'affectation en cours
  v_cluster := case when p ? 'cluster_code' then nullif(btrim(p ->> 'cluster_code'), '') else a.cluster_code end;
  v_debut   := case when p ? 'date_debut'   then nullif(p ->> 'date_debut', '')::date else a.date_debut end;
  v_equip   := case when p ? 'equipements'  then coalesce(p -> 'equipements', '{}'::jsonb) else a.equipements end;

  if v_cluster is not null and not exists (select 1 from public.aflp_clusters where code = v_cluster) then
    perform private.moto_erreur('Cluster inconnu.');
  end if;
  if v_debut is null then perform private.moto_erreur('La date de début est obligatoire.'); end if;
  if v_debut > current_date then perform private.moto_erreur('La date de début ne peut pas être dans le futur.'); end if;
  if jsonb_typeof(v_equip) <> 'object' then perform private.moto_erreur('Équipements : format invalide.'); end if;

  if v_cluster is not distinct from a.cluster_code and v_debut is not distinct from a.date_debut
     and v_equip is not distinct from a.equipements then
    perform private.moto_erreur('Aucune modification à enregistrer.');
  end if;

  update public.moto_affectations set cluster_code = v_cluster, date_debut = v_debut, equipements = v_equip where id = a.id;
  if v_cluster is distinct from a.cluster_code and v_cluster is not null then
    v_zone := coalesce((select zone_code from public.aflp_clusters where code = v_cluster), m.zone_code);
    update public.moto_motos set cluster_code = v_cluster, zone_code = v_zone, updated_at = now() where id = p_moto;
  end if;
  return jsonb_build_object('id', a.id, 'modification', 'CORRECTION', 'note', 'Affectation corrigée.');
end
$function$;

revoke all on function public.moto_document_modifier(uuid, jsonb, text) from public, anon;
revoke all on function public.moto_affectation_modifier(uuid, jsonb, text) from public, anon;
grant execute on function public.moto_document_modifier(uuid, jsonb, text) to authenticated;
grant execute on function public.moto_affectation_modifier(uuid, jsonb, text) to authenticated;

notify pgrst, 'reload schema';
