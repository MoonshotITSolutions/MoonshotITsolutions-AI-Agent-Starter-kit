import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Where secrets come from. Swap in a vault client by implementing this one method. */
export interface SecretProvider {
  get(name: string): Promise<string | undefined>;
}

const NAME = /^[A-Za-z0-9_]{1,80}$/;

export class EnvSecretProvider implements SecretProvider {
  private env: NodeJS.ProcessEnv;
  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
  }
  async get(name: string): Promise<string | undefined> {
    const value = this.env[name];
    return value ? value : undefined;
  }
}

/** Reads one file per secret, the layout used by Docker and Kubernetes mounted secrets. */
export class FileSecretProvider implements SecretProvider {
  private dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  async get(name: string): Promise<string | undefined> {
    if (!NAME.test(name)) throw new Error(`Invalid secret name "${name}"`);
    try {
      const value = (await readFile(join(this.dir, name), "utf8")).trim();
      return value || undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
}

/** Tries each provider in order and returns the first value found. */
export class ChainSecretProvider implements SecretProvider {
  private providers: SecretProvider[];
  constructor(providers: SecretProvider[]) {
    this.providers = providers;
  }
  async get(name: string): Promise<string | undefined> {
    for (const provider of this.providers) {
      const value = await provider.get(name);
      if (value !== undefined) return value;
    }
    return undefined;
  }
}
