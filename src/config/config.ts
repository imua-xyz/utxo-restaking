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
 * Configuration for the Imua chain.
 */
export const imuaChainConfig = {
  /**
   * The RPC endpoint for the Imua chain.
   */
  get IMUA_RPC() {
    return getEnv("IMUA_RPC")!.trim();
  },
  /**
   * The contract address on the Imua chain.
   */
  get CONTRACT_ADDRESS() {
    return getEnv("CONTRACT_ADDRESS")!.trim();
  },
  /**
   * The witness address on the Imua chain.
   */
  get WITNESS_ADDRESS() {
    return getEnv("WITNESS_ADDRESS")!.trim();
  },
  /**
   * The private key for the wallet on the Imua chain.
   */
  get WALLET_PRIV_KEY() {
    return getEnv("WALLET_PRIV_KEY")!.trim();
  },
  get START_BLOCK_HEIGHT() {
    return parseInt(getEnv("START_BLOCK_HEIGHT", "3")!.trim(), 10);
  },
  /**
   * Whether IMUA RPC should be treated as initially available.
   * Allows disabling IMUA RPC without changing code.
   */
  get IS_IMUA_RPC_AVAILABLE() {
    return getEnv("IS_IMUA_RPC_AVAILABLE", "true")!.trim().toLowerCase() === "true";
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
   * Used for legacy session management when AWS Lambda rotation is not enabled.
   */
  get CUBE_SIGNER_TOKEN() {
    return getEnv("CUBE_SIGNER_TOKEN", null);
  },

  /**
   * AWS Secrets Manager ARN for CubeSigner session storage.
   * Required when USE_AWS_LAMBDA_ROTATION is enabled.
   */
  get AWS_SECRET_ARN() {
    return getEnv("CUBE_SIGNER_SECRET_ARN", null);
  },

  /**
   * Enable AWS Lambda rotation for CubeSigner session management.
   * When enabled, sessions are automatically refreshed by AWS Lambda.
   */
  get USE_AWS_LAMBDA_ROTATION() {
    return getEnv("USE_AWS_LAMBDA_ROTATION", "false")!.trim().toLowerCase() === "true";
  },

  /**
   * The timeout for MFA approval in milliseconds.
   * Default is 900000 (15 minutes) if not specified.
   */
  get MFA_TIMEOUT() {
    return parseInt(getEnv("CUBE_SIGNER_MFA_TIMEOUT", "900000")!.trim(), 10);
  },

  /**
   * The polling interval for MFA status in milliseconds.
   * Default is 10000 (10 seconds) if not specified.
   */
  get MFA_POLLING_INTERVAL() {
    return parseInt(getEnv("CUBE_SIGNER_MFA_POLLING_INTERVAL", "10000")!.trim(), 10);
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
