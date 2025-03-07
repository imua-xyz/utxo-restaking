import { ethers } from "ethers";
import BigNumber from "bignumber.js";

/**
 * Converts a string to a UTF-8 byte array
 * @param str The string to convert
 * @returns UTF-8 byte array
 */
export function stringToUtf8Bytes(str: string): Uint8Array {
  return ethers.toUtf8Bytes(str);
}

/**
 * Restores a UTF-8 byte array to a string
 * @param bytes UTF-8 byte array or hexadecimal string
 * @returns The restored string
 */
export function utf8BytesToString(bytes: Uint8Array | string): string {
  if (typeof bytes === "string") {
    // If input is a string, assume it's a hexadecimal string
    bytes = ethers.getBytes(bytes);
  }
  return ethers.toUtf8String(bytes);
}

/**
 * Converts a UTF-8 byte array to a hexadecimal string
 * @param bytes UTF-8 byte array
 * @returns Hexadecimal string
 */
export function utf8BytesToHex(bytes: Uint8Array): string {
  return ethers.hexlify(bytes);
}

/**
 * Converts a hexadecimal string to a UTF-8 byte array
 * @param hex Hexadecimal string
 * @returns UTF-8 byte array
 */
export function hexToUtf8Bytes(hex: string): Uint8Array {
  return ethers.getBytes(hex);
}

/**
 * Converts a hexadecimal string to a checksummed Ethereum address.
 *
 * @param {string} hexStr - The hexadecimal string to convert
 * @returns {string} The checksummed Ethereum address
 * @throws Will throw an error if the input is not a valid address
 */
export function hexToAddress(hexStr: string): string {
  return ethers.getAddress(hexStr);
}

/**
 * Converts an ethers.BigNumber to a decimal string representation.
 * The input is divided by 10^18 to adjust for 18 decimal places.
 * @param {ethers.BigNumber} amount - The amount to convert
 * @returns {string} The converted amount as a decimal string
 */
export function convertToBigDecimal(amount: BigNumber): string {
  const amountString = amount.toString();
  const bigNumber = new BigNumber(amountString);

  // Divide by 10^18 to convert to decimal representation
  const decimalValue = bigNumber.dividedBy(new BigNumber(10).pow(18));

  // Convert to string and remove trailing zeros and decimal point (if any)
  const result = decimalValue.toFixed().replace(/\.?0+$/, "");

  return result || "0";
}
