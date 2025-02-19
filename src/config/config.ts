import dotenv from "dotenv";
dotenv.config();

/**
 * Returns the value of the environment variable.
 * @param {string} name The name of the environment variable.
 * @param {string} fallback The optional fallback value.
 * @return {string} The value of the environment variable, the fallback, or undefined.
 * @throws {Error} If the environment variable is not set and no fallback is provided.
 */
function getEnv(name: string, fallback?: string | null): string | null {
  const val = process.env[name] ?? fallback;
  if (val === undefined) {
    throw new Error(`Missing environment variable ${name}`);
  }
  // console.log(`current env check: ${name} and val: ${val}`);
  return val;
}

/**
 * Configuration for the Exocore chain.
 */
export const exoChainConfig = {
  /**
   * The RPC endpoint for the Exocore chain.
   */
  get EXOCORE_RPC() {
    return getEnv("EXOCORE_RPC")!.trim();
  },
  /**
   * The contract address on the Exocore chain.
   */
  get CONTRACT_ADDRESS() {
    return getEnv("CONTRACT_ADDRESS")!.trim();
  },
  /**
   * The witness address on the Exocore chain.
   */
  get WITNESS_ADDRESS() {
    return getEnv("WITNESS_ADDRESS")!.trim();
  },
  /**
   * The private key for the wallet on the Exocore chain.
   */
  get WALLET_PRIV_KEY() {
    return getEnv("WALLET_PRIV_KEY")!.trim();
  },
};

/**
 * Configuration for Bitcoin-related operations.
 */
export const btcConfig = {
  /**
   * The Bitcoin RPC configuration.
   */
  get BITCOIN_RPC() {
    return getEnv("BITCOIN_RPC")!.trim();
  },

  /**
   * The vault address to monitor.
   */
  get VAULT_ADDRESS() {
    return getEnv("VAULT_ADDRESS")!.trim();
  },

  /**
   * The reward vault address to monitor.
   */
  get REWARD_VAULT_ADDRESS() {
    return getEnv("REWARD_VAULT_ADDRESS")!.trim();
  },

  /**
   * The minimum amount in satoshis for Bitcoin transactions.
   */
  get DUST_THRESHOLD() {
    return Math.round(parseFloat(getEnv("DUST_THRESHOLD", "10")!.trim()));
  },

  /**
   * The number of decimal places for Bitcoin (satoshis).
   * Default is 8 if not specified in the environment.
   */
  get BTC_DECIMALS() {
    return parseInt(getEnv("BTC_DECIMALS", "8")!.trim(), 10);
  },

  /**
   * The minimum number of confirmations for Bitcoin transactions.
   * Default is 6 if not specified in the environment.
   */
  get MIN_CONFIRMATIONS() {
    return parseInt(getEnv("MIN_CONFIRMATIONS", "6")!.trim(), 10);
  },
};
/**
 * Configuration for Bitcoin transfers.
 */
export const transferConfig = {
  /**
   * The source Bitcoin address for transfers.
   */
  get FROM_ADDRESS() {
    return getEnv("FROM_ADDRESS")!.trim();
  },
  /**
   * The destination Bitcoin address for transfers.
   */
  get TO_ADDRESS() {
    return getEnv("TO_ADDRESS")!.trim();
  },
  /**
   * The amount to transfer in satoshis.
   */
  get AMOUNT() {
    return Math.round(parseFloat(getEnv("TRANSFER_AMOUNT_SATS", "546")!.trim()));
  },
};

/**
 * Configuration for the CubeSigner API.
 */
export const cubeSignerConfig = {
  /**
   * The token for authenticating with the CubeSigner API.
   */
  get CUBE_SIGNER_TOKEN() {
    return getEnv("CUBE_SIGNER_TOKEN", null);
  },
};

/**
 * Configuration for the database connection.
 */
export const dbConfig = {
  /**
   * The database connection URI.
   */
  get DB_URL() {
    return getEnv("DB_URL")!.trim();
  },
};
