import mysql, { Pool } from "mysql2";
import { dbConfig } from "../config/config";
export class DBHelper {
  private static dbPool: Pool;

  // Static block executes automatically when the class is loaded
  static {
    DBHelper.init()
      .then(() => {
        console.log("DBHelper initialized successfully.");
      })
      .catch((error) => {
        console.error("Error during DBHelper initialization:", error);
      });
  }

  static async queryMysql(sql: string, params?: any[]): Promise<any> {
    return new Promise((resolve, reject) => {
      DBHelper.dbPool.query(sql, params, (error, results) => {
        if (error) {
          return reject(error);
        }
        console.log("Query Results:", results);
        resolve(results);
      });
    });
  }

  static async init() {
    if (!DBHelper.dbPool) {
      // DBHelper.dbPool = mysql.createPool({
      //   host: "127.0.0.1",
      //   port: 3306,
      //   user: "root",
      //   password: "new_secure_password",
      //   database: "btc_monitor",
      //   waitForConnections: true,
      //   connectionLimit: 10,
      //   queueLimit: 0,
      //   connectTimeout: 30000,
      // });
      DBHelper.dbPool = mysql.createPool(dbConfig.DB_URL);
    }
  }
}
