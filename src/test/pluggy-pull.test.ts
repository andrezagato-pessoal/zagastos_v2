import { describe, it, expect } from "vitest";
import { makeClient, nextUrl, slimTransaction, parseEnv, addDays, API } from "../../scripts/pluggy-pull.mjs";

type Call = { url: string; init: RequestInit };

function fakeFetch(routes: Record<string, unknown>, calls: Call[]) {
  return async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200 });
  };
}

describe("pluggy-pull", () => {
  it("lê .env com aspas e CRLF", () => {
    expect(parseEnv('A=1\r\nB="dois"\n# c\nC=\'tres\'')).toEqual({ A: "1", B: "dois", C: "tres" });
  });

  it("soma dias cruzando o mês", () => {
    expect(addDays("2026-12-03", -5)).toBe("2026-11-28");
  });

  it("monta a próxima página em qualquer formato de next", () => {
    expect(nextUrl(null)).toBeNull();
    expect(nextUrl("?after=abc")).toBe(`${API}/v2/transactions?after=abc`);
    expect(nextUrl("/v2/transactions?after=abc")).toBe(`${API}/v2/transactions?after=abc`);
    expect(nextUrl("abc")).toBe(`${API}/v2/transactions?after=abc`);
  });

  it("autentica, envia X-API-KEY e segue a paginação por cursor", async () => {
    const calls: Call[] = [];
    const client = makeClient(
      fakeFetch(
        {
          [`${API}/auth`]: { apiKey: "k123" },
          [`${API}/v2/transactions?accountId=acc1`]: { results: [{ id: "t1" }], next: "?after=c1" },
          [`${API}/v2/transactions?after=c1`]: { results: [{ id: "t2" }], next: null },
        },
        calls,
      ),
    );
    await client.auth("id", "secret");
    const txs = await client.listTransactions("acc1", "2026-12-01", "2026-12-10");
    expect(txs.map((t: { id: string }) => t.id)).toEqual(["t1", "t2"]);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ clientId: "id", clientSecret: "secret" });
    expect((calls[1].init.headers as Record<string, string>)["X-API-KEY"]).toBe("k123");
    expect(calls[1].url).toContain("dateFrom=2026-12-01");
  });

  it("propaga erro da API com status", async () => {
    const client = makeClient(async () => new Response('{"code":"CLIENT_KEYS_UNAUTHORIZED"}', { status: 401 }));
    await expect(client.auth("x", "y")).rejects.toThrow(/401/);
  });

  it("resume a transação de cartão parcelado", () => {
    const slim = slimTransaction({
      id: "t1",
      date: "2026-12-05T00:00:00.000Z",
      description: "Loja X",
      descriptionRaw: "PG *LOJA X 3/10",
      amount: 120.5,
      type: "DEBIT",
      status: "POSTED",
      creditCardMetadata: { installmentNumber: 3, totalInstallments: 10, billId: "b1" },
    });
    expect(slim).toMatchObject({ date: "2026-12-05", installment: { number: 3, total: 10 }, billId: "b1" });
  });
});
