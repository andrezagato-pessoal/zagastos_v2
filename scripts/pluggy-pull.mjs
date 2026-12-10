#!/usr/bin/env node
// Coleta transações do Pluggy (conexões do Meu Pluggy) e grava em importar/.
// Não escreve no banco: quem processa o arquivo é a rotina /conferir do Claude Code.
//
// Uso:
//   node scripts/pluggy-pull.mjs                 # desde a última coleta (com 5 dias de folga)
//   node scripts/pluggy-pull.mjs --since 2026-11-01
//   node scripts/pluggy-pull.mjs --list          # só lista conexões e contas
//
// Configuração em .env.local (nunca commitado):
//   PLUGGY_CLIENT_ID=...
//   PLUGGY_CLIENT_SECRET=...
//   PLUGGY_ITEM_IDS=id1,id2,id3      # ids das conexões, vistos no dashboard.pluggy.ai

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const API = "https://api.pluggy.ai";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = resolve(ROOT, "importar");
const STATE_FILE = resolve(OUT_DIR, ".state.json");
const OVERLAP_DAYS = 5; // o Pluggy pode reescrever os últimos dias; a deduplicação é feita pelo id

export function parseEnv(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

export function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

export function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDate(d);
}

/** Monta a URL da próxima página a partir do campo `next` do /v2/transactions. */
export function nextUrl(next) {
  if (!next) return null;
  if (/^https?:\/\//.test(next)) return next;
  if (next.startsWith("/")) return `${API}${next}`;
  if (next.startsWith("?")) return `${API}/v2/transactions${next}`;
  return `${API}/v2/transactions?after=${encodeURIComponent(next)}`;
}

/** Só os campos que a rotina usa; reduz o arquivo e o que é lido na conversa. */
export function slimTransaction(t) {
  return {
    id: t.id,
    date: t.date ? String(t.date).slice(0, 10) : null,
    description: t.description ?? null,
    descriptionRaw: t.descriptionRaw ?? null,
    amount: t.amount,
    type: t.type, // DEBIT = saída, CREDIT = entrada
    status: t.status ?? null, // PENDING / POSTED
    paymentMethod: t.paymentData?.paymentMethod ?? null,
    counterparty:
      t.type === "DEBIT"
        ? (t.paymentData?.receiver?.name ?? null)
        : (t.paymentData?.payer?.name ?? null),
    installment: t.creditCardMetadata?.installmentNumber
      ? { number: t.creditCardMetadata.installmentNumber, total: t.creditCardMetadata.totalInstallments ?? null }
      : null,
    billId: t.creditCardMetadata?.billId ?? null,
    purchaseDate: t.creditCardMetadata?.purchaseDate ? String(t.creditCardMetadata.purchaseDate).slice(0, 10) : null,
  };
}

export function makeClient(fetchImpl = fetch) {
  let apiKey = null;

  async function request(url, init = {}) {
    const res = await fetchImpl(url, {
      ...init,
      headers: { "Content-Type": "application/json", ...(apiKey ? { "X-API-KEY": apiKey } : {}), ...init.headers },
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`Pluggy ${res.status} em ${url.replace(API, "")}: ${body.slice(0, 300)}`);
    return body ? JSON.parse(body) : null;
  }

  return {
    async auth(clientId, clientSecret) {
      const data = await request(`${API}/auth`, { method: "POST", body: JSON.stringify({ clientId, clientSecret }) });
      apiKey = data.apiKey;
    },
    getItem: (id) => request(`${API}/items/${encodeURIComponent(id)}`),
    async listAccounts(itemId) {
      const out = [];
      for (let page = 1; ; page++) {
        const data = await request(`${API}/accounts?itemId=${encodeURIComponent(itemId)}&pageSize=500&page=${page}`);
        out.push(...(data.results ?? []));
        if (!data.totalPages || page >= data.totalPages) break;
      }
      return out;
    },
    async listTransactions(accountId, dateFrom, dateTo) {
      const out = [];
      const q = new URLSearchParams({ accountId, dateFrom, dateTo });
      let url = `${API}/v2/transactions?${q}`;
      const seen = new Set();
      while (url && !seen.has(url)) {
        seen.add(url);
        const data = await request(url);
        out.push(...(data.results ?? []));
        url = nextUrl(data.next);
      }
      return out;
    },
  };
}

function parseArgs(argv) {
  const args = { list: false, since: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--list") args.list = true;
    else if (argv[i] === "--since") args.since = argv[++i];
  }
  if (args.since && !/^\d{4}-\d{2}-\d{2}$/.test(args.since)) throw new Error("--since precisa ser AAAA-MM-DD");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const envPath = resolve(ROOT, ".env.local");
  if (!existsSync(envPath)) throw new Error("Falta o arquivo .env.local (modelo em scripts/pluggy.env.example).");
  const env = { ...parseEnv(readFileSync(envPath, "utf8")), ...process.env };
  const { PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET } = env;
  const itemIds = (env.PLUGGY_ITEM_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!PLUGGY_CLIENT_ID || !PLUGGY_CLIENT_SECRET) throw new Error("Defina PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET no .env.local.");
  if (itemIds.length === 0) throw new Error("Defina PLUGGY_ITEM_IDS no .env.local (ids das conexões).");

  mkdirSync(OUT_DIR, { recursive: true });
  const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
  const today = isoDate(new Date());
  const since = args.since ?? (state.lastDateTo ? addDays(state.lastDateTo, -OVERLAP_DAYS) : addDays(today, -30));

  const client = makeClient();
  await client.auth(PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET);

  const result = { fetchedAt: new Date().toISOString(), dateFrom: since, dateTo: today, items: [] };
  for (const itemId of itemIds) {
    const item = await client.getItem(itemId);
    const accounts = await client.listAccounts(itemId);
    const entry = {
      id: item.id,
      connector: item.connector?.name ?? null,
      status: item.status,
      executionStatus: item.executionStatus ?? null,
      lastUpdatedAt: item.lastUpdatedAt ?? null,
      error: item.error?.message ?? null,
      accounts: [],
    };
    for (const a of accounts) {
      const acc = {
        id: a.id,
        type: a.type, // BANK / CREDIT
        subtype: a.subtype ?? null,
        name: a.name,
        marketingName: a.marketingName ?? null,
        number: a.number ?? null,
        owner: a.owner ?? null,
        balance: a.balance ?? null,
        credit: a.creditData
          ? {
              closeDate: a.creditData.balanceCloseDate ?? null,
              dueDate: a.creditData.balanceDueDate ?? null,
              limit: a.creditData.creditLimit ?? null,
              available: a.creditData.availableCreditLimit ?? null,
              minimumPayment: a.creditData.minimumPayment ?? null,
            }
          : null,
      };
      if (!args.list) acc.transactions = (await client.listTransactions(a.id, since, today)).map(slimTransaction);
      entry.accounts.push(acc);
    }
    result.items.push(entry);
  }

  if (args.list) {
    console.log(JSON.stringify(result.items, null, 2));
    return;
  }

  const stamp = result.fetchedAt.replace(/[:.]/g, "-");
  const file = resolve(OUT_DIR, `pluggy-${stamp}.json`);
  writeFileSync(file, JSON.stringify(result, null, 2));
  writeFileSync(STATE_FILE, JSON.stringify({ lastDateTo: today, lastFile: file }, null, 2));

  console.log(`Período: ${since} → ${today}`);
  for (const it of result.items) {
    console.log(`\n[${it.connector}] status ${it.status}${it.executionStatus ? ` / ${it.executionStatus}` : ""}, atualizado em ${it.lastUpdatedAt}${it.error ? ` — ERRO: ${it.error}` : ""}`);
    for (const a of it.accounts) console.log(`  ${a.type} ${a.name} (${a.id}): ${a.transactions.length} transações`);
  }
  console.log(`\nArquivo: ${file}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`Erro: ${err.message}`);
    process.exit(1);
  });
}
