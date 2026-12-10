# ZaGastos

App de controle financeiro da família (André, Bia) e da empresa (conta "Zag"). React + Vite + shadcn, dados no Supabase.

## Banco de dados

- Projeto Supabase do ZaGastos: acessar **somente** pelo conector `zagastos-db` (definido em `.mcp.json`).
- Os conectores globais `supabase` e `supabase-staging` apontam para OUTRO app (escalas da igreja). Nunca use para o ZaGastos.
- Schema: `supabase/migrations/`. Acesso exige login (Supabase Auth) e a pessoa estar em `household_members`.
- Sem cadastro público: contas são criadas no painel do Supabase.

## Rotina diária

`/conferir` (em `.claude/skills/conferir/SKILL.md`): coleta do Meu Pluggy (`scripts/pluggy-pull.mjs`) ou de extratos em `importar/`, categoriza, lança e resume.

- `importar/` e `.env.local` têm dados bancários/segredos: nunca commitar, nunca colar conteúdo de `.env*` na conversa.
- Regras de categorização aprendidas ficam na tabela `merchant_rules`, não neste arquivo.

## Contas ignoradas

(nenhuma ainda)
