import { env } from '../config/env.js';

export interface GemmaRequest {
  patient_id: string;
  history: { date: string; systolic: number; diastolic: number }[];
  prescriptions: string[];
  iot: { date: string; systolic?: number; diastolic?: number; heart_rate?: number } | null;
  observations: {
    parameter_name: string;
    raw_value: string;
    numeric_value: number | null;
    unit: string | null;
    reference_range: string | null;
    abnormal_flag: string | null;
    date: string | null;
    source_document: string;
    source_text: string;
    category: string;
    extraction_confidence: number;
    uncertain: boolean;
  }[];
  reports: { source_document: string; observations: number }[];
  missing_information: string[];
  warnings: string[];
  contradictions: string[];
}

export async function callGemmaSummary(request: GemmaRequest): Promise<{ response: Response; body: any }> {
  if (!env.aiApiUrl) throw new Error('AI service URL is not configured.');
  if (!env.aiApiKey) throw new Error('AI service API key is not configured.');

  const url = `${env.aiApiUrl.replace(/\/+$/, '')}/generate-summary`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.aiTimeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': env.aiApiKey
      },
      body: JSON.stringify(request),
      signal: controller.signal
    });
    let body: any = null;
    try {
      body = await response.json();
    } catch {
      throw new Error('The AI service returned invalid JSON.');
    }
    return { response, body };
  } catch (err: any) {
    if (err?.name === 'AbortError') throw new Error('The AI service timed out.');
    if (err instanceof TypeError) throw new Error('The AI service is unreachable. Check the ngrok tunnel and Colab runtime.');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}
