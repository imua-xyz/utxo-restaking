jest.setTimeout(60 * 1000);
import superagent from "superagent";
// @ts-ignore
import superagentMock from "superagent-mock";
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

// Mock setup
const mockConfig = [
  {
    pattern: "https://blockstream.info/testnet/api/(.*)",
    fixtures: (match: any, params: any, headers: any, context: any) => {
      switch (match[1]) {
        case `address/${testAddress}`:
          return { balance: 1000 };
        case `scripthash/${testScripthash}`:
          return { balance: 1000 };
        case `address/${testAddress}/txs`:
          return [{ txid: "txid1", status: { confirmed: false } }];
        case `scripthash/${testScripthash}/txs`:
          return [{ txid: "txid1", status: { confirmed: false } }];
        case `address/${testAddress}/txs/mempool`:
          return [
            { txid: "txid1", status: { confirmed: true, block_height: 100, block_hash: "hash1" } },
            { txid: "txid2", status: { confirmed: true, block_height: 101, block_hash: "hash2" } },
          ];
        case `scripthash/${testScripthash}/txs/mempool`:
          return [
            { txid: "txid1", status: { confirmed: true, block_height: 100, block_hash: "hash1" } },
            { txid: "txid2", status: { confirmed: true, block_height: 101, block_hash: "hash2" } },
          ];
        case "fee-estimates":
          return { "6": 5, "3": 25, "1": 35 };
        case `address/${testAddress}/utxo`:
          return [
            {
              txid: "txid1",
              vout: 0,
              value: 1000,
              status: { confirmed: true, block_height: 100, block_hash: "hash1" },
            },
            {
              txid: "txid2",
              vout: 0,
              value: 1000,
              status: { confirmed: false, block_height: 101, block_hash: "hash2" },
            },
          ];
        case `scripthash/${testScripthash}/utxo`:
          return [
            {
              txid: "txid1",
              vout: 0,
              value: 1000,
              status: { confirmed: true, block_height: 100, block_hash: "hash1" },
            },
            {
              txid: "txid2",
              vout: 0,
              value: 1000,
              status: { confirmed: false, block_height: 101, block_hash: "hash2" },
            },
          ];
        default:
          return {};
      }
    },
    get: (match: any, data: any) => {
      return {
        body: data,
      };
    },
    post: (match: any, data: any) => {
      return {
        body: { txid: "transaction_id" },
      };
    },
  },
];

const mock = superagentMock(superagent, mockConfig);

const baseUrl = "https://blockstream.info/testnet/api";
const testAddress = "tb1qpgk5kcsyh5vem49n4dsw8r7x20s42w0p27p0km";
const testScripthash = "011680584c454e1f3df0aea74f3928ea5f5bfb1da6df106218bf7ae614007299";

describe("network module", () => {
  afterAll(() => {
    mock.unset();
    setTimeout(() => process.exit(1), 6000);
  });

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
    expect(result).toEqual([{ txid: "txid1", vout: 0, value: 1000 }]);
  });

  test("getScripthashUtxos", async () => {
    const result = await getScripthashUtxos(testScripthash, baseUrl);
    expect(result).toEqual([{ txid: "txid1", vout: 0, value: 1000 }]);
  });

  // test('postTransaction', async () => {
  //     const result = await postTransaction('transaction_hex', baseUrl);
  //     expect(result).toEqual({ txid: 'transaction_id' });
  // });
});
