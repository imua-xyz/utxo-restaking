/**
 * @file proxyLogger.ts
 * @description A simplified transparent logger proxy with basic caching.
 */

/**
 * @type {Array<Object>}
 * @description Simple cache for storing log messages before the real logger is available
 */
const cachedLogs: Array<{ level: string; args: any[] }> = [];

/**
 * @type {Proxy}
 * @description A proxy that transparently forwards logging calls to the real logger when available
 * or caches them for later processing
 */
const proxyLogger = new Proxy(
  {},
  {
    /**
     * @function get
     * @description Intercepts property access on the logger
     * @param {Object} target - The target object (unused)
     * @param {string|symbol} prop - The property being accessed
     * @returns {Function} - Either the real logger method or a caching function
     */
    get(target: any, prop: string | symbol) {
      // Get the real logger if it exists
      const realLogger = (global as any).__appLogger;

      // Handle standard logging methods
      if (typeof prop === "string" && ["debug", "info", "warn", "error", "trace"].includes(prop)) {
        // If we have a real logger with this method
        if (realLogger && typeof realLogger[prop] === "function") {
          // If we have cached logs, process them first
          if (cachedLogs.length > 0) {
            cachedLogs.forEach(({ level, args }) => {
              if (typeof realLogger[level] === "function") {
                realLogger[level](...args);
              }
            });
            cachedLogs.length = 0; // Clear the cache
          }

          // Return the real logger method
          return (...args: any[]) => realLogger[prop](...args);
        }

        // No real logger yet, cache logs and output to console
        return (...args: any[]) => {
          cachedLogs.push({ level: prop, args });
          console[prop as "log" | "info" | "warn" | "error"](`[CACHED] ${args[0]}`, ...args.slice(1));
        };
      }

      // Handle non-standard methods if the real logger exists
      if (realLogger && typeof realLogger[prop] === "function") {
        return (...args: any[]) => realLogger[prop](...args);
      }

      // Return a no-op function for unknown properties
      return () => {};
    },
  },
);

/**
 * @function setGlobalLogger
 * @description Sets the real logger instance globally
 * @param {any} logger - The logger instance to set globally
 */
export function setGlobalLogger(logger: any): void {
  (global as any).__appLogger = logger;
}

/**
 * @function getGlobalLogger
 * @description Gets the current global logger instance
 * @returns {any} The current logger instance or undefined if not set
 */
export function getGlobalLogger(): any {
  return (global as any).__appLogger;
}

/**
 * @exports proxyLogger
 * @description The proxy logger instance that can be used throughout the application
 */
export default proxyLogger as any;
