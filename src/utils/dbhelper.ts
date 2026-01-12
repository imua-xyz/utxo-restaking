import mysql, { Pool } from "mysql2";
import { dbConfig } from "../config/config";
import logger from "./proxyLogger";

export class DBHelper {
  private static dbPool: Pool;
  private static isClosing = false;
  private static isShuttingDown = false;

  // Static block executes automatically when the class is loaded
  static {
    DBHelper.init()
      .then(() => {
        logger.info("DBHelper initialized successfully.");
        DBHelper.setupGracefulShutdown();
      })
      .catch((error) => {
        logger.error("Database initialization failed:", error);
        process.exit(1);
      });
  }

  static async queryMysql(sql: string, params?: any[]): Promise<any> {
    if (DBHelper.isClosing) {
      throw new Error("Database pool is closing, cannot execute query");
    }

    return new Promise((resolve, reject) => {
      DBHelper.dbPool.query(sql, params, (error, results) => {
        if (error) {
          logger.error("Error during queryMysql:", error);
          return reject(error);
        }
        resolve(results);
      });
    });
  }

  static async init() {
    if (!DBHelper.dbPool) {
      DBHelper.dbPool = mysql.createPool(dbConfig.DB_URL);
    }
  }

  /**
   * Gracefully close the database connection pool
   * @returns Promise that resolves when pool is closed
   */
  static async close(): Promise<void> {
    if (!DBHelper.dbPool || DBHelper.isClosing) {
      return;
    }

    DBHelper.isClosing = true;
    logger.info("Closing database connection pool...");

    return new Promise((resolve, reject) => {
      DBHelper.dbPool.end((err) => {
        if (err) {
          logger.error("Error closing database pool:", err);
          return reject(err);
        }
        logger.info("Database connection pool closed successfully");
        resolve();
      });
    });
  }

  /**
   * Setup handlers for graceful shutdown on process termination
   */
  private static setupGracefulShutdown(): void {
    const signals: NodeJS.Signals[] = ["SIGTERM", "SIGINT", "SIGUSR2"];

    const shutdownHandler = async (signal: string) => {
      if (DBHelper.isShuttingDown) {
        return;
      }
      DBHelper.isShuttingDown = true;

      logger.info(`Received ${signal}, shutting down...`);
      try {
        await DBHelper.close();
        process.exit(0);
      } catch (error) {
        logger.error("Shutdown error:", error);
        process.exit(1);
      }
    };

    signals.forEach((signal) => {
      process.on(signal, () => shutdownHandler(signal));
    });

    process.on("uncaughtException", (error) => {
      logger.error("Uncaught exception:", error);
      process.exit(1);
    });

    process.on("unhandledRejection", (reason) => {
      logger.error("Unhandled rejection:", reason);
      process.exit(1);
    });
  }
}
