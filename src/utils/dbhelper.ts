import mysql, { Pool } from "mysql2";
import { dbConfig } from "../config/config";
import logger from "./proxyLogger";
export class DBHelper {
  private static dbPool: Pool;

  // Static block executes automatically when the class is loaded
  static {
    DBHelper.init()
      .then(() => {
        logger.info("DBHelper initialized successfully.");
      })
      .catch((error) => {
        logger.error("Error during DBHelper initialization:", error);
      });
  }

  static async queryMysql(sql: string, params?: any[]): Promise<any> {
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
}
