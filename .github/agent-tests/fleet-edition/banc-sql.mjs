#!/usr/bin/env node
/**
 * Banc SQL — AFLP FLEET, édition des affectations et des documents (02/12/2026).
 *
 * Exécute RÉELLEMENT docs/migrations/fleet_edition_20261202/01_*.sql dans PGlite
 * (PostgreSQL en WebAssembly, sans Docker) sur une réplique RÉDUITE du schéma :
 *   - tables moto_motos / moto_documents / moto_affectations / aflp_clusters / profils
 *     avec les contraintes CHECK relevées en production le 02/12/2026 ;
 *   - fonctions privées copiées du dépôt (moto_motif, moto_erreur, moto_refus, moto_uuid…)
 *     ou doublées quand elles dépendent du stockage ou d'autres modules
 *     (moto_stockage_valide, moto_recalculer_statuts, moto_beneficiaire_valide) ;
 *   - moto_preaffecter : texte exact relevé en production.
 * auth.uid() est émulée par le réglage « request.jwt.claim.sub », la classe par « test.classe ».
 * Limites : pas de RLS ni de PostgREST, pas de concurrence réelle.
 *
 *   PGLITE_DIR=C:/Dev/fbms/node_modules/@electric-sql/pglite node .github/agent-tests/fleet-edition/banc-sql.mjs
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ICI = dirname(fileURLToPath(import.meta.url));
const RACINE = join(ICI, '..', '..', '..');
const PGLITE = process.env.PGLITE_DIR || 'C:/Dev/fbms/node_modules/@electric-sql/pglite';
const { PGlite } = await import(pathToFileURL(join(PGLITE, 'dist', 'index.js')).href);
const db = new PGlite();

const SCHEMA = `
create schema auth; create schema private; create schema storage;
create role anon; create role authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function storage.foldername(p text) returns text[] language sql immutable as $$ select (string_to_array(p, '/'))[1:array_length(string_to_array(p, '/'),1)-1] $$;
create table storage.objects (bucket_id text, name text);

create table public.aflp_clusters (code text primary key, zone_code text);
create table public.profils (user_id uuid primary key, nom text, cluster text, actif boolean default true, classe text);
create table public.moto_motos (id uuid primary key, code text, actif boolean default true, situation_parc text default 'RECUE',
  statut_affectation text default 'NON_AFFECTEE', cluster_code text, zone_code text, mise_en_service_at timestamptz, updated_at timestamptz);
create table public.moto_documents (id uuid primary key default gen_random_uuid(), moto_id uuid not null references public.moto_motos(id), affectation_id uuid,
  type_document text not null, numero_reference text, date_emission date, date_expiration date, storage_path text, nom_fichier text,
  statut text not null default 'EN_VERIFICATION', motif_verification text, depose_par uuid default auth.uid(), depose_at timestamptz default now(),
  verifie_par uuid, verifie_at timestamptz,
  check ((date_expiration is null) or (date_emission is null) or (date_expiration >= date_emission)),
  check ((statut <> all (array['CONFORME','NON_CONFORME'])) or (verifie_par is not null)),
  check (statut = any (array['EN_VERIFICATION','CONFORME','NON_CONFORME','REMPLACE'])),
  check (type_document = any (array['CARTE_GRISE','PLAQUE','ASSURANCE','RAPPORT_MECANICIEN','PV_REMISE','PHOTO','PERMIS','FACTURE','JUSTIFICATIF','AUTRE'])));
create table public.moto_affectations (id uuid primary key default gen_random_uuid(), moto_id uuid not null references public.moto_motos(id),
  beneficiaire_id uuid references public.profils(user_id), cluster_code text references public.aflp_clusters(code),
  type_affectation text check (type_affectation in ('PREAFFECTATION','REMISE','TRANSFERT')), statut text default 'ACTIVE' check (statut in ('ACTIVE','CLOTUREE','ANNULEE')),
  date_debut date not null default current_date, date_fin date, compteur_km numeric, equipements jsonb not null default '{}'::jsonb, motif text,
  created_at timestamptz default clock_timestamp(), cloture_par uuid, cloture_at timestamptz);
create table public.moto_journal (id serial, table_nom text, action text, ancienne jsonb, nouvelle jsonb, auteur uuid, motif text);
create function private.moto_journaliser() returns trigger language plpgsql as $$
begin insert into public.moto_journal (table_nom, action, ancienne, nouvelle, auteur, motif)
  values (tg_table_name, tg_op, case when tg_op <> 'INSERT' then to_jsonb(old) end, to_jsonb(new), auth.uid(), nullif(current_setting('moto.motif', true), ''));
  return new; end $$;
create trigger j1 after insert or update on public.moto_documents for each row execute function private.moto_journaliser();
create trigger j2 after insert or update on public.moto_affectations for each row execute function private.moto_journaliser();

create function private.moto_refus(p_message text) returns void language plpgsql as $$ begin raise exception '%', p_message using errcode = '42501'; end $$;
create function private.moto_erreur(p_message text) returns void language plpgsql as $$ begin raise exception '%', p_message using errcode = 'P0001'; end $$;
create function private.moto_classe() returns text language sql stable as $$ select nullif(current_setting('test.classe', true), '') $$;
create function private.moto_classe_de(p uuid) returns text language sql stable as $$ select classe from public.profils where user_id = p $$;
create function private.moto_exiger_classe(p_classes text[]) returns text language plpgsql as $$
declare v text := private.moto_classe();
begin
  if auth.uid() is null or v is null then perform private.moto_refus('Accès Moto Manager refusé.'); end if;
  if not (v = any(p_classes)) then perform private.moto_refus('Votre rôle ne permet pas cette opération Moto Manager.'); end if;
  return v; end $$;
create function private.moto_motif(p_motif text, p_min integer default 0) returns void language plpgsql as $$
begin
  if length(btrim(coalesce(p_motif, ''))) < p_min then raise exception 'Motif obligatoire (% caractères minimum).', p_min using errcode = 'P0001'; end if;
  perform set_config('moto.motif', coalesce(btrim(p_motif), ''), true); end $$;
create function private.moto_uuid_ou_null(t text) returns uuid language plpgsql immutable as $$ begin return t::uuid; exception when others then return null; end $$;
create function private.moto_uuid(p jsonb, k text) returns uuid language sql immutable as $$ select private.moto_uuid_ou_null(nullif(btrim(p ->> k), '')) $$;
create function private.moto_peut_operer(p_moto uuid) returns boolean language sql stable as $$
  select private.moto_classe() in ('BM','ABM','LOGISTIQUE') and exists (select 1 from public.moto_motos where id = p_moto) $$;
create function private.moto_charger(p_moto uuid, p_pour_maj boolean default false) returns public.moto_motos language plpgsql as $$
declare m public.moto_motos;
begin
  if p_moto is null then perform private.moto_erreur('Moto non précisée.'); end if;
  select * into m from public.moto_motos where id = p_moto for update;
  if not found or not m.actif then perform private.moto_erreur('Moto introuvable ou inactive.'); end if;
  return m; end $$;
create function private.moto_stockage_valide(p_moto uuid, p_path text, p_categories text[]) returns void language plpgsql as $$
begin
  if p_path is null then return; end if;
  if (storage.foldername(p_path))[1] is distinct from p_moto::text or not ((storage.foldername(p_path))[2] = any(p_categories)) then
    perform private.moto_erreur('Chemin de fichier non conforme pour cette moto.'); end if;
  if not exists (select 1 from storage.objects where bucket_id = 'moto-documents' and name = p_path) then
    perform private.moto_erreur('Fichier introuvable dans le stockage privé : déposez-le avant d''enregistrer.'); end if; end $$;
create table public.recalculs (moto_id uuid);
create function private.moto_recalculer_statuts(p uuid) returns void language sql as $$ insert into public.recalculs values (p) $$;
create function private.moto_beneficiaire_valide(p uuid) returns boolean language sql stable as $$ select classe in ('UNITE','ZONE','ABM','LOGISTIQUE') from public.profils where user_id = p $$;
create function public.aflp_cluster_code(t text) returns text language sql stable as $$ select code from public.aflp_clusters where code = upper(t) $$;
`;

// moto_preaffecter : texte relevé en production le 02/12/2026 (pg_get_functiondef).
const PREAFFECTER = `
CREATE OR REPLACE FUNCTION public.moto_preaffecter(p_moto uuid, p_beneficiaire uuid, p_motif text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare b public.profils; v_cluster text; v_zone text; v_id uuid; m public.moto_motos;
begin
  perform private.moto_exiger_classe(array['BM']);
  perform private.moto_motif(p_motif, 5);
  m := private.moto_charger(p_moto, true);
  if m.situation_parc = 'PREVUE' then perform private.moto_erreur('Acquisition prévue : aucune affectation avant la réception physique.'); end if;
  select * into b from public.profils where user_id = p_beneficiaire and actif;
  if not found then perform private.moto_erreur('Bénéficiaire introuvable ou compte inactif.'); end if;
  if not private.moto_beneficiaire_valide(p_beneficiaire) then
    perform private.moto_erreur('Le bénéficiaire doit être un Chef d''unité, un Chef de zone, l''Assistant Branch Manager ou le coordinateur logistique.');
  end if;
  v_cluster := public.aflp_cluster_code(b.cluster);
  if private.moto_classe_de(p_beneficiaire) = 'UNITE' and v_cluster is null then
    perform private.moto_erreur('Le cluster du Chef d''unité n''est pas renseigné dans son profil FBMS.');
  end if;
  if exists (select 1 from public.moto_affectations where moto_id = p_moto and statut = 'ACTIVE') then
    perform private.moto_erreur('Cette moto a déjà une affectation active : utilisez le transfert.');
  end if;
  v_zone := coalesce((select zone_code from public.aflp_clusters where code = v_cluster), m.zone_code);
  insert into public.moto_affectations (moto_id, beneficiaire_id, cluster_code, type_affectation, motif)
  values (p_moto, p_beneficiaire, coalesce(v_cluster, m.cluster_code), 'PREAFFECTATION', btrim(p_motif)) returning id into v_id;
  update public.moto_motos set statut_affectation = 'PREAFFECTEE', cluster_code = coalesce(v_cluster, cluster_code), zone_code = v_zone, updated_at = now()
  where id = p_moto;
  return jsonb_build_object('id', v_id, 'statut_affectation', 'PREAFFECTEE');
end $function$;`;

const MIGRATION = readFileSync(join(RACINE, 'docs', 'migrations', 'fleet_edition_20261202', '01_fleet_edition_affectations_documents.sql'), 'utf8')
  .replace(/notify pgrst[^;]*;/g, '');

const id = n => `00000000-0000-4000-9200-${String(n).padStart(12, '0')}`;
const BM = id(1), ABM = id(2), LC = id(3), UH1 = id(4), UH2 = id(5), ZONE = id(6);
const M1 = id(101), M2 = id(102), M3 = id(103);
const DOC_AUTRE = id(201), DOC_CG = id(202), DOC_ASS = id(203), DOC_REMPL = id(204), DOC_CG2 = id(205);

const SEMENCE = `
insert into public.aflp_clusters values ('SAKASSOU','Z1'),('BROBO','Z2');
insert into public.profils values ('${BM}','BM FICTIF',null,true,'BM'),('${ABM}','ABM FICTIF',null,true,'ABM'),('${LC}','LC FICTIF',null,true,'LOGISTIQUE'),
  ('${UH1}','UH1 FICTIF','SAKASSOU',true,'UNITE'),('${UH2}','UH2 FICTIF','BROBO',true,'UNITE'),('${ZONE}','ZONE FICTIF',null,true,'ZONE');
insert into public.moto_motos (id, code, statut_affectation, cluster_code, zone_code) values
  ('${M1}','MOTO-T01','PREAFFECTEE','SAKASSOU','Z1'), ('${M2}','MOTO-T02','REMISE','SAKASSOU','Z1'), ('${M3}','MOTO-T03','NON_AFFECTEE',null,null);
insert into public.moto_affectations (moto_id, beneficiaire_id, cluster_code, type_affectation, statut, date_debut) values
  ('${M1}','${UH1}','SAKASSOU','PREAFFECTATION','ACTIVE', current_date - 3),
  ('${M2}','${UH1}','SAKASSOU','REMISE','ACTIVE', current_date - 10);
insert into storage.objects values ('moto-documents','${M1}/document/neuf.pdf'),('moto-documents','${M1}/document/cg.pdf'),('moto-documents','${M2}/document/autre.pdf');
insert into public.moto_documents (id, moto_id, type_document, numero_reference, storage_path, statut, depose_par) values
  ('${DOC_AUTRE}','${M1}','AUTRE','REF-1','${M1}/document/cg.pdf','EN_VERIFICATION','${LC}');
insert into public.moto_documents (id, moto_id, type_document, numero_reference, date_expiration, storage_path, statut, depose_par, verifie_par, verifie_at) values
  ('${DOC_CG}','${M1}','CARTE_GRISE','CG-ANCIEN',null,'${M1}/document/cg.pdf','CONFORME','${LC}','${ABM}',now()),
  ('${DOC_ASS}','${M1}','ASSURANCE','ASS-1',current_date + 200,'${M1}/document/cg.pdf','CONFORME','${LC}','${ABM}',now()),
  ('${DOC_REMPL}','${M1}','ASSURANCE','ASS-0',current_date - 5,'${M1}/document/cg.pdf','REMPLACE','${LC}','${ABM}',now()),
  ('${DOC_CG2}','${M2}','AUTRE','CG-M2',null,'${M2}/document/autre.pdf','CONFORME','${LC}','${BM}',now());
`;

let ok = 0, ko = 0;
function noter(nom, reussi, detail) { (reussi ? ok++ : ko++); console.log(`${reussi ? '✓' : '✗'} ${nom}${detail ? ' — ' + detail : ''}`); }
async function en(uid, classe, sql, params) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false), set_config('test.classe', '${classe}', false)`);
  return db.query(sql, params || []);
}
async function attendreRefus(nom, uid, classe, sql, params, motif) {
  try { await db.exec('begin'); await en(uid, classe, sql, params); await db.exec('rollback'); noter(nom, false, 'accepté alors qu\'un refus était attendu'); }
  catch (e) { await db.exec('rollback'); const m = String(e.message); noter(nom, motif ? m.includes(motif) : true, m.split('\n')[0]); }
}
const un = async (sql, p) => (await db.query(sql, p || [])).rows[0];

await db.exec(SCHEMA); await db.exec(PREAFFECTER); await db.exec(MIGRATION); await db.exec(SEMENCE);
noter('Migration appliquée sans erreur', true);

/* ---------------- Documents ---------------- */
const DM = 'select public.moto_document_modifier($1::uuid, $2::jsonb, $3) r';
await attendreRefus('D1 Chef de zone refusé', ZONE, 'ZONE', DM, [DOC_AUTRE, '{"numero_reference":"X"}', 'correction test'], 'rôle ne permet pas');
await attendreRefus('D2 Chef d\'unité refusé', UH1, 'UNITE', DM, [DOC_AUTRE, '{"numero_reference":"X"}', 'correction test'], 'rôle ne permet pas');
await attendreRefus('D3 Motif trop court refusé', BM, 'BM', DM, [DOC_AUTRE, '{"numero_reference":"X"}', 'ok'], 'Motif obligatoire');
await attendreRefus('D4 Aucune modification refusée', BM, 'BM', DM, [DOC_AUTRE, '{"numero_reference":"REF-1"}', 'correction test'], 'Aucune modification');
await attendreRefus('D5 Document remplacé non modifiable', BM, 'BM', DM, [DOC_REMPL, '{"numero_reference":"X"}', 'correction test'], 'remplacé');
await attendreRefus('D6 Conversion en PERMIS refusée', BM, 'BM', DM, [DOC_AUTRE, '{"type_document":"PERMIS"}', 'correction test'], 'conducteur');
await attendreRefus('D7 Fichier d\'une autre moto refusé', BM, 'BM', DM, [DOC_AUTRE, `{"storage_path":"${M2}/document/autre.pdf"}`, 'correction test'], 'non conforme');
await attendreRefus('D8 Fichier absent du stockage refusé', BM, 'BM', DM, [DOC_AUTRE, `{"storage_path":"${M1}/document/fantome.pdf"}`, 'correction test'], 'introuvable');
await attendreRefus('D9 Expiration avant émission refusée', BM, 'BM', DM, [DOC_AUTRE, '{"date_emission":"2026-10-01","date_expiration":"2026-09-01"}', 'correction test'], 'précède');
await attendreRefus('D10 Conforme rendu expiré par BM refusé', BM, 'BM', DM, [DOC_ASS, '{"date_expiration":"2026-01-01"}', 'correction test'], 'expiré');

