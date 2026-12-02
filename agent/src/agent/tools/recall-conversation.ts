import { tool } from "ai";
import { z } from "zod";
import { metrics } from "../../lib/metrics.ts";
import { searchPassages } from "../../lib/page-text.ts";
import { canRankCandidates, rankCandidates } from "../../lib/semantic-ranking.ts";
import type { TranscriptEntry } from "../history.ts";
import { displaySummarySchema } from "./progress.ts";

const MAX_LAST = 10;
const MAX_RESULTS = 6;
const MAX_ENTRY_CHARS = 6_000;
const MAX_TOTAL_CHARS = 20_000;
const SNIPPET_BEFORE = 300;
const SNIPPET_AFTER = 500;

const recallConversationSchema = z.object({
  display_summary: displaySummarySchema,
  last: z
    .number()
    .int()
    .min(1)
    .max(MAX_LAST)
    .optional()
    .describe("Read the latest earlier messages: 2 is the previous question and its answer."),
  query: z
    .string()
    .max(500)
    .optional()
    .describe("Search earlier messages for a topic, question, name or number. Returns relevant passages with message numbers."),
  from: z.number().int().min(1).optional().describe("Read earlier messages by number, from this one."),
  to: z.number().int().min(1).optional().describe("…up to and including this one (default: the same as from)."),
});

const recallConversationDescription =
  "Read the earlier part of this conversation, which you are not shown (you see only the current question and this turn). " +
  "Use it before answering anything that refers back to what was said or done earlier. " +
  "`last`: the latest earlier messages; `query`: search their contents; `from`/`to`: numbered messages. A call returns a limited amount: narrow it down.";

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function search(entries: TranscriptEntry[], query: string): TranscriptEntry[] {
  const terms = new Set(words(query));
  const documentFrequency = new Map<string, number>();
  const matches = entries.map(entry => {
    const found = new Set<string>();
    for (const [word] of entry.text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
      if (terms.has(word)) found.add(word);
    }
    for (const word of found) documentFrequency.set(word, (documentFrequency.get(word) ?? 0) + 1);
    return { entry, found };
  });
  return matches
    .filter(match => match.found.size)
    .map(({ entry, found }) => ({
      entry,
      score: [...found].reduce((sum, term) => sum + Math.log(1 + entries.length / documentFrequency.get(term)!), 0),
    }))
    .sort((a, b) => b.score - a.score || b.entry.number - a.entry.number)
    .slice(0, MAX_RESULTS)
    .map((match) => match.entry);
}

function snippet(text: string, query: string): string {
  if (text.length <= SNIPPET_BEFORE + SNIPPET_AFTER) return text;
  const lower = text.toLowerCase();
  const phrase = lower.indexOf(query.toLowerCase());
  const at = phrase >= 0 ? phrase : words(query)
    .map((term) => lower.indexOf(term))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  const start = Math.max(0, (at ?? 0) - SNIPPET_BEFORE);
  const end = Math.min(text.length, start + SNIPPET_BEFORE + SNIPPET_AFTER);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

async function searchMessages(entries: TranscriptEntry[], query: string, scope?: string, signal?: AbortSignal): Promise<TranscriptEntry[]> {
  const lexical = search(entries, query);
  const literal = lexical.map(entry => ({ ...entry, text: snippet(entry.text, query) }));
  if (!canRankCandidates()) return literal;
  const normalized = query.toLowerCase();
  const exact = literal.filter(entry => entry.text.toLowerCase().includes(normalized));
  if (exact.length === MAX_RESULTS) return exact;
  const selected = new Set(exact.map(entry => entry.number));
  const matched = new Set(lexical.map(entry => entry.number));
  const candidates = [...lexical, ...entries.filter(entry => !matched.has(entry.number)).reverse()]
    .filter(entry => !selected.has(entry.number))
    .flatMap(entry => searchPassages(entry.text).map(passage => ({ ...entry, text: passage.text })));
  const ranking = await rankCandidates(query, candidates.map(entry => entry.text), { signal, scope, rerankLimit: MAX_RESULTS * 4 });
  if (!ranking.ranked) return literal;
  const results = [...exact];
  for (const index of ranking.indexes) {
    const entry = candidates[index];
    if (selected.has(entry.number)) continue;
    selected.add(entry.number);
    results.push(entry);
    if (results.length === MAX_RESULTS) break;
  }
  return results;
}

function render(entries: TranscriptEntry[], textOf: (entry: TranscriptEntry) => string): string {
  const parts: string[] = [];
  let total = 0;
  for (const entry of entries) {
    let text = textOf(entry);
    if (text.length > MAX_ENTRY_CHARS) {
      text = `${text.slice(0, MAX_ENTRY_CHARS)}… [${text.length - MAX_ENTRY_CHARS} more characters of #${entry.number}]`;
    }
    if (total + text.length > MAX_TOTAL_CHARS && parts.length > 0) {
      parts.push("[More matches were left out to keep this short. Ask for fewer, or for particular numbers.]");
      break;
    }
    total += text.length;
    parts.push(`#${entry.number} ${entry.role}: ${text}`);
  }
  return parts.join("\n\n");
}

export function makeRecallConversationTool(earlier: TranscriptEntry[], scope?: string) {
  const count = earlier.length;
  return tool({
    description: recallConversationDescription,
    inputSchema: recallConversationSchema,
    execute: async (args, { abortSignal }) => {
      if (count === 0) return "There are no earlier messages: this is the first question of the conversation.";
      const header = `The conversation has ${count} earlier messages (numbered 1-${count}).`;

      if (args.query?.trim()) {
        metrics.recalls.inc({ mode: "words" });
        const found = await searchMessages(earlier, args.query.trim(), scope, abortSignal);
        if (found.length === 0) {
          return `${header} None of them contains those words. Try other words, or read by number or with last.`;
        }
        return `${header} Matching messages, best first:\n\n${render(found, (entry) => entry.text)}`;
      }

      if (args.from !== undefined || args.to !== undefined) {
        metrics.recalls.inc({ mode: "numbers" });
        const from = args.from ?? args.to!;
        const to = Math.min(args.to ?? from, from + MAX_RESULTS - 1);
        if (from > count) return `${header} There is no message ${from}.`;
        const picked = earlier.filter((entry) => entry.number >= from && entry.number <= to);
        return `${header}\n\n${render(picked, (entry) => entry.text)}`;
      }

      metrics.recalls.inc({ mode: "latest" });
      const picked = earlier.slice(-(args.last ?? 2));
      return `${header} The latest ${picked.length}:\n\n${render(picked, (entry) => entry.text)}`;
    },
  });
}
