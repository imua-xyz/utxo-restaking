"use strict";
var __awaiter =
  (this && this.__awaiter) ||
  function (thisArg, _arguments, P, generator) {
    function adopt(value) {
      return value instanceof P
        ? value
        : new P(function (resolve) {
            resolve(value);
          });
    }
    return new (P || (P = Promise))(function (resolve, reject) {
      function fulfilled(value) {
        try {
          step(generator.next(value));
        } catch (e) {
          reject(e);
        }
      }

      function rejected(value) {
        try {
          step(generator["throw"](value));
        } catch (e) {
          reject(e);
        }
      }

      function step(result) {
        result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected);
      }

      step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
  };
var __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const axios_mock_adapter_1 = __importDefault(require("axios-mock-adapter"));
const network_1 = require("../network/network");
const mock = new axios_mock_adapter_1.default(axios_1.default);
const baseUrl = "https://blockstream.info/testnet/api";
describe("network module", () => {
  afterEach(() => {
    mock.reset();
  });
  test("getAddressInfo", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const address = "test-address";
      const data = { balance: 1000 };
      mock.onGet(`${baseUrl}/address/${address}`).reply(200, data);
      const result = yield (0, network_1.getAddressInfo)(address, baseUrl);
      expect(result).toEqual(data);
    }));
  test("getScripthashInfo", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const scripthash = "test-scripthash";
      const data = { balance: 1000 };
      mock.onGet(`${baseUrl}/scripthash/${scripthash}`).reply(200, data);
      const result = yield (0, network_1.getScripthashInfo)(scripthash, baseUrl);
      expect(result).toEqual(data);
    }));
  test("getAddressMempoolTxs", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const address = "test-address";
      const data = [{ txid: "txid1", value: 1000 }];
      mock.onGet(`${baseUrl}/address/${address}/txs/mempool`).reply(200, data);
      const result = yield (0, network_1.getAddressMempoolTxs)(address, baseUrl);
      expect(result).toEqual(data);
    }));
  test("getScripthashMempoolTxs", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const scripthash = "test-scripthash";
      const data = [{ txid: "txid1", value: 1000 }];
      mock.onGet(`${baseUrl}/scripthash/${scripthash}/txs/mempool`).reply(200, data);
      const result = yield (0, network_1.getScripthashMempoolTxs)(scripthash, baseUrl);
      expect(result).toEqual(data);
    }));
  test("getAddressTxs", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const address = "test-address";
      const data = [{ txid: "txid1", value: 1000 }];
      mock.onGet(`${baseUrl}/address/${address}/txs`).reply(200, data);
      const result = yield (0, network_1.getAddressTxs)(address, baseUrl);
      expect(result).toEqual(data);
    }));
  test("getScripthashTxs", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const scripthash = "test-scripthash";
      const data = [{ txid: "txid1", value: 1000 }];
      mock.onGet(`${baseUrl}/scripthash/${scripthash}/txs`).reply(200, data);
      const result = yield (0, network_1.getScripthashTxs)(scripthash, baseUrl);
      expect(result).toEqual(data);
    }));
  test("getFeeRate", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const data = { 6: "2.5" };
      mock.onGet(`${baseUrl}/fee-estimates`).reply(200, data);
      const result = yield (0, network_1.getFeeRate)(baseUrl);
      expect(result).toBe(2.5);
    }));
  test("getUtxos", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const addr = "test-address";
      const data = [
        { txid: "txid1", vout: 0, value: 500, status: { confirmed: true } },
        { txid: "txid2", vout: 1, value: 1000, status: { confirmed: true } },
      ];
      mock.onGet(`${baseUrl}/address/${addr}/utxo`).reply(200, data);
      const result = yield (0, network_1.getUtxos)(addr, baseUrl);
      expect(result).toEqual([
        { txid: "txid2", vout: 1, value: 1000 },
        { txid: "txid1", vout: 0, value: 500 },
      ]);
    }));
  test("postTransaction", () =>
    __awaiter(void 0, void 0, void 0, function* () {
      const tx = "raw-transaction";
      const data = "transaction-id";
      mock.onPost(`${baseUrl}/tx`, tx).reply(200, data);
      const result = yield (0, network_1.postTransaction)(baseUrl, tx);
      expect(result).toBe(data);
    }));
});
//# sourceMappingURL=network.test.js.map
