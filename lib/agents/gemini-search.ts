import { GoogleGenAI } from '@google/genai';
import { validatePublicUrlForFetch } from '@/lib/opensignal/security';

export interface GeminiSearchCitation {
  url: string;
  title: string;
  domain: string;
}

export interface GeminiSearchResult {
  query: string;
  model: string;
  summary: string;
  citations: GeminiSearchCitation[];
}

export function isGeminiApiKeyConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

/**
 * Last-resort OSINT search instrument backed by @google/genai + Google Search grounding.
 * Runs exclusively on the server using process.env.GEMINI_API_KEY.
 */
export async function runGeminiLastResortSearch(input: {
  query: string;
  focus?: string;
  language?: string;
  abortSignal?: AbortSignal;
  generateContentFn?: (params: {
    model: string;
    contents: string;
    systemInstruction: string;
  }) => Promise<{
    text?: string;
    groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
  }>;
}): Promise<GeminiSearchResult> {
  const query = input.query.trim();
  if (!query) {
    throw new Error('Parameter query wajib diisi untuk gemini_web_search.');
  }
  if (input.abortSignal?.aborted) {
    throw new Error('Eksekusi gemini_web_search dibatalkan (AbortSignal).');
  }

  const model = 'gemini-4-hydrogen';
  const systemInstruction =
    'Anda adalah instrumen pencarian OSINT jalan terakhir (last-resort search). Gunakan Google Search grounding untuk menemukan sumber publik yang faktual, dapat diverifikasi, dan sertakan ringkasan objektif tanpa mengarang URL.';

  const prompt = [
    `Lakukan pencarian web mendalam untuk menindaklanjuti objektif atau celah bukti berikut: "${query}".`,
    input.focus ? `Fokus verifikasi tambahan: ${input.focus}.` : '',
    input.language === 'en'
      ? 'Summarize factual findings concisely in English based strictly on retrieved sources.'
      : 'Ringkas temuan faktual secara ringkas dan objektif dalam Bahasa Indonesia berdasarkan sumber yang ditemukan.',
  ]
    .filter(Boolean)
    .join(' ');

  let summary = '';
  let rawChunks: Array<{ web?: { uri?: string; title?: string } }> = [];

  if (input.generateContentFn) {
    const customRes = await input.generateContentFn({
      model,
      contents: prompt,
      systemInstruction,
    });
    summary = (customRes.text ?? '').trim();
    rawChunks = Array.isArray(customRes.groundingChunks) ? customRes.groundingChunks : [];
  } else {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        'GEMINI_API_KEY belum tersedia di lingkungan server untuk pencarian jalan terakhir (gemini_web_search).'
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        tools: [{ googleSearch: {} }],
      },
    });

    summary = (response.text ?? '').trim();
    const metaChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks;
    if (Array.isArray(metaChunks)) {
      rawChunks = metaChunks as Array<{ web?: { uri?: string; title?: string } }>;
    }
  }

  const citationMap = new Map<string, GeminiSearchCitation>();
  for (const chunk of rawChunks) {
    const uri = typeof chunk?.web?.uri === 'string' ? chunk.web.uri.trim() : '';
    if (!uri || !validatePublicUrlForFetch(uri).valid) continue;
    let domain = '';
    try {
      domain = new URL(uri).hostname;
    } catch {
      domain = '';
    }
    if (!citationMap.has(uri)) {
      citationMap.set(uri, {
        url: uri,
        title: typeof chunk?.web?.title === 'string' && chunk.web.title.trim() ? chunk.web.title.trim() : domain || uri,
        domain,
      });
    }
  }

  return {
    query,
    model,
    summary,
    citations: Array.from(citationMap.values()).slice(0, 12),
  };
}