// Reclasser un « AUTRE » en vérification par le coordinateur : reste en vérification.
let r = (await en(LC, 'LOGISTIQUE', DM, [DOC_AUTRE, `{"type_document":"PLAQUE","numero_reference":"1234 AB 01","storage_path":"${M1}/document/neuf.pdf","nom_fichier":"neuf.pdf"}`, 'reclassement en plaque'])).rows[0].r;
let d = await un(`select * from public.moto_documents where id = '${DOC_AUTRE}'`);
noter('D11 Coordinateur reclasse AUTRE → PLAQUE + nouveau fichier', d.type_document === 'PLAQUE' && d.numero_reference === '1234 AB 01' && d.storage_path.endsWith('neuf.pdf') && d.nom_fichier === 'neuf.pdf' && d.statut === 'EN_VERIFICATION', JSON.stringify(r));

// Coordinateur modifie une carte grise CONFORME : repasse en vérification.
r = (await en(LC, 'LOGISTIQUE', DM, [DOC_CG, '{"numero_reference":"CG-CORRIGE"}', 'faute de frappe sur le numéro'])).rows[0].r;
d = await un(`select * from public.moto_documents where id = '${DOC_CG}'`);
noter('D12 Coordinateur sur document conforme → EN_VERIFICATION', d.statut === 'EN_VERIFICATION' && d.verifie_par === null && /revérifier/.test(d.motif_verification), r.note);

