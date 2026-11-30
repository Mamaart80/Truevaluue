-- Truevalue — base de données Supabase (Postgres).
-- Exécuter dans le SQL Editor du projet Supabase, une seule fois.
--
-- Modèle : "document store". Chaque fichier JSON persisté par le serveur est
-- une ligne de `app_state`. Le serveur utilise la clé service_role (contourne
-- RLS) ; aucune politique n'est donnée à anon/authenticated.

create table if not exists public.app_state (
  key text primary key,
  value jsonb not null,
  raw text,
  updated_at timestamptz not null default now()
);

comment on table public.app_state is
  'État persistant de Truevalue : observations, signaux, abonnements, snapshots et Lab v2.';

alter table public.app_state enable row level security;

-- Depuis 2026-10-30 les nouvelles tables public ne sont plus exposées
-- automatiquement à l'API Data : accorder explicitement l'accès au rôle
-- service_role (utilisé par la clé secrète du serveur). Aucun grant à anon
-- ni authenticated : le client navigateur ne peut pas atteindre cette table.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.app_state to service_role;

-- Aucune politique anon/authenticated : seul le service_role (serveur) y accède.
-- Si tu veux lire les données depuis le dashboard Supabase avec la clé anon,
-- ajoute une politique SELECT explicite, mais jamais sur service_role.

-- Clés utilisées :
--   observations.json      : historique des écarts et settling (calibration)
--   signal_history.json    : historique des signaux
--   store-meta.json        : réglages, abonnements, heartbeats des sources
--   gap_snapshots.json     : points historiques des écarts
--   lab-observations.json  : observations Lab v2 (Flashscore)
--   lab-meta.json          : curseurs et état de collecte Lab v2
