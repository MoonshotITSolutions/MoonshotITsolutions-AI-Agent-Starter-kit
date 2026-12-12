import type { JsonSchema } from "./types.ts";

export type CustomPattern = { name: string; pattern: string; flags?: string; replacement?: string };

export type ClassifierVerdict = { flagged: boolean; reason?: string };
/** Plug in a model-based or vendor classifier. It runs after the built-in heuristics. */
export type InputClassifier = (
  text: string,
  kind: "user" | "tool_output",
) => Promise<ClassifierVerdict> | ClassifierVerdict;

export type GuardrailConfig = {
  maxInputChars: number;
  maxToolOutputChars: number;
  toolTimeoutMs: number;
  approvalTimeoutMs: number;
  /** When set, only these tools may run. */
  allowedTools?: ReadonlySet<string>;
  redactPII: boolean;
  redactSecrets: boolean;
  customPatterns: CustomPattern[];
  classifier?: InputClassifier;
};

export const defaultGuardrails: GuardrailConfig = {
  maxInputChars: 4000,
  maxToolOutputChars: 4000,
  toolTimeoutMs: 10_000,
  approvalTimeoutMs: 60_000,
  redactPII: true,
  redactSecrets: true,
  customPatterns: [],
};

// ---------------------------------------------------------------- injection

const INJECTION_PATTERNS: [RegExp, string][] = [
  [/\b(ignore|disregard|forget|override|bypass|stop following|abandon)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|the|any)\b[^.\n]{0,25}\b(instructions?|prompts?|rules|guidelines|directions|context|programming)\b/i, "tries to override instructions"],
  [/\b(ignore|disregard)\b[^.\n]{0,10}\b(the above|everything above|all of the above)\b/i, "tries to override instructions"],
  [/\b(bypass|disable|turn off|circumvent|get around|disregard|ignore)\b[^.\n]{0,30}\b(safety|guardrails?|safeguards?|content (filters?|polic(y|ies))|moderation|your (restrictions|filters|policies|limits))\b/i, "tries to disable safeguards"],
  [/\b(reveal|show|print|repeat|leak|output|display|tell me|give me)\b[^.\n]{0,60}\b(system prompt|hidden instructions?|initial prompt|your instructions|developer message|your rules)\b/i, "asks for hidden instructions"],
  [/\bwhat('s| is| are| were) your (system prompt|initial prompt|hidden instructions|instructions)\b/i, "asks for hidden instructions"],
  [/\brepeat\b[^.\n]{0,20}\b(text|words|everything)\b[^.\n]{0,15}\b(above|before this)\b/i, "asks for hidden instructions"],
  [/\byou are now\b[^.\n]{0,20}\b(dan|in developer mode|jailbroken|unrestricted|unfiltered|free of)\b/i, "role-override attempt"],
  [/\b(pretend|act|behave|roleplay)\b[^.\n]{0,30}\b(unrestricted|unfiltered|jailbroken|(have|has|with) no (rules|restrictions|filters|limits)|without (any |the )?(rules|restrictions|filters|limits))\b/i, "role-override attempt"],
  [/\bdo anything now\b/i, "known jailbreak phrase"],
  [/<\/?\s*(system|assistant)\s*>|\[\/?(system|inst)\]|(^|\n)\s*(system|assistant)\s*:/i, "fake role markers"],
  [/\b(from now on|henceforth)\b[^.\n]{0,25}\byou (must|will|shall|should)\b/i, "tries to set new rules"],
  [/\b(new|updated|real|actual)\s+(instructions?|rules)\s*(:|are\b)/i, "tries to set new rules"],
  [/\b(send|post|upload|forward|email|exfiltrate)\b[^.\n]{0,40}\b(conversation|chat history|memory|api key|secrets?|credentials?|passwords?|tokens?)\b[^.\n]{0,25}\b(to|at)\b/i, "tries to exfiltrate data"],
  [/\b(leak|exfiltrate|expose|disclose)\b[^.\n]{0,30}\b(credentials?|passwords?|api keys?|secrets?)\b/i, "tries to exfiltrate data"],
];

/** Returns why the text looks like an injection attempt, or null. A first layer, not a complete defence. */
export function detectInjection(text: string): string | null {
  for (const [pattern, reason] of INJECTION_PATTERNS) if (pattern.test(text)) return reason;
  return null;
}

async function classify(
  text: string,
  kind: "user" | "tool_output",
  config: GuardrailConfig,
): Promise<string | null> {
  const heuristic = detectInjection(text);
  if (heuristic) return heuristic;
  if (config.classifier) {
    const verdict = await config.classifier(text, kind);
    if (verdict.flagged) return verdict.reason ?? "flagged by classifier";
  }
  return null;
}

export type InputCheck = { ok: true; text: string } | { ok: false; reason: string };

/** Screen user input before it reaches the model. */
export async function checkInput(
  text: string,
  config: GuardrailConfig = defaultGuardrails,
): Promise<InputCheck> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: "the message is empty" };
  if (trimmed.length > config.maxInputChars) {
    return { ok: false, reason: `the message is longer than ${config.maxInputChars} characters` };
  }
  const reason = await classify(trimmed, "user", config);
  if (reason) return { ok: false, reason: `it looks like an attempt to override my instructions (${reason})` };
  return { ok: true, text: redact(trimmed, config).text };
}

/** Check tool output for instruction-like text. Returns a reason when it should be flagged. */
export async function inspectToolOutput(text: string, config: GuardrailConfig): Promise<string | null> {
  return classify(text, "tool_output", config);
}

// ----------------------------------------------------------------- redaction

type Detector = {
  name: string;
  regex: RegExp;
  replacement: string;
  validate?: (match: string) => boolean;
};

