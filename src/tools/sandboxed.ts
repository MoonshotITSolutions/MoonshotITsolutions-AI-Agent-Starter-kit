import { fileURLToPath } from "node:url";
import { runSandboxed } from "../sandbox.ts";
import type { Tool } from "../types.ts";

/** Example of a tool that runs in the sandbox instead of the agent process. */
export const wordCount: Tool = {
  name: "word_count",
  description: "Count the words in a piece of text.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", description: "The text to count" } },
    required: ["text"],
    additionalProperties: false,
  },
  async run(input, context) {
    const result = (await runSandboxed({
      script: fileURLToPath(new URL("../sandbox/word-count.worker.mjs", import.meta.url)),
      input: { text: String(input.text) },
      ...(context.signal ? { signal: context.signal } : {}),
    })) as { words: number };
    return String(result.words);
  },
};
