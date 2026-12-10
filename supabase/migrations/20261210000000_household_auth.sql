-- ============================================================
-- Fecha o acesso público: só membros da casa (logados) leem/escrevem.
--
-- ANTES de aplicar:
--   1. Painel do Supabase → Authentication → Users → "Add user" para cada
--      pessoa (e-mail + senha, marcar "Auto Confirm User").
--   2. Authentication → Sign In / Providers → desligar "Allow new users to sign up".
--   3. Publicar o front com a tela de login (AuthGate).
-- DEPOIS de aplicar, cadastre os membros (troque os e-mails):
--   INSERT INTO household_members (user_id, name)
--   SELECT id, 'André' FROM auth.users WHERE email = 'SEU_EMAIL';
--   INSERT INTO household_members (user_id, name)
--   SELECT id, 'Bia' FROM auth.users WHERE email = 'EMAIL_DELA';
-- Até isso ser feito, o app fica vazio para todo mundo (inclusive vocês).
-- ============================================================

CREATE TABLE IF NOT EXISTS household_members (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE household_members ENABLE ROW LEVEL SECURITY;

-- SECURITY DEFINER para poder consultar household_members sem recursão de RLS.
CREATE OR REPLACE FUNCTION public.is_household()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM household_members WHERE user_id = auth.uid());
$$;
REVOKE ALL ON FUNCTION public.is_household() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_household() TO authenticated;

CREATE POLICY "household_read_members" ON household_members
  FOR SELECT TO authenticated USING (public.is_household());

-- Troca a policy pública de todas as tabelas do app.
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'accounts','categories','templates','fixed_expenses','income_entries',
    'monthly_budgets','expense_entries','credit_card_bills','transfers','app_settings'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS "public_all" ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY "household_all" ON %I FOR ALL TO authenticated USING (public.is_household()) WITH CHECK (public.is_household())',
      tbl
    );
  END LOOP;
END $$;

-- Tabelas de push (criadas fora das migrations): só as edge functions, com
-- service role, precisam delas. Remove qualquer policy aberta, se existir.
DO $$
DECLARE
  tbl text;
  pol record;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['push_subscriptions','vapid_keys']
  LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
      FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl LOOP
        EXECUTE format('DROP POLICY %I ON %I', pol.policyname, tbl);
      END LOOP;
    END IF;
  END LOOP;
END $$;