// ABM corrige une assurance CONFORME : reste conforme, re-signée.
r = (await en(ABM, 'ABM', DM, [DOC_ASS, '{"numero_reference":"ASS-1-BIS"}', 'numéro de police corrigé'])).rows[0].r;
d = await un(`select * from public.moto_documents where id = '${DOC_ASS}'`);
noter('D13 ABM corrige un conforme → reste CONFORME, re-signé', d.statut === 'CONFORME' && d.verifie_par === ABM && /revalidé/.test(d.motif_verification) && r.revalide === true);

// Effacer une date (clé présente vide) et conserver les autres (clé absente).
await en(ABM, 'ABM', DM, [DOC_ASS, '{"date_emission":"2026-01-15"}', 'date d\'émission ajoutée']);
const avant = await un(`select to_char(date_emission, 'YYYY-MM-DD') e from public.moto_documents where id = '${DOC_ASS}'`);
await en(ABM, 'ABM', DM, [DOC_ASS, '{"date_emission":""}', 'date d\'émission inconnue']);
d = await un(`select * from public.moto_documents where id = '${DOC_ASS}'`);
noter('D14 Clé vide efface, clé absente conserve', avant.e === '2026-01-15' && d.date_emission === null && d.numero_reference === 'ASS-1-BIS' && d.date_expiration !== null);

