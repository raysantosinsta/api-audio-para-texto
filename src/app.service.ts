import { Injectable } from '@nestjs/common';
import { GoogleGenAI, Type } from '@google/genai';

@Injectable()
export class AppService {
  private aiClient: GoogleGenAI | null = null;

  getHello(): string {
    return 'Nest transcription API ready.';
  }

  getHealth() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  private getAI(): GoogleGenAI {
    if (!this.aiClient) {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        throw new Error('GEMINI_API_KEY is not configured in the environment.');
      }

      this.aiClient = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
    }

    return this.aiClient;
  }

  private getModelCandidates(): string[] {
    const configured = (process.env.GEMINI_MODEL || '').trim();
    const configuredFallbacks = (process.env.GEMINI_FALLBACK_MODELS || '')
      .split(',')
      .map((model) => model.trim())
      .filter(Boolean);
    const preferred = configured ? [configured] : [];
    const fallbackModels = [
      'gemini-3.7-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
    ];

    return [...new Set([...preferred, ...configuredFallbacks, ...fallbackModels])];
  }
  private isTransientGeminiError(error: any): boolean {
    const message = String(error?.message || error?.error?.message || '').toLowerCase();
    const status = String(error?.status || error?.code || error?.error?.status || '').toUpperCase();

    return (
      status === '429' ||
      status === '500' ||
      status === '503' ||
      status === 'UNAVAILABLE' ||
      status === 'RESOURCE_EXHAUSTED' ||
      /quota|rate limit|resource exhausted|overload|high demand|temporarily unavailable|busy|try again later|service unavailable/i.test(message)
    );
  }

  private async callGeminiWithFallback<T>(request: (model: string) => Promise<T>): Promise<T> {
    let lastError: any = null;

    for (const model of this.getModelCandidates()) {
      try {
        return await request(model);
      } catch (error: any) {
        lastError = error;
        const unavailableModel =
          String(error?.status || error?.code || error?.error?.status || '').toUpperCase() === 'NOT_FOUND' ||
          /model.*(not found|no longer available)|not available to new users/i.test(
            String(error?.message || error?.error?.message || ''),
          );

        if (!unavailableModel && !this.isTransientGeminiError(error)) {
          throw error;
        }

        console.warn(
          `Gemini model ${model} is temporarily unavailable; retrying with fallback model.`,
          error?.message || error,
        );
      }
    }

    throw lastError || new Error('The Gemini API is temporarily unavailable. Please try again shortly.');
  }

  async transcribeAudio(body: any) {
    const { audioBase64, mimeType, options = {} } = body ?? {};

    if (!audioBase64 || !mimeType) {
      throw new Error('Arquivo de áudio não fornecido ou formato inválido.');
    }

    const {
      language = 'auto',
      mode = 'plain',
      identifySpeakers = false,
    } = options;

    const ai = this.getAI();

    let languageInstruction =
      'Detect the language of the audio automatically and transcribe accurately in the spoken language.';
    if (language && language !== 'auto') {
      languageInstruction = `The audio is expected to be in ${language}. Transcribe accurately in ${language}.`;
    }

    let modeInstruction = '';
    if (mode === 'timestamps') {
      modeInstruction =
        'Break down the transcription into timestamped segments (e.g. [00:00 - 00:15]) with clear speaker labels if multiple speakers are detected.';
    } else if (mode === 'bullets') {
      modeInstruction =
        'Provide both a structured bulleted summary of key points and the full verbatim transcription.';
    } else if (mode === 'meeting_notes') {
      modeInstruction =
        'Provide a full transcription along with a structured executive summary, key decisions, topics discussed, and action items.';
    } else {
      modeInstruction =
        'Provide a clean, natural, and accurately punctuated verbatim transcription separated into logical paragraphs.';
    }

    if (identifySpeakers) {
      modeInstruction +=
        ' Distinguish and label distinct speakers (e.g., Orador 1, Orador 2, or known names if mentioned).';
    }

    const promptText = `You are an expert audio transcription assistant.
${languageInstruction}
${modeInstruction}

Carefully transcribe all spoken dialogue, maintaining proper grammar, numbers, capitalization, technical terms, and punctuation.
Filter out non-verbal noise, heavy stutters, or audio artifacts while keeping the exact meaning and fidelity intact.

Return the result as a structured JSON object with the following fields:
- "fullText": The complete transcript formatted with readable paragraphs.
- "detectedLanguage": Name of the detected language (e.g., "Português (Brasil)", "Inglês", "Espanhol").
- "segments": Array of segments if applicable, each with:
    - "time": string timestamp (e.g., "00:00 - 00:18" or "00:00")
    - "speaker": string speaker name/label (e.g., "Orador 1" or empty string if not applicable)
    - "text": string transcript for this segment
- "summary": (optional) A 2-4 sentence overview of the audio content.
- "keyTopics": (optional) Array of strings listing main topics discussed.
- "actionItems": (optional) Array of strings listing any action items or tasks mentioned in the audio.
- "wordCount": Approximate total number of words spoken.`;

    const response = await this.callGeminiWithFallback(async (model) =>
      ai.models.generateContent({
        model,
        contents: {
          parts: [
            { inlineData: { mimeType, data: audioBase64 } },
            { text: promptText },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              fullText: { type: Type.STRING },
              detectedLanguage: { type: Type.STRING },
              wordCount: { type: Type.INTEGER },
              summary: { type: Type.STRING },
              keyTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
              actionItems: { type: Type.ARRAY, items: { type: Type.STRING } },
              segments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    time: { type: Type.STRING },
                    speaker: { type: Type.STRING },
                    text: { type: Type.STRING },
                  },
                  required: ['text'],
                },
              },
            },
            required: ['fullText', 'detectedLanguage'],
          },
        },
      }),
    );

    const responseText = response.text;
    if (!responseText) {
      throw new Error('A IA não retornou nenhum texto para o áudio enviado.');
    }

    try {
      return JSON.parse(responseText);
    } catch {
      return {
        fullText: responseText,
        detectedLanguage: 'Automático',
        segments: [],
      };
    }
  }

  async refineText(body: any) {
    const { text, action, targetLanguage } = body ?? {};

    if (!text || !action) {
      throw new Error('Texto ou ação não especificados.');
    }

    const ai = this.getAI();

    let prompt = '';

    if (action === 'translate') {
      const lang = targetLanguage || 'Inglês';
      prompt = `Traduza com perfeição o seguinte texto de transcrição para o idioma: ${lang}. Mantenha a pontuação e significado original:\n\n${text}`;
    } else if (action === 'summary') {
      prompt = `Crie um resumo executivo claro, conciso e bem formatado em tópicos da seguinte transcrição de áudio:\n\n${text}`;
    } else if (action === 'fix_grammar') {
      prompt = `Revise e aprimore a pontuação, acentuação e fluidez da seguinte transcrição de áudio, preservando exatamente o significado e o vocabulário falado:\n\n${text}`;
    } else if (action === 'extract_actions') {
      prompt = `Analise a transcrição abaixo e extraia uma lista clara de tarefas, itens de ação, compromissos ou decisões tomadas:\n\n${text}`;
    } else {
      prompt = `Aprimore a formatação e legibilidade desta transcrição:\n\n${text}`;
    }

    const response = await this.callGeminiWithFallback(async (model) =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction: 'Você é um assistente especialista em processamento de texto e transcrições.',
        },
      }),
    );

    return response.text || '';
  }
}