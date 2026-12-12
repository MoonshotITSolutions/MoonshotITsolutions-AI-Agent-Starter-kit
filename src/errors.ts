export class LlmError extends Error {
  status: number | undefined;
  retryable: boolean;
  constructor(message: string, options: { status?: number; retryable: boolean }) {
    super(message);
    this.name = "LlmError";
    this.status = options.status;
    this.retryable = options.retryable;
  }
}

export class ConfigError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

export class CircuitOpenError extends Error {
  constructor() {
    super("Model provider is temporarily unavailable (circuit open)");
    this.name = "CircuitOpenError";
  }
}
