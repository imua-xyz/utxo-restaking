import * as bitcoin from 'bitcoinjs-lib';

/**
   * Parses a Bitcoin address to extract the client account ID and type according to the UTXOGateway design
   * @param address The Bitcoin address to parse
   * @returns An object containing the clientAccountId and clientAccountType
   * @throws {Error} If the address format is not recognized
   */
export function parseClientAccount(address: string): { clientAccountId: string, clientAccountType: number } {
    try {
      // Get all network configurations
      const networks = [bitcoin.networks.bitcoin, bitcoin.networks.testnet, bitcoin.networks.regtest];
      
      // Try decoding as Base58Check address across all networks
      for (const network of networks) {
        try {
          const { version, hash } = bitcoin.address.fromBase58Check(address);
          
          // P2PKH address
          if (version === network.pubKeyHash) {
            return {
              clientAccountId: `0x${hash.toString('hex').padEnd(64, '0')}`,
              clientAccountType: 1 // P2PKH
            };
          }
          
          // P2SH address
          if (version === network.scriptHash) {
            return {
              clientAccountId: `0x${hash.toString('hex').padEnd(64, '0')}`,
              clientAccountType: 2 // P2SH
            };
          }
        } catch (e) {
          // Not a Base58Check address for this network, continue to next network
        }
      }
      
      // Try decoding as Bech32/Bech32m address
      for (const network of networks) {
        try {
          const decodedResult = bitcoin.address.fromBech32(address);
          
          // Check if the prefix matches the network's bech32 prefix
          if (decodedResult.prefix !== network.bech32) {
            continue;
          }
          
          // P2WPKH - SegWit v0 key hash
          if (decodedResult.version === 0 && decodedResult.data.length === 20) {
            return {
              clientAccountId: `0x${Buffer.from(decodedResult.data).toString('hex').padEnd(64, '0')}`,
              clientAccountType: 3 // P2WPKH
            };
          }
          
          // P2WSH - SegWit v0 script hash
          if (decodedResult.version === 0 && decodedResult.data.length === 32) {
            return {
              clientAccountId: `0x${Buffer.from(decodedResult.data).toString('hex')}`,
              clientAccountType: 4 // P2WSH
            };
          }
          
          // P2TR - Taproot address
          if (decodedResult.version === 1 && decodedResult.data.length === 32) {
            return {
              clientAccountId: `0x${Buffer.from(decodedResult.data).toString('hex')}`,
              clientAccountType: 5 // P2TR
            };
          }
          
          // If it's a valid Bech32 address but doesn't match our known types,
          // it's likely a future SegWit version or another format we don't support yet
        } catch (e) {
          // Not a valid Bech32 address for this network, continue to next network
        }
      }
      
      // If we reach here, the address doesn't match any known format
      throw new Error(`Unsupported Bitcoin address format: ${address}`);
    } catch (error) {
      throw error;
    }
  }