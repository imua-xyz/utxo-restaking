import mysql, { Pool } from "mysql2";
import { dbConfig } from "../config/config";
import logger from "./proxyLogger";

export class DBHelper {
  private static dbPool: Pool | null = null;
  private static initPromise: Promise<void> | null = null;
  private static isShuttingDown = false;

  // Static block executes automatically when the class is loaded
  static {
    // Skip auto-initialization in Jest test environment
    if (process.env.NODE_ENV !== "test") {
      DBHelper.init()
        .then(() => {
          logger.info("DBHelper initialized successfully.");
        })
        .catch((error) => {
          logger.error("FATAL: Database initialization failed:", error);
          process.exit(1); // Fail-fast: service cannot continue without database
        });
    }
  }

  static async queryMysql(sql: string, params?: any[], timeoutMs: number = 30000): Promise<any> {
    if (DBHelper.isShuttingDown) {
      throw new Error("Database is shutting down, new queries are not accepted");
    }

    // Wait for initialization to complete (solves race condition)
    if (!DBHelper.dbPool) {
      await DBHelper.init();
    }

    if (DBHelper.isShuttingDown || !DBHelper.dbPool) {
      throw new Error("Database is shutting down, query aborted");
    }

    const pool = DBHelper.dbPool;

    return new Promise((resolve, reject) => {
      // Add query timeout protection
      const timer = setTimeout(() => {
        reject(new Error(`Query timeout after ${timeoutMs}ms: ${sql.substring(0, 100)}...`));
      }, timeoutMs);

      pool.query(sql, params, (error, results) => {
        clearTimeout(timer);
        if (error) {
          logger.error("Error during queryMysql:", error);
          return reject(error);
        }
        resolve(results);
      });
    });
  }

  static async init(): Promise<void> {
    if (this.isShuttingDown) {
      throw new Error("Database shutdown in progress, initialization is disabled");
    }

    // Prevent duplicate initialization
    if (this.initPromise) return this.initPromise;
    if (this.dbPool) return;

    this.initPromise = (async () => {
      const pool = mysql.createPool(dbConfig.DB_URL);
      try {
        await new Promise<void>((resolve, reject) => {
          pool.query("SELECT 1 AS health_check", (error) => {
            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
        DBHelper.dbPool = pool;
      } catch (error) {
        DBHelper.initPromise = null;
        await new Promise<void>((resolve) => {
          pool.end((closeErr) => {
            if (closeErr) {
              logger.warn("Error while closing failed initialization pool:", closeErr);
            }
            resolve();
          });
        });
        throw error;
      }
    })();

    return this.initPromise;
  }

  static async close(): Promise<void> {
    // Block all subsequent init/query attempts as soon as shutdown starts.
    DBHelper.isShuttingDown = true;

    if (DBHelper.dbPool) {
      const pool = DBHelper.dbPool;
      DBHelper.dbPool = null;
      await new Promise<void>((resolve) => {
        pool.end((err) => {
          if (err) {
            logger.error("Error closing database pool:", err);
          }
          resolve();
        });
      });
    }
    DBHelper.initPromise = null;
  }

  /** @internal Reset all static state so the class can be re-initialised in tests. */
  static resetForTest(): void {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("resetForTest() is only available in test environment");
    }
    DBHelper.dbPool = null;
    DBHelper.initPromise = null;
    DBHelper.isShuttingDown = false;
  }
}
