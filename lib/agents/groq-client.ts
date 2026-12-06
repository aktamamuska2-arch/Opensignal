import Groq from 'groq-sdk';
import { z } from 'zod';
import { resolveAgentCredential } from './groq-config';
import type { AgentRole, ExecutionState } from '@/lib/opensignal/types';

export interface GroqCallResult<T> {
  ok: boolean;
  status: ExecutionState;
  model: string;
  data: T | null;
  tokenUsage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  durationMs: number;
  error?: string;
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return trimmed;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export async function invokeGroqStructuredAgent<TSchema extends z.ZodTypeAny>(params: {
  role: AgentRole;
  systemPrompt: string;
  userPayload: string;
  schema: TSchema;
}): Promise<GroqCallResult<z.infer<TSchema>>> {
  const started = Date.now();
  const cred = resolveAgentCredential(params.role);

  if (!cred.apiKey) {
    return {
      ok: false,
      status: 'FAILED',
      model: cred.model,
      data: null,
      tokenUsage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      durationMs: Date.now() - started,
      error: `Kunci API Groq untuk agen '${params.role}' belum dikonfigurasi.`,
    };
  }

  const client = new Groq({
    apiKey: cred.apiKey,
    baseURL: 'https://api.groq.com',
    timeout: 30000,
    maxRetries: 1,
  });

  const tokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

  const model = cred.model;

  const maxCompletionTokens = model.includes('gpt-oss')
    ? Math.min(6144, Math.max(2048, cred.maxTokensBudget))
    : Math.min(4096, cred.maxTokensBudget);

  const attemptCall = async (messages: Array<{ role: 'system' | 'user'; content: string }>) => {
    // 1. Try Chat Completions with json_object format
    try {
      const completion = await client.chat.completions.create({
        model,
        messages,
        temperature: 0.15,
        max_completion_tokens: maxCompletionTokens,
        response_format: { type: 'json_object' },
      });

      if (completion.usage) {
        tokenUsage.prompt_tokens += completion.usage.prompt_tokens ?? 0;
        tokenUsage.completion_tokens += completion.usage.completion_tokens ?? 0;
        tokenUsage.total_tokens += completion.usage.total_tokens ?? 0;
      }

      return completion.choices[0]?.message?.content || '';
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : '';

      // If response_format json_object is rejected by model, retry without response_format
      if (
        errMsg.includes('response_format') ||
        errMsg.includes('json_object') ||
        errMsg.includes('400')
      ) {
        try {
          const fallback = await client.chat.completions.create({
            model,
            messages,
            temperature: 0.15,
            max_completion_tokens: maxCompletionTokens,
          });
          if (fallback.usage) {
            tokenUsage.prompt_tokens += fallback.usage.prompt_tokens ?? 0;
            tokenUsage.completion_tokens += fallback.usage.completion_tokens ?? 0;
            tokenUsage.total_tokens += fallback.usage.total_tokens ?? 0;
          }
          return fallback.choices[0]?.message?.content || '';
        } catch {
          // continue to Responses API fallback
        }
      }

      // 2. Try Responses API fallback (POST https://api.groq.com/openai/v1/responses)
      try {
        const fullPrompt = messages
          .map((m) => `${m.role === 'system' ? 'INSTRUCTIONS' : 'USER INPUT'}:\n${m.content}`)
          .join('\n\n');

        const res = await fetch('https://api.groq.com/openai/v1/responses', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cred.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            input: fullPrompt,
          }),
        });

        if (res.ok) {
          const respData = (await res.json()) as {
            output_text?: string;
            output?:
              | string
              | Array<{
                  type?: string;
                  text?: string;
                  content?: Array<{ type?: string; text?: string }>;
                }>;
          };
          if (typeof respData.output_text === 'string' && respData.output_text.trim()) {
            return respData.output_text;
          }
          if (typeof respData.output === 'string' && respData.output.trim()) {
            return respData.output;
          }
          if (Array.isArray(respData.output)) {
            const parts: string[] = [];
            for (const block of respData.output) {
              if (typeof block?.text === 'string') parts.push(block.text);
              if (Array.isArray(block?.content)) {
                for (const item of block.content) {
                  if (typeof item?.text === 'string') parts.push(item.text);
                }
              }
            }
            const joined = parts.join('\n').trim();
            if (joined) return joined;
          }
          return '';
        }
      } catch {
        // ignore and rethrow original error
      }

      throw err;
    }
  };

  try {
    const raw1 = await attemptCall([
      { role: 'system', content: params.systemPrompt },
      { role: 'user', content: params.userPayload },
    ]);

    const jsonStr1 = extractJsonObject(raw1);
    try {
      const parsed1 = JSON.parse(jsonStr1);
      const validated1 = params.schema.safeParse(parsed1);
      if (validated1.success) {
        return {
          ok: true,
          status: 'COMPLETED',
          model: cred.model,
          data: validated1.data,
          tokenUsage,
          durationMs: Date.now() - started,
        };
      }

      // Bounded single repair retry
      const raw2 = await attemptCall([
        { role: 'system', content: params.systemPrompt },
        {
          role: 'user',
          content: `Perbaiki JSON berikut agar sesuai skema tanpa menambah data fiktif. Error validasi: ${validated1.error.message.slice(
            0,
            400
          )}\n\nJSON sebelumnya:\n${jsonStr1.slice(0, 3500)}`,
        },
      ]);
      const parsed2 = JSON.parse(extractJsonObject(raw2));
      const validated2 = params.schema.parse(parsed2);
      return {
        ok: true,
        status: 'COMPLETED',
        model: cred.model,
        data: validated2,
        tokenUsage,
        durationMs: Date.now() - started,
      };
    } catch (parseErr) {
      return {
        ok: false,
        status: 'PARTIALLY_COMPLETED',
        model: cred.model,
        data: null,
        tokenUsage,
        durationMs: Date.now() - started,
        error: `Output JSON agen tidak valid setelah 1 kali perbaikan: ${
          parseErr instanceof Error ? parseErr.message : 'parse error'
        }`,
      };
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Kesalahan memanggil Groq API.';
    const safeMsg = rawMsg.replace(/gsk_[A-Za-z0-9_-]+/g, '[REDACTED]');
    const isRateLimited = safeMsg.includes('429');
    return {
      ok: false,
      status: isRateLimited ? 'RATE_LIMITED' : 'FAILED',
      model: cred.model,
      data: null,
      tokenUsage,
      durationMs: Date.now() - started,
      error: safeMsg,
    };
  }
}
