// src/utils/logger.ts

import winston from "winston";
import path from "path";
import fs from "fs";
import "winston-daily-rotate-file"; // Import plugin for rotating log files

interface LoggerOptions {
  serviceName: string; // Name of the service for logging
  logDir?: string; // Directory to store log files (optional)
  level?: string; // Logging level (optional, defaults to "info")
}

function createLogger({ serviceName, logDir = process.env.LOG_DIR || "logs", level = "info" }: LoggerOptions) {
  // Ensure the log directory exists, create it if necessary
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }

  // Create a new Winston logger
  const logger = winston.createLogger({
    level: level, // Set the logging level
    levels: winston.config.npm.levels, // Use Winston's default logging levels
    format: winston.format.combine(
      winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }), // Add timestamp
            winston.format.errors({ stack: true }), // Include stack traces for errors
            winston.format.json(), // Output logs in JSON format
          ),
    defaultMeta: { service: serviceName }, // Add a default metadata field for the service name
    transports: [
      // Single log file for all logs, with daily rotation
      new winston.transports.DailyRotateFile({
        dirname: logDir, // Directory for log files
        filename: `${serviceName}-%DATE%.log`, // File name with date pattern
        datePattern: "YYYY-MM-DD", // Rotate logs daily
        maxSize: "20m", // Maximum size for a single log file (20 MB)
        maxFiles: "14d", // Retain logs for 14 days
      }),

      // Console transport for all environments (JSON format)
      new winston.transports.Console({
        format: winston.format.combine(
          winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }), // Add timestamp
          winston.format.errors({ stack: true }), // Include stack traces for errors
          winston.format.json(), // Output logs in JSON format
        ),
      }),
    ],
  });

  // Handle uncaught exceptions and log them to the same log file
  logger.exceptions.handle(
    new winston.transports.File({ filename: path.join(logDir, `${serviceName}-exceptions.log`) }),
  );
  // Handle unhandled promise rejections
  process.on("unhandledRejection", (reason) => {
    logger.error("Unhandled Rejection at Promise", reason);
  });
  return logger; // Return the configured logger instance
}

export { createLogger };