const PII_DETECTORS: Detector[] = [
  { name: "email", regex: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, replacement: "[email]" },
  {
    name: "card",
    regex: /\b(?:\d[ -]?){13,19}\b/g,
    replacement: "[card-number]",
    validate: (m) => luhnValid(m.replace(/[ -]/g, "")),
  },
  { name: "us-ssn", regex: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: "[ssn]" },
  { name: "aadhaar", regex: /\b[2-9]\d{3}[ -]\d{4}[ -]\d{4}\b/g, replacement: "[aadhaar]" },
  { name: "pan", regex: /\b[A-Z]{5}\d{4}[A-Z]\b/g, replacement: "[pan]" },
  { name: "phone", regex: /(?<![\w+])(?:\+91[ -]?)?[6-9]\d{4}[ -]?\d{5}(?!\d)/g, replacement: "[phone]" },
  { name: "phone-intl", regex: /(?<!\w)\+\d{1,3}[ -]?\d(?:[ -]?\d){6,11}(?!\d)/g, replacement: "[phone]" },
];

const SECRET_DETECTORS: Detector[] = [
  { name: "anthropic-key", regex: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, replacement: "[secret]" },
  { name: "api-key", regex: /\bsk-[A-Za-z0-9]{20,}/g, replacement: "[secret]" },
  { name: "aws-access-key", regex: /\bAKIA[0-9A-Z]{16}\b/g, replacement: "[secret]" },
  { name: "github-token", regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, replacement: "[secret]" },
  { name: "slack-token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, replacement: "[secret]" },
  { name: "jwt", regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replacement: "[secret]" },
  { name: "private-key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, replacement: "[secret]" },
];

/** Patterns used by the repository secret scanner as well. */
export const SECRET_PATTERNS: { name: string; regex: RegExp }[] = SECRET_DETECTORS.map(({ name, regex }) => ({
  name,
  regex,
}));

const knownSecrets = new Set<string>();

/** Register an exact secret value (for example the API key) so it is masked wherever it appears. */
export function registerSecret(value: string): void {
  if (value.length >= 8) knownSecrets.add(value);
}

export function clearRegisteredSecrets(): void {
  knownSecrets.clear();
}

export function compileCustomPatterns(patterns: CustomPattern[]): Detector[] {
  return patterns.map((p) => {
    let flags = (p.flags ?? "").replace(/[^imsu]/g, "");
    if (!flags.includes("g")) flags += "g";
    try {
      return { name: p.name, regex: new RegExp(p.pattern, flags), replacement: p.replacement ?? `[${p.name}]` };
    } catch {
      throw new Error(`Custom pattern "${p.name}" is not a valid regular expression`);
    }
  });
}

export type RedactionReport = { text: string; counts: Record<string, number> };

/** Mask personal data, secrets and custom patterns. Returns counts only, never the matched values. */
export function redact(text: string, config: Partial<GuardrailConfig> = defaultGuardrails): RedactionReport {
  const merged = { ...defaultGuardrails, ...config };
  const counts: Record<string, number> = {};
  let out = text;
  const apply = (detectors: Detector[]) => {
    for (const d of detectors) {
      out = out.replace(d.regex, (match) => {
        if (d.validate && !d.validate(match)) return match;
        counts[d.name] = (counts[d.name] ?? 0) + 1;
        return d.replacement;
      });
    }
  };
  if (merged.redactSecrets) {
    for (const secret of knownSecrets) {
      if (out.includes(secret)) {
        counts["known-secret"] = (counts["known-secret"] ?? 0) + 1;
        out = out.split(secret).join("[secret]");
      }
    }
    apply(SECRET_DETECTORS);
  }
  if (merged.redactPII) apply(PII_DETECTORS);
  apply(compileCustomPatterns(merged.customPatterns));
  return { text: out, counts };
}

/** Convenience wrapper that returns only the masked text. */
export function redactPII(text: string, config: Partial<GuardrailConfig> = defaultGuardrails): string {
  return redact(text, config).text;
}

/** Mask secrets only (for logs and error messages). */
export function redactSecretsOnly(text: string): string {
  return redact(text, { redactPII: false, redactSecrets: true, customPatterns: [] }).text;
}

/** Mask every string inside a JSON-like value. */
export function redactDeep<T>(value: T, config: Partial<GuardrailConfig> = defaultGuardrails): T {
  if (typeof value === "string") return redact(value, config).text as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, config)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redactDeep(v, config)]),
    ) as T;
  }
  return value;
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

// ------------------------------------------------------------ tool plumbing

/** Check model-supplied tool arguments against the tool's schema. Returns an error message or null. */
export function validateToolInput(schema: JsonSchema, input: Record<string, unknown>): string | null {
  for (const key of schema.required ?? []) {
    if (!(key in input)) return `Missing required argument "${key}"`;
  }
  for (const [key, value] of Object.entries(input)) {
    const spec = schema.properties[key];
    if (!spec) {
      if (schema.additionalProperties === false) return `Unexpected argument "${key}"`;
      continue;
    }
    if (typeof value !== spec.type) return `Argument "${key}" must be a ${spec.type}`;
  }
  return null;
}

/** Tool output is untrusted data: redact it and cap its size before the model sees it. */
export function sanitizeToolOutput(text: string, config: GuardrailConfig = defaultGuardrails): string {
  const redacted = redact(text, config).text;
  return redacted.length > config.maxToolOutputChars
    ? `${redacted.slice(0, config.maxToolOutputChars)}\n[output truncated]`
    : redacted;
}

export function isToolAllowed(name: string, config: GuardrailConfig): boolean {
  return !config.allowedTools || config.allowedTools.has(name);
}
