// src/utils/logger.ts

import winston from "winston";
import path from "path";
import fs from "fs";
import "winston-daily-rotate-file"; // Import plugin for rotating log files

/**
 * Options for creating a logger instance
 * @interface LoggerOptions
 */
interface LoggerOptions {
  /** Name of the service using the logger */
  serviceName: string;
  /** Directory to store log files (defaults to "logs" or env.LOG_DIR) */
  logDir?: string;
  /** Minimum log level (defaults to "info") */
  level?: string;
}

/**
 * Helper function to safely stringify objects containing BigInt values
 * @param {any} obj - Object that may contain BigInt values
 * @returns {string} JSON string with BigInt values converted to strings
 */
function safeStringify(obj: any): string {
  return JSON.stringify(obj, (key, value) => (typeof value === "bigint" ? value.toString() : value));
}
/**
 * Creates a configured Winston logger with compact YYYYMMDD timestamp format
 *
 * @param {LoggerOptions} options - Configuration options for the logger
 * @param {string} options.serviceName - Name of the service using the logger
 * @param {string} [options.logDir] - Directory to store log files
 * @param {string} [options.level] - Minimum log level
 * @returns {winston.Logger} Configured Winston logger instance
 */
function createLogger({
  serviceName,
  logDir = process.env.LOG_DIR || "logs",
  level = "info",
}: LoggerOptions): winston.Logger {
  // Ensure log directory exists
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }

  /**
   * Custom format that uses compact YYYYMMDD timestamp format
   * and minimizes output size by using short field names
   */
  const compactFormat = winston.format.combine(
    winston.format.timestamp({ format: "YYYYMMDD HH:mm:ss" }),
    winston.format.errors({ stack: true }),
    winston.format.printf((info) => {
      // Extract fields from an info object, excluding service
      const { timestamp, level, message, service, ...rest } = info;
      const logObject = {
        t: timestamp,
        l: level,
        m: message,
        ...(Object.keys(rest).length ? rest : {}),
      };
      // Use safe stringify to handle BigInt values
      return safeStringify(logObject);
    }),
  );
  // Create and configure the logger
  const logger = winston.createLogger({
    level: level,
    levels: winston.config.npm.levels,
    defaultMeta: { service: serviceName }, // internal use only, not output
    transports: [
      // File transport with daily rotation
      new winston.transports.DailyRotateFile({
        dirname: logDir,
        filename: `${serviceName}-%DATE%.log`,
        datePattern: "YYYYMMDD",
        maxSize: "20m",
        maxFiles: "14d",
        format: compactFormat,
      }),

      // Console transport for development
      new winston.transports.Console({
        format: compactFormat,
      }),
    ],
  });

  // Handle uncaught exceptions
  logger.exceptions.handle(
    new winston.transports.File({
      filename: path.join(logDir, `${serviceName}-exceptions.log`),
      format: compactFormat,
    }),
  );
  // Handle unhandled promise rejections
  process.on("unhandledRejection", (reason) => {
    logger.error("Unhandled Rejection at Promise", reason);
  });

  return logger;
}

export { createLogger };
