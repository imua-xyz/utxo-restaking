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
    format:
      process.env.NODE_ENV === "production"
        ? winston.format.combine(
            // Production environment: JSON format with timestamp
            winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
            winston.format.errors({ stack: true }), // Include stack traces for errors
            winston.format.json(), // Output logs in JSON format
          )
        : winston.format.combine(
            // Development environment: Colorized and readable format
            winston.format.colorize(), // Add colors to log levels
            winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }), // Add timestamp
            winston.format.printf(({ timestamp, level, message, stack }) => {
              return `${timestamp} [${level}]: ${stack || message}`; // Custom log format
            }),
          ),
    defaultMeta: { service: serviceName }, // Add a default metadata field for the service name
    transports: [
      // Rotate error logs daily
      new winston.transports.DailyRotateFile({
        dirname: logDir, // Directory for log files
        filename: `${serviceName}-%DATE%-error.log`, // File name with date pattern
        datePattern: "YYYY-MM-DD", // Rotate logs daily
        level: "error", // Only log errors
        maxSize: "20m", // Maximum size for a single log file (20 MB)
        maxFiles: "14d", // Retain logs for 14 days
      }),
      // Rotate combined logs daily
      new winston.transports.DailyRotateFile({
        dirname: logDir,
        filename: `${serviceName}-%DATE%-combined.log`,
        datePattern: "YYYY-MM-DD",
        maxSize: "20m",
        maxFiles: "14d",
      }),
    ],
  });

  // Add console transport for development environment
  if (process.env.NODE_ENV !== "production") {
    logger.add(
      new winston.transports.Console({
        format: winston.format.combine(
          winston.format.colorize(), // Add colors to log levels
          winston.format.simple(), // Simple log format for console
        ),
      }),
    );
  }

  // Handle uncaught exceptions and log them to a separate file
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
