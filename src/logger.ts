export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export type LoggerOptions = {
  level?: LogLevel;
  write?: (line: string) => void;
  base?: Record<string, unknown>;
  /** Applied to every finished line. Use it to mask secrets. */
  redact?: (line: string) => string;
};

/** Small structured logger: one JSON object per line, with fields such as requestId and userId. */
export class Logger {
  private level: LogLevel;
  private write: (line: string) => void;
  private base: Record<string, unknown>;
  private redact: (line: string) => string;

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? "info";
    this.write = options.write ?? ((line) => void process.stderr.write(line + "\n"));
    this.base = options.base ?? {};
    this.redact = options.redact ?? ((line) => line);
  }

  child(fields: Record<string, unknown>): Logger {
    return new Logger({
      level: this.level,
      write: this.write,
      base: { ...this.base, ...fields },
      redact: this.redact,
    });
  }

  debug(msg: string, fields?: Record<string, unknown>): void {
    this.log("debug", msg, fields);
  }
  info(msg: string, fields?: Record<string, unknown>): void {
    this.log("info", msg, fields);
  }
  warn(msg: string, fields?: Record<string, unknown>): void {
    this.log("warn", msg, fields);
  }
  error(msg: string, fields?: Record<string, unknown>): void {
    this.log("error", msg, fields);
  }

  private log(level: Exclude<LogLevel, "silent">, msg: string, fields?: Record<string, unknown>): void {
    if (ORDER[level] < ORDER[this.level]) return;
    const entry = { time: new Date().toISOString(), level, msg, ...this.base, ...fields };
    this.write(this.redact(JSON.stringify(entry)));
  }
}

export const silentLogger = new Logger({ level: "silent" });
