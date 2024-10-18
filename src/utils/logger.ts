// src/utils/logger.ts

import winston from "winston";
import path from "path";
import fs from "fs";

interface LoggerOptions {
  serviceName: string;
  logDir?: string;
  level?: string;
}

function createLogger({ serviceName, logDir = "logs", level = "info" }: LoggerOptions) {
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }

  const logger = winston.createLogger({
    level: level,
    format: winston.format.combine(
      winston.format.timestamp({
        format: "YYYY-MM-DD HH:mm:ss",
      }),
      winston.format.errors({ stack: true }),
      winston.format.splat(),
      winston.format.json(),
    ),
    defaultMeta: { service: serviceName },
    transports: [
      new winston.transports.File({
        filename: path.join(logDir, `${serviceName}-error.log`),
        level: "error",
      }),
      new winston.transports.File({
        filename: path.join(logDir, `${serviceName}-combined.log`),
      }),
    ],
  });

  if (process.env.NODE_ENV !== "production") {
    logger.add(
      new winston.transports.Console({
        format: winston.format.combine(winston.format.colorize(), winston.format.simple()),
      }),
    );
  }

  return logger;
}

export { createLogger };
