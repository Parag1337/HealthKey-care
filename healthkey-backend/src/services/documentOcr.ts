import { createWorker } from 'tesseract.js';

export interface OcrResult {
  text: string;
  warnings: string[];
  confidence: number | null;
}

export async function extractDocumentText(
  buffer: Buffer,
  mimeType: string,
  originalFilename: string
): Promise<OcrResult> {
  if (mimeType === 'application/pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
    const pdf = await loadingTask.promise;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(content.items.map((item: any) => ('str' in item ? item.str : '')).join(' ').trim());
    }
    const text = pages.join('\n').trim();
    if (!text) {
      return {
        text: '',
        warnings: ['The PDF contains no selectable text. Image-based OCR was not available for this PDF. Manual review is required.'],
        confidence: null
      };
    }
    return { text, warnings: [], confidence: null };
  }

  if (mimeType.startsWith('image/')) {
    const worker = await createWorker('eng');
    try {
      const result = await worker.recognize(buffer);
      const text = String(result.data.text || '').trim();
      const confidence = typeof result.data.confidence === 'number' ? result.data.confidence : null;
      const warnings: string[] = [];
      if (!text) warnings.push('OCR returned no readable text.');
      if (confidence !== null && confidence < 70) {
        warnings.push(`OCR confidence was low (${confidence.toFixed(1)}%). Manual review is required.`);
      }
      return { text, warnings, confidence };
    } finally {
      await worker.terminate();
    }
  }

  return {
    text: '',
    warnings: [`Unsupported document format for OCR: ${originalFilename}`],
    confidence: null
  };
}
