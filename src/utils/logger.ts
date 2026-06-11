/**
 * Tiny namespaced logger. Every module creates its own logger so console
 * output is greppable by area (e.g. "[waf:autofill]"). Verbosity is gated by
 * a build-time flag plus a runtime override stored in chrome.storage for field
 * debugging without rebuilding.
 */

const PREFIX = 'waf';

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

// In production builds Vite replaces import.meta.env.DEV with a literal.
let minLevel: Level = import.meta.env.DEV ? 'debug' : 'info';

export function setLogLevel(level: Level): void {
  minLevel = level;
}

export interface Logger {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export function createLogger(namespace: string): Logger {
  const tag = `[${PREFIX}:${namespace}]`;
  const emit = (level: Level, method: 'log' | 'warn' | 'error') =>
    (...args: unknown[]) => {
      if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return;
      // eslint-disable-next-line no-console
      console[method](tag, ...args);
    };

  return {
    debug: emit('debug', 'log'),
    info: emit('info', 'log'),
    warn: emit('warn', 'warn'),
    error: emit('error', 'error'),
  };
}
