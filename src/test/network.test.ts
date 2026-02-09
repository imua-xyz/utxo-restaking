jest.setTimeout(60 * 1000);

jest.mock("superagent", () => {
  const testAddress = "tb1qpgk5kcsyh5vem49n4dsw8r7x20s42w0p27p0km";
  const testScripthash = "011680584c454e1f3df0aea74f3928ea5f5bfb1da6df106218bf7ae614007299";

  type MockResponse = { body: any; text: string };

  const buildResponse = (method: "GET" | "POST", url: string): MockResponse => {
    // Only the GET endpoints used by tests are supported here.
    if (method === "POST") return { body: { txid: "transaction_id" }, text: "" };

    if (url.endsWith(`/address/${testAddress}`)) return { body: { balance: 1000 }, text: "" };
    if (url.endsWith(`/scripthash/${testScripthash}`)) return { body: { balance: 1000 }, text: "" };

    if (url.endsWith(`/address/${testAddress}/txs`))
      return { body: [{ txid: "txid1", status: { confirmed: false } }], text: "" };
    if (url.endsWith(`/scripthash/${testScripthash}/txs`))
      return { body: [{ txid: "txid1", status: { confirmed: false } }], text: "" };

    if (url.endsWith(`/address/${testAddress}/txs/mempool`)) {
      return {
        body: [
          { txid: "txid1", status: { confirmed: true, block_height: 100, block_hash: "hash1" } },
          { txid: "txid2", status: { confirmed: true, block_height: 101, block_hash: "hash2" } },
        ],
        text: "",
      };
    }
    if (url.endsWith(`/scripthash/${testScripthash}/txs/mempool`)) {
      return {
        body: [
          { txid: "txid1", status: { confirmed: true, block_height: 100, block_hash: "hash1" } },
          { txid: "txid2", status: { confirmed: true, block_height: 101, block_hash: "hash2" } },
        ],
        text: "",
      };
    }

    if (url.endsWith("/fee-estimates")) return { body: { "6": 5, "3": 25, "1": 35 }, text: "" };

    if (url.endsWith(`/address/${testAddress}/utxo`)) {
      return {
        body: [
          { txid: "txid1", vout: 0, value: 1000, status: { confirmed: true, block_height: 100, block_hash: "hash1" } },
          { txid: "txid2", vout: 0, value: 1000, status: { confirmed: false, block_height: 101, block_hash: "hash2" } },
        ],
        text: "",
      };
    }
    if (url.endsWith(`/scripthash/${testScripthash}/utxo`)) {
      return {
        body: [
          { txid: "txid1", vout: 0, value: 1000, status: { confirmed: true, block_height: 100, block_hash: "hash1" } },
          { txid: "txid2", vout: 0, value: 1000, status: { confirmed: false, block_height: 101, block_hash: "hash2" } },
        ],
        text: "",
      };
    }

    // Default: empty response to avoid real network usage in tests.
    return { body: {}, text: "" };
  };

  class MockRequest {
    private readonly method: "GET" | "POST";
    private readonly url: string;

    constructor(method: "GET" | "POST", url: string) {
      this.method = method;
      this.url = url;
    }

    set(): this {
      return this;
    }

    timeout(): this {
      return this;
    }

    send(): this {
      return this;
    }

    then<TResult1 = any, TResult2 = never>(
      onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      return Promise.resolve(buildResponse(this.method, this.url)).then(onfulfilled as any, onrejected as any);
    }

    catch<TResult = never>(
      onrejected?: ((reason: any) => TResult | PromiseLike<TResult>) | null,
    ): Promise<any | TResult> {
      return this.then(undefined, onrejected);
    }
  }

  return {
    get: (url: string) => new MockRequest("GET", url),
    post: (url: string) => new MockRequest("POST", url),
  };
});

import {
  getAddressInfo,
  getAddressMempoolTxs,
  getAddressTxs,
  getFeeRate,
  getScripthashInfo,
  getScripthashMempoolTxs,
  getScripthashTxs,
  getScripthashUtxos,
  getUtxos,
} from "../network/network";

const baseUrl = "https://blockstream.info/testnet/api";
const testAddress = "tb1qpgk5kcsyh5vem49n4dsw8r7x20s42w0p27p0km";
const testScripthash = "011680584c454e1f3df0aea74f3928ea5f5bfb1da6df106218bf7ae614007299";

describe("network module", () => {
  test("getAddressInfo", async () => {
    const result = await getAddressInfo(testAddress, baseUrl);
    expect(result).toEqual({ balance: 1000 });
  });

  test("getScripthashInfo", async () => {
    const result = await getScripthashInfo(testScripthash, baseUrl);
    expect(result).toEqual({ balance: 1000 });
  });

  test("getAddressTxs", async () => {
    const result = await getAddressTxs(testAddress, baseUrl);
    expect(result).toEqual([{ txid: "txid1", status: { confirmed: false } }]);
  });

  test("getScripthashTxs", async () => {
    const result = await getScripthashTxs(testScripthash, baseUrl);
    expect(result).toEqual([{ txid: "txid1", status: { confirmed: false } }]);
  });

  test("getAddressMempoolTxs", async () => {
    const result = await getAddressMempoolTxs(testAddress, baseUrl);
    expect(result).toEqual([
      { txid: "txid1", status: { confirmed: true, block_height: 100, block_hash: "hash1" } },
      { txid: "txid2", status: { confirmed: true, block_height: 101, block_hash: "hash2" } },
    ]);
  });

  test("getScripthashMempoolTxs", async () => {
    const result = await getScripthashMempoolTxs(testScripthash, baseUrl);
    expect(result).toEqual([
      { txid: "txid1", status: { confirmed: true, block_height: 100, block_hash: "hash1" } },
      { txid: "txid2", status: { confirmed: true, block_height: 101, block_hash: "hash2" } },
    ]);
  });

  test("getFeeRate", async () => {
    const result = await getFeeRate(baseUrl);
    expect(result).toBe(5);
  });

  test("getUtxos", async () => {
    const result = await getUtxos(testAddress, baseUrl);
    expect(result).toEqual([{ txid: "txid1", vout: 0, value: 1000, tx: "txid1" }]);
  });

  test("getScripthashUtxos", async () => {
    const result = await getScripthashUtxos(testScripthash, baseUrl);
    expect(result).toEqual([{ txid: "txid1", vout: 0, value: 1000, tx: "txid1" }]);
  });

  // test('postTransaction', async () => {
  //     const result = await postTransaction('transaction_hex', baseUrl);
  //     expect(result).toEqual({ txid: 'transaction_id' });
  // });
});
