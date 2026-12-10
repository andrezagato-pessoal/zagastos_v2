---
name: conferir
description: Rotina diária do ZaGastos — puxa as movimentações novas (Meu Pluggy ou extratos em importar/), limpa nomes, categoriza, lança no banco e resume o dia. Use quando o usuário pedir "conferir", "tem atualização?", "puxa os gastos", "importa o extrato" ou parecido.
---

# /conferir — rotina diária do ZaGastos

Você está processando extratos bancários reais da família. Trabalhe com cuidado, sem inventar dados, e sempre deixe o usuário ver o que vai ser gravado antes de gravar.

## 0. Pré-condições (cheque rápido, pare e avise se faltar algo)

- O conector **`zagastos-db`** (Supabase do ZaGastos) precisa estar disponível. **Nunca** use outro conector Supabase da sessão: o `supabase` / `supabase-staging` globais apontam para OUTRO app (escalas da igreja).
- Confirme que está no projeto certo: `SELECT name FROM accounts ORDER BY sort_order` deve trazer as contas da família (Zag, Andre, Bia, Conjunta, Nu André, Nu Bia...).
- Não leia `.env` / `.env.local`: contêm segredos. O script os lê sozinho.

## 1. Coletar

Escolha a fonte:

- **Meu Pluggy** (padrão): rode `node scripts/pluggy-pull.mjs`. Ele grava `importar/pluggy-<data>.json` e imprime o status de cada conexão.
  - Conexão com `status` diferente de `UPDATED`, ou `lastUpdatedAt` com mais de 2 dias → avise: o usuário precisa reconectar aquele banco em meu.pluggy.ai (a atualização de conexões do Meu Pluggy não pode ser forçada pela API).
  - Erro 401 → credenciais erradas ou secret vencido (vale 180 dias): o usuário gera outro em dashboard.pluggy.ai.
- **Arquivos baixados**: qualquer `.ofx` / `.csv` novo em `importar/`.
  - OFX: `external_id` = `FITID`; `provider = 'ofx'`.
  - CSV da conta Nubank: tem coluna "Identificador" → `external_id`.
  - CSV da fatura Nubank (date,title,amount) não tem id: use `csv:<conta>:<data>:<título>:<valor>:<n>` onde n é a ordem de linhas idênticas no arquivo. `provider = 'csv'`.

Nunca apague arquivos de `importar/`.

## 2. Mapear contas (só na primeira vez ou quando aparecer conta nova)

Cada conta do Pluggy precisa estar ligada a uma conta do ZaGastos via `accounts.pluggy_account_id`. Para contas sem vínculo, mostre nome/tipo/final do número e pergunte ao usuário qual conta do ZaGastos é. Grave o vínculo. Conta que o usuário não quer acompanhar: anote em `CLAUDE.md` (seção "Contas ignoradas") e pule.

## 3. Registrar o bruto

Para cada transação, insira em `bank_transactions` com `ON CONFLICT (provider, external_id) DO NOTHING`:
- `amount` sempre positivo; `direction = 'out'` para `type = DEBIT`, `'in'` para `CREDIT`.
  - Cartão (conta CREDIT): no Pluggy, valor positivo = compra; negativo = pagamento/estorno. Use o `type` e confira o sinal.
- `date`: para cartão, use `purchaseDate` se existir, senão `date`.
- Transações `PENDING` com data futura (parcelas futuras): **não** registre agora; entram quando chegarem.
- Guarde o objeto enxuto em `raw`.

Depois trabalhe só com `review_status = 'new'`.

## 4. Classificar

Para cada transação nova, nesta ordem:

1. **Regras** (`merchant_rules`): primeira regra cujo `pattern` casa com `description_raw` (contains = ILIKE '%pattern%'; regex = `~*`), priorizando regras da mesma conta. Aplique `action`, `clean_name`, `category_id`; incremente `hits`.
2. **Casamentos com o que já está previsto no app** (evita lançar duas vezes):
   - Saída em conta corrente ≈ `fixed_expenses` pendente do mesmo mês (valor ±5%, descrição parecida) → dar baixa: `status='paid'`, `actual_amount`, `paid_date`; ligar via `fixed_expense_id`.
   - Entrada ≈ `income_entries` pendente do mês → `status='received'`, `actual_amount`, `received_date`; ligar via `income_entry_id`.
   - Saída tipo "pagamento de fatura" / "NU PAGAMENTOS" na corrente → `bill_payment`; proponha marcar a `credit_card_bills` do cartão/mês como paga (`paid_amount`, `paid_date`) e ligue via `credit_card_bill_id`. Pagamento da fatura que aparece **dentro** do cartão (entrada no cartão) → `ignored`.
   - Saída de uma conta da casa + entrada de mesmo valor em outra conta da casa em até 2 dias → um registro em `transfers`, as duas linhas como `transfer` com o mesmo `transfer_id`.
3. **Seu julgamento** para o resto: nome limpo (ex.: `IFD*IFOOD BR` → "iFood", `PG *TON LOJA X` → "Loja X", `PIX ENVIADO J SILVA` → "Pix para J. Silva") e uma categoria existente em `categories`. Use valor, conta, contraparte e meio de pagamento como pistas. Marque confiança alta / baixa.
   - Atenção a gasto pessoal pago pela conta da empresa (Zag) e vice-versa: sinalize.
   - Estorno no cartão: tente casar com a compra original; se casar, `ignored` nas duas ou desconte, e pergunte.

## 5. Mostrar antes de gravar

Apresente UMA tabela por conta com: data, nome limpo, valor, categoria/ação, origem (regra / previsto / IA) e ⚠️ nas de baixa confiança. Agrupe as dúvidas no fim com perguntas objetivas (ex.: "PIX 350,00 para M. Souza em 08/12 — o que é?").

Grave só depois do "ok" do usuário (um ok por rodada basta). Correções dele valem para esta rodada **e** viram regra.

## 6. Gravar (numa transação SQL por lote)

- `expense` em conta corrente → `expense_entries` (`status='paid'`, `paid_date = date`).
- `expense` em cartão → `expense_entries` com `account_id` do cartão, `status='pending'` (o pagamento é controlado pela fatura). Parcelada: descrição "Nome (3/10)".
- `income` novo → `income_entries` com `month = to_char(date,'YYYY-MM')`, `estimated_amount = actual_amount = valor`, `status='received'`, `received_date = date`.
- `transfer` → `transfers`.
- Atualize a linha em `bank_transactions`: `review_status`, `clean_name`, `category_id`, ids ligados, `processed_at = now()`.
- `expense_entries.category_id` é obrigatório: se faltar categoria, a transação continua `new` e vai para as dúvidas.
- **Regras novas**: para cada correção do usuário (e para cada estabelecimento classificado com confiança alta que se repete), crie `merchant_rules` com o menor `pattern` estável (tire números de pedido, datas, parcelas). Avise quais regras criou.

## 7. Resumo do dia

Curto, em português:
- Total que saiu / entrou desde a última conferência, por pessoa/conta (André, Bia, Zag/empresa, cartões).
- Categorias que passaram de 80% do orçamento do mês (`monthly_budgets` vs gastos do mês).
- Faturas fechando ou vencendo nos próximos 5 dias (`accounts.closing_day/due_day`, `credit_card_bills`), com valor atual.
- Alertas: cobrança duplicada, assinatura nova, valor fora do padrão do estabelecimento, gasto pessoal na conta da empresa.
- Dúvidas que ficaram pendentes (`review_status = 'new'`).

Não dê recomendação de investimento.
