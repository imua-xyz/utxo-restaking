import mysql, { Pool } from "mysql2";
import { dbConfig } from "../config/config";
import logger from "./proxyLogger";

export class DBHelper {
  private static dbPool: Pool | null = null;
  private static initPromise: Promise<void> | null = null;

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
    // Wait for initialization to complete (solves race condition)
    if (!DBHelper.dbPool) {
      await DBHelper.init();
    }

    return new Promise((resolve, reject) => {
      // Add query timeout protection
      const timer = setTimeout(() => {
        reject(new Error(`Query timeout after ${timeoutMs}ms: ${sql.substring(0, 100)}...`));
      }, timeoutMs);

      DBHelper.dbPool!.query(sql, params, (error, results) => {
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
    // Prevent duplicate initialization
    if (this.initPromise) return this.initPromise;
    if (this.dbPool) return;

    this.initPromise = (async () => {
      DBHelper.dbPool = mysql.createPool(dbConfig.DB_URL);
      // Test connection with a simple query
      await new Promise<void>((resolve, reject) => {
        DBHelper.dbPool!.query("SELECT 1 AS health_check", (error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });
    })();

    return this.initPromise;
  }

  static async close(): Promise<void> {
    if (DBHelper.dbPool) {
      await new Promise<void>((resolve) => {
        DBHelper.dbPool!.end((err) => {
          if (err) {
            logger.error("Error closing database pool:", err);
          }
          resolve();
        });
      });
      DBHelper.dbPool = null;
      DBHelper.initPromise = null;
    }
  }
}
