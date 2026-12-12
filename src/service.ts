import { Agent, type AgentOptions, type AgentResult, type RunOptions } from "./agent.ts";
import { Metrics } from "./telemetry.ts";
import { deleteUserData, exportUserData, KeyedLock, loadMemory, saveMemory, type MemoryStore } from "./store.ts";
import { noteTools } from "./tools/index.ts";
import type { Identity, Tool } from "./types.ts";

export type ServiceOptions = Omit<AgentOptions, "tools" | "memory" | "onEvent"> & {
  store: MemoryStore;
  /** Tools shared by every user. Note tools are added per request. */
  tools: Tool[];
  onEvent?: AgentOptions["onEvent"];
};

/**
 * Serves many users: loads each user's memory from the store, runs the agent, and saves it back.
 * Requests from the same user run one at a time; different users run in parallel.
 */
export class AgentService {
  readonly store: MemoryStore;
  readonly metrics: Metrics;
  private options: ServiceOptions;
  private lock = new KeyedLock();

  constructor(options: ServiceOptions) {
    this.options = options;
    this.store = options.store;
    this.metrics = options.metrics ?? new Metrics();
  }

  chat(identity: Identity, message: string, run: Omit<RunOptions, "identity"> = {}): Promise<AgentResult> {
    const scope = { tenantId: identity.tenantId, userId: identity.userId };
    return this.lock.run(`${scope.tenantId}|${scope.userId}`, async () => {
      const memory = await loadMemory(this.store, scope);
      const { store: _store, tools, ...rest } = this.options;
      const agent = new Agent({ ...rest, metrics: this.metrics, tools: [...tools, ...noteTools(memory)], memory });
      const result = await agent.run(message, { ...run, identity });
      // A request that was cancelled or crashed throws above, so a half-finished turn is never saved.
      if (!(result.blocked && result.steps === 0)) await saveMemory(this.store, scope, memory);
      return result;
    });
  }

  /** Everything stored for this user (data-access request). Null when nothing is stored. */
  exportData(identity: Identity): Promise<object | null> {
    const scope = { tenantId: identity.tenantId, userId: identity.userId };
    return this.lock.run(`${scope.tenantId}|${scope.userId}`, () => exportUserData(this.store, scope));
  }

  /** Permanently delete everything stored for this user. */
  deleteData(identity: Identity): Promise<boolean> {
    const scope = { tenantId: identity.tenantId, userId: identity.userId };
    return this.lock.run(`${scope.tenantId}|${scope.userId}`, () => deleteUserData(this.store, scope));
  }
}
