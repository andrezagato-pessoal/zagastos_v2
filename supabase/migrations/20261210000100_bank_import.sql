-- ============================================================
-- Importação de extratos (Pluggy / Meu Pluggy, OFX, CSV)
-- Usado pela rotina /conferir do Claude Code.
-- ============================================================

-- Liga uma conta do ZaGastos à conta correspondente no Pluggy.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pluggy_account_id text UNIQUE;

-- Toda transação que veio do banco, uma linha por transação do provedor.
-- external_id único impede importar duas vezes.
CREATE TABLE IF NOT EXISTS bank_transactions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider           text NOT NULL DEFAULT 'pluggy' CHECK (provider IN ('pluggy', 'ofx', 'csv')),
  external_id        text NOT NULL,
  external_account_id text,
  account_id         uuid REFERENCES accounts(id) ON DELETE SET NULL,
  date               date NOT NULL,
  description_raw    text NOT NULL,
  amount             numeric(12,2) NOT NULL,          -- sempre positivo
  direction          text NOT NULL CHECK (direction IN ('in', 'out')),
  provider_status    text,                            -- PENDING / POSTED
  installment_number int,
  total_installments int,
  raw                jsonb,
  -- O que a rotina decidiu fazer com ela:
  --   new          ainda não processada
  --   expense      virou expense_entries ou deu baixa em fixed_expenses
  --   income       virou income_entries (nova ou baixa numa prevista)
  --   transfer     transferência entre contas da casa
  --   bill_payment pagamento de fatura de cartão (não é gasto novo)
  --   ignored      descartada (estorno compensado, duplicata etc.)
  review_status      text NOT NULL DEFAULT 'new'
                     CHECK (review_status IN ('new','expense','income','transfer','bill_payment','ignored')),
  clean_name         text,
  category_id        uuid REFERENCES categories(id) ON DELETE SET NULL,
  expense_entry_id   uuid REFERENCES expense_entries(id) ON DELETE SET NULL,
  fixed_expense_id   uuid REFERENCES fixed_expenses(id) ON DELETE SET NULL,  -- deu baixa numa conta fixa prevista
  credit_card_bill_id uuid REFERENCES credit_card_bills(id) ON DELETE SET NULL, -- pagamento de fatura
  income_entry_id    uuid REFERENCES income_entries(id) ON DELETE SET NULL,
  transfer_id        uuid REFERENCES transfers(id) ON DELETE SET NULL,
  notes              text,
  processed_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, external_id)
);
CREATE INDEX IF NOT EXISTS bank_transactions_status_idx ON bank_transactions (review_status, date);
CREATE INDEX IF NOT EXISTS bank_transactions_account_idx ON bank_transactions (account_id, date);

-- Regras aprendidas: "texto do banco" → nome limpo + categoria + ação.
-- Cada correção que você faz na conversa vira uma regra aqui.
CREATE TABLE IF NOT EXISTS merchant_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pattern     text NOT NULL,                 -- comparado com description_raw, sem diferenciar maiúsculas
  match_type  text NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains', 'regex')),
  account_id  uuid REFERENCES accounts(id) ON DELETE CASCADE,  -- null = vale para todas as contas
  action      text NOT NULL DEFAULT 'expense'
              CHECK (action IN ('expense','income','transfer','bill_payment','ignored')),
  clean_name  text,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  notes       text,
  hits        int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (pattern, match_type, account_id)
);

ALTER TABLE bank_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_rules    ENABLE ROW LEVEL SECURITY;

CREATE POLICY "household_all" ON bank_transactions FOR ALL TO authenticated
  USING (public.is_household()) WITH CHECK (public.is_household());
CREATE POLICY "household_all" ON merchant_rules FOR ALL TO authenticated
  USING (public.is_household()) WITH CHECK (public.is_household());
