import MedicalRecord from '../models/MedicalRecord.js';
import { extractDocumentText } from './documentOcr.js';
import {
  calculateCompatibleTrends,
  mergeMedicalObservations,
  structureMedicalDocument
} from './medicalDataParser.js';
import { callGemmaSummary } from './gemmaAi.js';

export interface RecordAiProcessorDependencies {
  extractDocumentText: typeof extractDocumentText;
  getAssetBytes?: (asset: any) => Promise<Buffer>;
  findOtherRecords?: (patientId: any, recordId: any) => Promise<any[]>;
  callGemmaSummary: typeof callGemmaSummary;
  structureMedicalDocument: typeof structureMedicalDocument;
  mergeMedicalObservations: typeof mergeMedicalObservations;
  calculateCompatibleTrends: typeof calculateCompatibleTrends;
}

const defaultDependencies: RecordAiProcessorDependencies = {
  extractDocumentText,
  callGemmaSummary,
  structureMedicalDocument,
  mergeMedicalObservations,
  calculateCompatibleTrends
};

export async function processMedicalRecord(
  record: any,
  force = false,
  dependencies: Partial<RecordAiProcessorDependencies> = {}
): Promise<any> {
  const deps: RecordAiProcessorDependencies = { ...defaultDependencies, ...dependencies };
  if (!force && (record.aiProcessingStatus === 'completed' || record.aiProcessingStatus === 'processing')) {
    return record;
  }

  record.aiProcessingStatus = 'processing';
  record.aiError = undefined;
  await record.save();

  try {
    let assetBuffer: Buffer | null = null;
    if (record.cloudinaryPublicId) {
      const asset = {
        publicId: record.cloudinaryPublicId,
        assetId: record.cloudinaryAssetId || '',
        resourceType: (record.cloudinaryResourceType === 'raw' ? 'raw' : 'image') as 'raw' | 'image',
        version: record.cloudinaryVersion || '0',
        format: record.cloudinaryFormat || '',
        bytes: record.cloudinaryBytes || record.fileSize
      };
      if (deps.getAssetBytes) {
        assetBuffer = await deps.getAssetBytes(asset);
      } else {
        const cloudinaryService = await import('./cloudinary.js');
        assetBuffer = await cloudinaryService.getAssetBytes(asset);
      }
    }
    if (!assetBuffer) throw new Error('The original document could not be retrieved for processing.');

    const ocr = await deps.extractDocumentText(assetBuffer, record.mimeType, record.originalFilename);
    record.ocrText = ocr.text || undefined;
    record.ocrConfidence = ocr.confidence ?? undefined;
    record.ocrWarnings = ocr.warnings;

    const reportDate = record.recordDate
      ? new Date(record.recordDate).toISOString().slice(0, 10)
      : null;
    const current = deps.structureMedicalDocument(
      String(record.patientId),
      ocr.text,
      ocr.warnings,
      record.originalFilename,
      reportDate
    );

    let existing: any[] = [];
    if (deps.findOtherRecords) {
      existing = await deps.findOtherRecords(record.patientId, record._id);
    } else {
      const otherRecords = await MedicalRecord.find({
        patientId: record.patientId,
        _id: { $ne: record._id },
        'structuredMedicalData.observations': { $exists: true }
      }).select('structuredMedicalData');
      existing = otherRecords
        .map((item: any) => item.structuredMedicalData)
        .filter(Boolean);
    }
    const structured = deps.mergeMedicalObservations(existing, current);
    const trends = deps.calculateCompatibleTrends(structured);

    record.structuredMedicalData = structured;
    record.medicalObservations = structured.observations;
    record.verifiedTrends = trends;
    record.missingInformation = structured.missingInformation;
    record.ocrWarnings = structured.warnings;
    record.contradictions = structured.contradictions;

    const hasEnoughData = structured.observations.length > 0;
    if (!hasEnoughData) {
      record.aiProcessingStatus = 'failed';
      record.aiError = ocr.text
        ? 'No identifiable medical observations were extracted. Manual review is required.'
        : 'No readable OCR text was extracted. Manual review is required.';
      await record.save();
      return record;
    }

    if (structured.contradictions.length > 0) {
      record.ocrWarnings = [...record.ocrWarnings, ...structured.contradictions];
      record.structuredMedicalData.warnings = record.ocrWarnings;
    }

    await record.save();

    const { response, body } = await deps.callGemmaSummary({
      patient_id: structured.patientId,
      history: [],
      prescriptions: [],
      iot: null,
      observations: structured.observations.map((observation) => ({
        parameter_name: observation.parameterName,
        raw_value: observation.rawValue,
        numeric_value: observation.numericValue,
        unit: observation.unit,
        reference_range: observation.referenceRange,
        abnormal_flag: observation.abnormalFlag,
        date: observation.date,
        source_document: observation.sourceDocument,
        source_text: observation.sourceText,
        category: observation.category,
        extraction_confidence: observation.extractionConfidence,
        uncertain: observation.uncertain
      })),
      reports: [...new Set(structured.observations.map((observation) => observation.sourceDocument))].map((sourceDocument) => ({
        source_document: sourceDocument,
        observations: structured.observations.filter((observation) => observation.sourceDocument === sourceDocument).length
      })),
      missing_information: structured.missingInformation,
      warnings: structured.warnings,
      contradictions: structured.contradictions
    });

    if (!response.ok) {
      if (response.status === 401) throw new Error('The AI service rejected the configured API key.');
      if (response.status === 404) throw new Error('The AI summary endpoint was not found. Check the ngrok URL.');
      throw new Error(body?.message || `The AI service returned HTTP ${response.status}.`);
    }

    const summary = typeof body?.selected_summary === 'string'
      ? body.selected_summary.trim()
      : '';
    if (!summary) throw new Error('The AI service returned an invalid or empty summary.');

    record.aiProcessingStatus = 'completed';
    record.aiSummary = summary;
    record.aiOutputType = typeof body.output_type === 'string' ? body.output_type : 'AI_GENERATED';
    record.basicChecksPassed = body.basic_checks_passed === true;
    record.clinicianReviewStatus = 'pending';
    record.aiError = undefined;
    record.aiProcessedAt = new Date();
  } catch (err: any) {
    record.aiProcessingStatus = 'failed';
    record.aiError = typeof err?.message === 'string'
      ? err.message
      : 'The AI processing step failed.';
  }

  await record.save();
  return record;
}