// BM reclasse un AUTRE conforme de M2 en CARTE_GRISE : reste conforme.
await en(BM, 'BM', DM, [DOC_CG2, '{"type_document":"CARTE_GRISE"}', 'c\'était la carte grise']);
d = await un(`select * from public.moto_documents where id = '${DOC_CG2}'`);
noter('D15 BM reclasse AUTRE conforme → CARTE_GRISE conforme', d.type_document === 'CARTE_GRISE' && d.statut === 'CONFORME');

const jdoc = await un(`select count(*)::int n, bool_and(motif is not null and ancienne is not null) tout from public.moto_journal where table_nom = 'moto_documents' and action = 'UPDATE'`);
noter('D16 Chaque modification est au journal avec ancienne valeur et motif', jdoc.n >= 5 && jdoc.tout, `${jdoc.n} entrées`);
const rec = await un(`select count(*)::int n from public.recalculs`);
noter('D17 Statuts de la moto recalculés après chaque modification', rec.n >= 5, `${rec.n} recalculs`);

/* ---------------- Affectations ---------------- */
const AM = 'select public.moto_affectation_modifier($1::uuid, $2::jsonb, $3) r';
await attendreRefus('A1 ABM refusé', ABM, 'ABM', AM, [M1, `{"beneficiaire_id":"${UH2}"}`, 'changement de bénéficiaire'], 'rôle ne permet pas');
await attendreRefus('A2 Coordinateur refusé', LC, 'LOGISTIQUE', AM, [M1, `{"beneficiaire_id":"${UH2}"}`, 'changement de bénéficiaire'], 'rôle ne permet pas');
await attendreRefus('A3 Motif < 10 caractères refusé', BM, 'BM', AM, [M1, `{"beneficiaire_id":"${UH2}"}`, 'erreur'], 'Motif obligatoire');
await attendreRefus('A4 Moto sans affectation refusée', BM, 'BM', AM, [M3, '{"cluster_code":"BROBO"}', 'correction du cluster'], 'Aucune affectation');
await attendreRefus('A5 Changement de conducteur d\'une moto remise refusé', BM, 'BM', AM, [M2, `{"beneficiaire_id":"${UH2}"}`, 'changement de conducteur'], 'Transférer');
await attendreRefus('A6 Bénéficiaire inéligible (Chef de zone sans… BM) refusé', BM, 'BM', AM, [M1, `{"beneficiaire_id":"${BM}"}`, 'changement de bénéficiaire'], 'bénéficiaire doit être');
await attendreRefus('A7 Date de début future refusée', BM, 'BM', AM, [M2, '{"date_debut":"2099-01-01"}', 'correction de la date'], 'futur');
await attendreRefus('A8 Cluster inconnu refusé', BM, 'BM', AM, [M2, '{"cluster_code":"NULLEPART"}', 'correction du cluster'], 'Cluster inconnu');
await attendreRefus('A9 Aucune modification refusée', BM, 'BM', AM, [M2, '{"cluster_code":"SAKASSOU"}', 'correction du cluster'], 'Aucune modification');

