import mysql, { Pool } from "mysql2";
import { dbConfig } from "../config/config";
import logger from "./proxyLogger";

export class DBHelper {
  private static dbPool: Pool | null = null;
  private static initPromise: Promise<void> | null = null;

  // Static block executes automatically when the class is loaded
  static {
    DBHelper.init()
      .then(() => {
        logger.info("DBHelper initialized successfully.");
      })
      .catch((error) => {
        logger.error("FATAL: Database initialization failed:", error);
        process.exit(1); // Fail-fast: service cannot continue without database
      });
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
    // Performance note: When init() is called, dbPool is almost always null
    // (due to the guard in queryMysql: if (!DBHelper.dbPool) await init())
    // So checking initPromise first is faster for concurrent initialization scenarios
    if (this.initPromise) return this.initPromise;
    if (this.dbPool) return;

    this.initPromise = (async () => {
      try {
        // Create connection pool (lazy initialization, doesn't connect yet)
        DBHelper.dbPool = mysql.createPool(dbConfig.DB_URL);

        // Verify connection works by executing a health check query
        // This ensures the pool can actually connect to MySQL
        await new Promise<void>((resolve, reject) => {
          DBHelper.dbPool!.query("SELECT 1 AS health_check", (error) => {
            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
      } catch (error) {
        // Clean up failed initialization state to allow retry
        // This is important because:
        // 1. dbPool might have been created but health check failed
        // 2. We need to close the invalid pool to avoid resource leak
        // 3. Clear state allows future init() calls to retry initialization
        if (DBHelper.dbPool) {
          // Close the invalid pool (non-blocking, best effort)
          DBHelper.dbPool.end(() => {
            // Cleanup callback - error ignored as we're already in error state
          });
        }
        DBHelper.dbPool = null;
        DBHelper.initPromise = null;

        // Re-throw the error so caller knows initialization failed
        throw error;
      }
    })();

    return this.initPromise;
  }

  /**
   * Close database connection pool gracefully with timeout protection
   * @param timeoutMs - Timeout in milliseconds (default: 5000ms)
   * Prevents hanging if pool.end() takes too long or database is unresponsive
   */
  static async close(timeoutMs: number = 5000): Promise<void> {
    if (!DBHelper.dbPool) {
      return;
    }

    let timeoutHandle: NodeJS.Timeout;

    const timeoutPromise = new Promise<void>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error(`Database pool close timeout after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    const closePromise = new Promise<void>((resolve) => {
      DBHelper.dbPool!.end((err) => {
        if (err) {
          logger.error("Error closing database pool:", err);
        } else {
          logger.info("Database pool closed successfully");
        }
        resolve();
      });
    });

    try {
      await Promise.race([closePromise, timeoutPromise]);
      clearTimeout(timeoutHandle!);
    } catch (error) {
      clearTimeout(timeoutHandle!);
      logger.warn(
        "Database pool close timeout - forcing shutdown",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      DBHelper.dbPool = null;
      DBHelper.initPromise = null;
    }
  }
}
