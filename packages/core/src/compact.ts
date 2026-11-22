// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation
// Ported from ai-craft@991d840ae5fc06bd9ab7295e74169176751d1713:packages/agent-loop/src/compact.ts
import type { Message, ContentBlock } from '@ai-craft/agent-llm';
import { compressOutput } from './tools/compress.js';

/**
 * Caller-injected LLM call that folds older turns into a synopsis, mirroring
 * `LlmConsolidator`'s shape (`@ai-craft/memory`'s `consolidate.ts`) — no new
 * runtime dependency, the LLM stays caller-supplied.
 */
export type LlmCompactor = (olderMessages: Message[]) => Promise<{ synopsis: string }>;

export interface CompactOpts {
  /** Number of most-recent non-system messages to keep verbatim. Defaults to 4. */
  keepLastN?: number;
}

/**
 * Minimum number of older (foldable) messages needed before bothering to
 * compact — analogous to `consolidate()`'s "fewer than 2 events" no-op guard.
 */
const MIN_OLDER_MESSAGES_TO_COMPACT = 2;

function compressToolOutputs(message: Message): Message {
  if (!Array.isArray(message.content)) return message;
  const content: ContentBlock[] = message.content.map((block) =>
    block.type === 'tool_result' ? { ...block, content: compressOutput(block.content) } : block,
  );
  return { ...message, content };
}

/**
 * Fold older turns into a synopsis via a caller-injected LLM call, keeping
 * the last `keepLastN` non-system messages verbatim. System messages are
 * always preserved as-is. No-op (llm never called, original array returned)
 * when fewer than {@link MIN_OLDER_MESSAGES_TO_COMPACT} older messages exist
 * to fold. Oversized `tool_result` content within the folded turns is
 * compressed via `compressOutput` (`./tools/compress.ts`) before being
 * handed to the llm.
 */
export async function compactMessages(
  messages: Message[],
  llm: LlmCompactor,
  opts: CompactOpts = {},
): Promise<Message[]> {
  const keepLastN = opts.keepLastN ?? 4;
  const systemMessages = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');

  const olderCount = rest.length - keepLastN;
  if (olderCount < MIN_OLDER_MESSAGES_TO_COMPACT) {
    return messages;
  }

  const older = rest.slice(0, olderCount).map(compressToolOutputs);
  const tail = rest.slice(olderCount);

  const { synopsis } = await llm(older);

  const synopsisMessage: Message = {
    role: 'user',
    content: `[Compacted summary of ${older.length} earlier turns]\n${synopsis}`,
  };

  return [...systemMessages, synopsisMessage, ...tail];
}
