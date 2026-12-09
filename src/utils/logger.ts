export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug(message: string): void;
}

export interface LoggerOptions {
  verbose?: boolean;
  jsonMode?: boolean;
  prefix?: string;
}

/**
 * All diagnostic output is written to stderr so stdout remains strictly reserved
 * for structured output (e.g., --json mode or MCP stdio protocol).
 */
export function createLogger(options: LoggerOptions = {}): Logger {
  const verbose = Boolean(options.verbose);
  const prefix = options.prefix ?? '[visect]';

  const writeLine = (level: string, message: string): void => {
    const tag = options.jsonMode ? `${prefix} ${level}:` : `${prefix}`;
    process.stderr.write(`${tag} ${message}\n`);
  };

  return {
    info(message: string) {
      writeLine('INFO', message);
    },
    warn(message: string) {
      writeLine('WARN', message);
    },
    error(message: string) {
      writeLine('ERROR', message);
    },
    debug(message: string) {
      if (verbose) {
        writeLine('DEBUG', message);
      }
    },
  };
}
