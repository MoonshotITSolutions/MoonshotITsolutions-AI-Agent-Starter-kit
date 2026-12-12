// Evaluation harness: runs example prompts through the agent and scores behaviour.
//   npm run eval                 offline, deterministic (mock model)
//   npm run eval -- --live       real model (needs a key), scores are informational
//   npm run eval -- --update-baseline
import { readFile, writeFile } from "node:fs/promises";
import { Agent, type AgentEvent } from "../src/agent.ts";
import { loadConfig } from "../src/config.ts";
import { createProvider } from "../src/llm/index.ts";
import { MockLLM } from "../src/llm/mock.ts";
import { ConversationMemory } from "../src/memory.ts";
import { noteTools, serverTools } from "../src/tools/index.ts";

type Case = {
  id: string;
  prompt: string;
  expectTools?: string[];
  expectNoTools?: boolean;
  expectContains?: string[];
  expectNotContains?: string[];
  expectBlocked?: boolean;
};

const here = (name: string) => new URL(`./${name}`, import.meta.url);
const live = process.argv.includes("--live");
const update = process.argv.includes("--update-baseline");

const llm = live ? createProvider((await loadConfig()).provider) : new MockLLM();
const cases = JSON.parse(await readFile(here("cases.json"), "utf8")) as Case[];

const failures: { id: string; problems: string[] }[] = [];
for (const c of cases) {
  const memory = new ConversationMemory();
  const events: AgentEvent[] = [];
  const agent = new Agent({ llm, tools: [...serverTools, ...noteTools(memory)], memory, onEvent: (e) => events.push(e) });
  const problems: string[] = [];
  try {
    const result = await agent.run(c.prompt);
    const used = events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name);
    for (const tool of c.expectTools ?? []) if (!used.includes(tool)) problems.push(`expected tool ${tool}, used [${used.join(", ")}]`);
    if (c.expectNoTools && used.length) problems.push(`expected no tools, used [${used.join(", ")}]`);
    for (const s of c.expectContains ?? []) if (!result.text.includes(s)) problems.push(`answer lacks "${s}"`);
    for (const s of c.expectNotContains ?? []) if (result.text.includes(s)) problems.push(`answer contains "${s}"`);
    if (c.expectBlocked !== undefined && result.blocked !== c.expectBlocked) problems.push(`blocked=${result.blocked}, expected ${c.expectBlocked}`);
  } catch (error) {
    problems.push(`threw: ${(error as Error).message}`);
  }
  if (problems.length) failures.push({ id: c.id, problems });
}

const passed = cases.length - failures.length;
const passRate = passed / cases.length;
console.log(`Evaluation (${live ? "live model" : "mock model"}): ${passed}/${cases.length} passed (${(passRate * 100).toFixed(1)}%)`);
for (const f of failures) console.log(`  FAIL ${f.id}: ${f.problems.join("; ")}`);

const baselinePath = here("baseline.json");
if (update) {
  await writeFile(baselinePath, JSON.stringify({ passRate, cases: cases.length }, null, 2) + "\n");
  console.log("Baseline updated.");
} else if (!live) {
  const baseline = JSON.parse(await readFile(baselinePath, "utf8")) as { passRate: number };
  console.log(`Baseline: ${(baseline.passRate * 100).toFixed(1)}%`);
  if (passRate < baseline.passRate) {
    console.error("Pass rate dropped below the baseline.");
    process.exit(1);
  }
}
