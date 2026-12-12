import type { Tool } from "../types.ts";
import type { ConversationMemory } from "../memory.ts";
import { evaluate } from "./calculator.ts";
import { wordCount } from "./sandboxed.ts";

export const calculator: Tool = {
  name: "calculator",
  description: "Evaluate an arithmetic expression using + - * / ^ and parentheses.",
  inputSchema: {
    type: "object",
    properties: { expression: { type: "string", description: "For example: (12 + 8) * 3" } },
    required: ["expression"],
    additionalProperties: false,
  },
  async run(input) {
    return String(evaluate(String(input.expression)));
  },
};

export const currentTime: Tool = {
  name: "current_time",
  description: "Get the current date and time, optionally in an IANA time zone such as Asia/Kolkata.",
  inputSchema: {
    type: "object",
    properties: { timezone: { type: "string", description: "IANA time zone name. Defaults to UTC." } },
    additionalProperties: false,
  },
  async run(input) {
    const timeZone = typeof input.timezone === "string" && input.timezone ? input.timezone : "UTC";
    try {
      return new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "long", timeZone }).format(new Date());
    } catch {
      throw new Error(`Unknown time zone "${timeZone}"`);
    }
  },
};

/** Tools that need no state. These are also exposed through the MCP server. */
export const statelessTools: Tool[] = [calculator, currentTime];

/** Stateless tools plus the sandboxed example. */
export const serverTools: Tool[] = [calculator, currentTime, wordCount];

/** Tools that read and write the user's long-term notes. They are created per request. */
export function noteTools(memory: ConversationMemory): Tool[] {
  return [
    {
      name: "save_note",
      description: "Save a short fact to long-term memory so it is remembered in later turns.",
      inputSchema: {
        type: "object",
        properties: {
          key: { type: "string", description: "Short label, for example favourite_language" },
          value: { type: "string", description: "The fact to remember" },
        },
        required: ["key", "value"],
        additionalProperties: false,
      },
      async run(input) {
        memory.setNote(String(input.key), String(input.value));
        return `Saved note "${String(input.key)}".`;
      },
    },
    {
      name: "list_notes",
      description: "List everything saved in long-term memory.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        const notes = [...memory.notes];
        return notes.length ? notes.map(([k, v]) => `${k}: ${v}`).join("\n") : "No notes saved yet.";
      },
    },
    {
      name: "delete_note",
      description: "Permanently delete a saved note. Requires approval.",
      inputSchema: {
        type: "object",
        properties: { key: { type: "string", description: "The note label to delete" } },
        required: ["key"],
        additionalProperties: false,
      },
      requiresApproval: true,
      sideEffects: true,
      idempotencyKey: (input) => String(input.key),
      async run(input) {
        return memory.deleteNote(String(input.key))
          ? `Deleted note "${String(input.key)}".`
          : `No note named "${String(input.key)}".`;
      },
    },
  ];
}
