import OpenAI from 'openai';
import type { Config, Message, ToolDef } from '../core/types.js';
import { requireApiKey } from '../core/config.js';

export type LLMChunk =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool_calls'; calls: { id: string; name: string; arguments: string }[] }
  | { type: 'done'; finishReason: string | null };

export type LLMDone = {
  content: string | null;
  reasoningContent: string | undefined;
  toolCalls: { id: string; name: string; arguments: string }[];
  finishReason: string | null;
};

/**
 * One DeepSeek request = one stream. Always terminates with a `done` chunk.
 *
 * DeepSeek specifics (docs/guides/thinking_mode):
 *  - thinking is enabled by default; control via reasoning_effort + extra_body.thinking
 *  - reasoning_content arrives as a delta sibling of content
 *  - when `tools` is present, ALL previous reasoning_content must be passed back
 *    verbatim (our deriveMessages() does this) or the API returns 400
 *  - temperature / presence_penalty / frequency_penalty are ignored in thinking mode
 */
export class DeepSeekAdapter {
  private client: OpenAI;

  constructor(private cfg: Config) {
    requireApiKey(cfg);
    this.client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseURL });
  }

  private toWireTools(tools: ToolDef[]): OpenAI.Chat.ChatCompletionFunctionTool[] {
    return tools.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters as OpenAI.Chat.ChatCompletionFunctionTool['function']['parameters'],
      },
    }));
  }

  private toWireMessages(messages: Message[]): OpenAI.Chat.ChatCompletionMessageParam[] {
    return messages.map((m) => {
      switch (m.role) {
        case 'system':
          return { role: 'system', content: m.content } as OpenAI.Chat.ChatCompletionSystemMessageParam;
        case 'user':
          return { role: 'user', content: m.content as string | OpenAI.Chat.ChatCompletionContentPart[] } as OpenAI.Chat.ChatCompletionUserMessageParam;
        case 'tool':
          return { role: 'tool', tool_call_id: m.tool_call_id as string, content: m.content } as OpenAI.Chat.ChatCompletionToolMessageParam;
        case 'assistant': {
          const base: Record<string, unknown> = { role: 'assistant', content: m.content ?? null };
          if (m.reasoning_content !== undefined) base['reasoning_content'] = m.reasoning_content;
          if (m.tool_calls?.length) {
            base['tool_calls'] = m.tool_calls.map((c) => ({
              id: c.id as string,
              type: 'function',
              function: { name: c.name, arguments: c.arguments },
            }));
          }
          return base as unknown as OpenAI.Chat.ChatCompletionAssistantMessageParam;
        }
      }
    });
  }

  async *stream(
    messages: Message[],
    tools: ToolDef[],
    signal: AbortSignal,
  ): AsyncGenerator<LLMChunk, LLMDone, void> {
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: this.toWireMessages(messages),
      tools: this.toWireTools(tools),
      stream: true,
    };
    // DeepSeek: `thinking` takes precedence over `reasoning_effort` for the
    // on/off switch; `reasoning_effort` controls effort when thinking is on.
    // In the JS SDK the body is spread verbatim, so both are TOP-LEVEL fields
    // (the Python SDK's `extra_body` is not needed here).
    // Verified against https://api-docs.deepseek.com/api/create-chat-completion
    if (this.cfg.thinking) {
      body['reasoning_effort'] = this.cfg.reasoningEffort;
      body['thinking'] = { type: 'enabled' };
    } else {
      body['reasoning_effort'] = 'none';
      body['thinking'] = { type: 'disabled' };
    }

    let content = '';
    let reasoning = '';
    const callAcc = new Map<number, { id: string; name: string; arguments: string }>();
    let finishReason: string | null = null;
    const thinkingEnabled = this.cfg.thinking;

    const stream = await (this.client.chat.completions.create as unknown as (
      b: Record<string, unknown>, o: { signal: AbortSignal },
    ) => Promise<AsyncIterable<OpenAI.Chat.ChatCompletionChunk>>)(body, { signal });

    for await (const chunk of stream) {
      if (signal.aborted) break;
      const choice = chunk.choices[0];
      if (!choice) continue;
      const d = choice.delta as unknown as Record<string, unknown>;

      if (typeof d['content'] === 'string' && d['content']) {
        content += d['content'];
        yield { type: 'text', delta: d['content'] };
      }
      if (thinkingEnabled && typeof d['reasoning_content'] === 'string' && d['reasoning_content']) {
        reasoning += d['reasoning_content'];
        yield { type: 'reasoning', delta: d['reasoning_content'] };
      }
      const tcs = d['tool_calls'] as
        | { index: number; id?: string; function?: { name?: string; arguments?: string } }[]
        | undefined;
      if (tcs) {
        for (const tc of tcs) {
          const cur = callAcc.get(tc.index) ?? { id: '', name: '', arguments: '' };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.arguments += tc.function.arguments;
          callAcc.set(tc.index, cur);
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    const calls = [...callAcc.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, v]) => ({ id: v.id || `call_${Math.random().toString(36).slice(2)}`, name: v.name, arguments: v.arguments || '{}' }));

    if (calls.length) yield { type: 'tool_calls', calls };
    yield { type: 'done', finishReason };

    return {
      content: content || null,
      reasoningContent: thinkingEnabled && reasoning ? reasoning : undefined,
      toolCalls: calls,
      finishReason,
    };
  }
}
