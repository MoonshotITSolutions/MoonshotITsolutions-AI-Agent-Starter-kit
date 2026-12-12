import { readFile } from "node:fs/promises";
import { ConfigError } from "./errors.ts";

export type RolePolicy = {
  /** Tool names this role may call, or "*" for all. Anything not listed is denied. */
  allow: string[] | "*";
  deny?: string[];
  /** Reject any string argument longer than this. */
  maxStringArgLength?: number;
};

export type Policy = { roles: Record<string, RolePolicy> };

/** Role-based tool permissions. Unknown roles and unlisted tools are denied. */
export class PolicyEngine {
  private policy: Policy;

  constructor(policy: Policy) {
    this.policy = validatePolicy(policy);
  }

  /** Returns a reason when the call is not allowed, otherwise null. */
  check(role: string, tool: string, input: Record<string, unknown>): string | null {
    const rule = this.policy.roles[role];
    if (!rule) return `role "${role}" has no permissions`;
    if (rule.deny?.includes(tool)) return `role "${role}" may not use "${tool}"`;
    if (rule.allow !== "*" && !rule.allow.includes(tool)) return `role "${role}" may not use "${tool}"`;
    if (rule.maxStringArgLength !== undefined) {
      for (const [key, value] of Object.entries(input)) {
        if (typeof value === "string" && value.length > rule.maxStringArgLength) {
          return `argument "${key}" is longer than the ${rule.maxStringArgLength} characters allowed for role "${role}"`;
        }
      }
    }
    return null;
  }

  /** Tool names from `names` that the role may use at all (ignores argument limits). */
  allowedTools(role: string, names: string[]): string[] {
    return names.filter((name) => this.check(role, name, {}) === null);
  }
}

export function validatePolicy(value: unknown): Policy {
  const problems: string[] = [];
  const roles = (value as Policy | undefined)?.roles;
  if (!roles || typeof roles !== "object") problems.push('policy needs a "roles" object');
  else {
    for (const [name, rule] of Object.entries(roles)) {
      const allowOk = rule?.allow === "*" || (Array.isArray(rule?.allow) && rule.allow.every((t) => typeof t === "string"));
      if (!allowOk) problems.push(`role "${name}": "allow" must be "*" or a list of tool names`);
      if (rule?.deny !== undefined && !Array.isArray(rule.deny)) problems.push(`role "${name}": "deny" must be a list`);
      const max = rule?.maxStringArgLength;
      if (max !== undefined && (!Number.isInteger(max) || max < 1)) {
        problems.push(`role "${name}": "maxStringArgLength" must be a positive integer`);
      }
    }
  }
  if (problems.length) throw new ConfigError(problems);
  return value as Policy;
}

export async function loadPolicy(path: string): Promise<PolicyEngine> {
  return new PolicyEngine(JSON.parse(await readFile(path, "utf8")));
}
