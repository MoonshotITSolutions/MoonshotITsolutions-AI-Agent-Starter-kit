import type { Message } from "./types.ts";

const MAX_NOTES = 50;
const MAX_NOTE_VALUE = 500;
const MAX_SUMMARY_CHARS = 2000;
const MAX_COMPLETED = 200;

export function estimateTokens(message: Message): number {
  return Math.ceil(JSON.stringify(message.content).length / 4);
}

/** Short-term memory (messages), a rolling summary of older turns, and long-term notes. */
export class ConversationMemory {
  messages: Message[] = [];
  notes = new Map<string, string>();
  /** Extractive summary of turns that were trimmed from `messages`. */
  summary = "";
  /** Results of tool calls that declared an idempotency key. */
  completed = new Map<string, string>();

  add(message: Message): void {
    this.messages.push(message);
  }

  setNote(key: string, value: string): void {
    const cleanKey = key.trim().slice(0, 60);
    if (!cleanKey) throw new Error("Note key cannot be empty");
    if (!this.notes.has(cleanKey) && this.notes.size >= MAX_NOTES) {
      throw new Error(`Note limit of ${MAX_NOTES} reached`);
    }
    this.notes.set(cleanKey, value.trim().slice(0, MAX_NOTE_VALUE));
  }

  deleteNote(key: string): boolean {
    return this.notes.delete(key.trim().slice(0, 60));
  }

  rememberCall(key: string, result: string): void {
    this.completed.set(key, result);
    while (this.completed.size > MAX_COMPLETED) {
      const oldest = this.completed.keys().next().value;
      if (oldest === undefined) break;
      this.completed.delete(oldest);
    }
  }

  /**
   * The last `max` messages, trimmed so the window never starts with an orphaned
   * tool result (the provider rejects a tool result without its tool call).
   */
  window(max = 24): Message[] {
    let slice = this.messages.slice(-max);
    while (slice.length > 0 && !startsConversationTurn(slice[0]!)) slice = slice.slice(1);
    return slice;
  }

  /**
   * Keep the conversation inside a token budget. Whole turns are dropped from the front, oldest
   * first, so a tool call and its result are never separated. Dropped turns are folded into
   * `summary`. The most recent turn is always kept. Returns the number of messages dropped.
   */
  compact(maxTokens: number): number {
    const starts: number[] = [];
    this.messages.forEach((m, i) => {
      if (startsConversationTurn(m)) starts.push(i);
    });
    if (starts.length <= 1) return 0;

    let total = this.messages.reduce((sum, m) => sum + estimateTokens(m), 0);
    let cut = 0;
    for (let t = 1; t < starts.length && total > maxTokens; t++) {
      const boundary = starts[t]!;
      for (let i = cut; i < boundary; i++) total -= estimateTokens(this.messages[i]!);
      cut = boundary;
    }
    if (cut === 0) return 0;

    const dropped = this.messages.slice(0, cut);
    this.messages = this.messages.slice(cut);
    this.appendSummary(dropped);
    return dropped.length;
  }

  private appendSummary(dropped: Message[]): void {
    const lines: string[] = [];
    let user = "";
    let assistant = "";
    const flush = () => {
      if (user) lines.push(`- User: "${user}"${assistant ? ` Assistant: "${assistant}"` : ""}`);
      user = "";
      assistant = "";
    };
    for (const m of dropped) {
      const text = m.content.map((b) => (b.type === "text" ? b.text : "")).join(" ").trim();
      if (startsConversationTurn(m)) {
        flush();
        user = text.slice(0, 120);
      } else if (m.role === "assistant" && text) {
        assistant = text.slice(0, 160);
      }
    }
    flush();
    let summary = [this.summary, ...lines].filter(Boolean).join("\n");
    while (summary.length > MAX_SUMMARY_CHARS) summary = summary.slice(summary.indexOf("\n") + 1);
    this.summary = summary;
  }

  notesAsText(): string {
    return [...this.notes].map(([k, v]) => `- ${k}: ${v}`).join("\n");
  }

  toJSON(): MemorySnapshot {
    return {
      version: 1,
      messages: this.messages,
      notes: [...this.notes],
      summary: this.summary,
      completed: [...this.completed],
    };
  }

  static fromJSON(data: Partial<MemorySnapshot>): ConversationMemory {
    const memory = new ConversationMemory();
    memory.messages = data.messages ?? [];
    memory.notes = new Map(data.notes ?? []);
    memory.summary = data.summary ?? "";
    memory.completed = new Map(data.completed ?? []);
    return memory;
  }
}

export type MemorySnapshot = {
  version: 1;
  messages: Message[];
  notes: [string, string][];
  summary: string;
  completed: [string, string][];
};

function startsConversationTurn(message: Message): boolean {
  return message.role === "user" && message.content.every((block) => block.type === "text");
}