// Refus de l'étape A6 : l'ancienne préaffectation doit être intacte (transaction annulée).
let a = await un(`select count(*)::int n from public.moto_affectations where moto_id = '${M1}' and statut = 'ACTIVE' and beneficiaire_id = '${UH1}'`);
noter('A10 Refus = rien de modifié (atomicité)', a.n === 1);

r = (await en(BM, 'BM', AM, [M1, `{"beneficiaire_id":"${UH2}"}`, 'erreur de bénéficiaire à la préaffectation'])).rows[0].r;
const affs = (await db.query(`select beneficiaire_id, statut, cluster_code from public.moto_affectations where moto_id = '${M1}' order by created_at`)).rows;
const moto1 = await un(`select * from public.moto_motos where id = '${M1}'`);
noter('A11 Changement de bénéficiaire d\'une préaffectation', affs.length === 2 && affs[0].statut === 'ANNULEE' && affs[1].statut === 'ACTIVE' && affs[1].beneficiaire_id === UH2
  && affs[1].cluster_code === 'BROBO' && moto1.statut_affectation === 'PREAFFECTEE' && moto1.cluster_code === 'BROBO' && moto1.zone_code === 'Z2', r.note);

r = (await en(BM, 'BM', AM, [M2, '{"cluster_code":"BROBO","date_debut":"2026-11-20","equipements":{"CASQUE":true,"GILET":true}}', 'cluster et date saisis par erreur'])).rows[0].r;
a = await un(`select cluster_code, to_char(date_debut, 'YYYY-MM-DD') debut, equipements, type_affectation from public.moto_affectations where moto_id = '${M2}' and statut = 'ACTIVE'`);
const moto2 = await un(`select * from public.moto_motos where id = '${M2}'`);
noter('A12 Correction cluster / date / équipements d\'une moto remise', a.cluster_code === 'BROBO' && a.debut === '2026-11-20' && a.equipements.CASQUE === true && a.type_affectation === 'REMISE', JSON.stringify(a));
noter('A13 Cluster et zone de la moto suivent', moto2.cluster_code === 'BROBO' && moto2.zone_code === 'Z2' && moto2.statut_affectation === 'REMISE');
const jaff = await un(`select count(*)::int n, bool_and(motif is not null) tout from public.moto_journal where table_nom = 'moto_affectations' and action = 'UPDATE'`);
noter('A14 Modifications d\'affectation au journal avec motif', jaff.n >= 2 && jaff.tout, `${jaff.n} entrées`);

/* ---------------- Droits ---------------- */
const dr = (await db.query(`select proname, has_function_privilege('anon', oid, 'execute') anon, has_function_privilege('authenticated', oid, 'execute') auth, prosecdef
  from pg_proc where proname in ('moto_document_modifier','moto_affectation_modifier')`)).rows;
noter('S1 Fonctions SECURITY DEFINER, interdites à anon, ouvertes à authenticated', dr.length === 2 && dr.every(x => x.prosecdef && !x.anon && x.auth));

/* ---------------- Retour arrière ---------------- */
await db.exec(readFileSync(join(RACINE, 'docs', 'migrations', 'fleet_edition_20261202', '03_ROLLBACK.sql'), 'utf8').replace(/notify pgrst[^;]*;/g, ''));
const rest = await un(`select count(*)::int n from pg_proc where proname in ('moto_document_modifier','moto_affectation_modifier')`);
const pre = await un(`select count(*)::int n from pg_proc where proname = 'moto_preaffecter'`);
noter('R1 Retour arrière : les deux fonctions disparaissent, moto_preaffecter intacte', rest.n === 0 && pre.n === 1);

console.log(`\n${ok} conformes, ${ko} non conformes`);
process.exit(ko ? 1 : 0);
