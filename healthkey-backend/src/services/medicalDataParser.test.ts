import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCompatibleTrends,
  mergeMedicalObservations,
  structureMedicalDocument
} from './medicalDataParser.js';
import { processMedicalRecord } from './recordAiProcessor.js';

const cbcReport = `
SYNTHETIC CBC REPORT
Report Date: 10 January 2026
Haemoglobin 12.8 g/dL Reference 12.0-15.5
Platelets 245 x10^9/L Reference 150-450
WBC 7.4 x10^9/L Reference 4.0-11.0
RBC 4.21 x10^12/L Reference 3.8-5.1
`;

const chemistryReport = `
SYNTHETIC CHEMISTRY REPORT
Date: 10 February 2026
ALT 38 U/L Ref 7-56
AST 29 U/L Ref 10-40
Creatinine 0.82 mg/dL Reference 0.50-1.10
TSH 2.40 mIU/L Reference 0.40-4.50
HbA1c 5.6 % Reference 4.0-5.6
`;

const lipidReport = `
SYNTHETIC LIPID REPORT
Collected: 10 March 2026
Total Cholesterol 178 mg/dL Reference 0-200
LDL Cholesterol 98 mg/dL Reference 0-100
HDL Cholesterol 52 mg/dL
Triglycerides 121 mg/dL
Unlisted biomarker Zeta-Index 4.2 synthetic units H
`;

test('extracts three different synthetic report types without predefined restriction', () => {
  const cbc = structureMedicalDocument('synthetic-patient', cbcReport, [], 'cbc-synthetic.pdf', '10 January 2026');
  const chemistry = structureMedicalDocument('synthetic-patient', chemistryReport, [], 'chemistry-synthetic.pdf', '10 February 2026');
  const lipid = structureMedicalDocument('synthetic-patient', lipidReport, [], 'lipid-synthetic.pdf', '10 March 2026');

  assert.ok(cbc.observations.some((item) => item.parameterName.includes('Haemoglobin')));
  assert.ok(cbc.observations.some((item) => item.parameterName.includes('Platelets')));
  assert.ok(chemistry.observations.some((item) => item.parameterName.includes('ALT')));
  assert.ok(chemistry.observations.some((item) => item.parameterName.includes('Creatinine')));
  assert.ok(chemistry.observations.some((item) => item.parameterName.includes('TSH')));
  assert.ok(lipid.observations.some((item) => item.parameterName.includes('Cholesterol')));
  assert.ok(lipid.observations.some((item) => item.parameterName === 'Unlisted biomarker Zeta-Index'));
});

test('preserves source, reference range, unit, date and uncertainty', () => {
  const result = structureMedicalDocument('synthetic-patient', lipidReport, [], 'lipid-synthetic.pdf', '10 March 2026');
  const ldl = result.observations.find((item) => item.parameterName.includes('LDL'));
  assert.equal(ldl?.sourceDocument, 'lipid-synthetic.pdf');
  assert.equal(ldl?.unit, 'mg/dL');
  assert.equal(ldl?.referenceRange, '0-100');
  assert.equal(ldl?.date, '10 March 2026');

  const unknown = result.observations.find((item) => item.parameterName.includes('Zeta-Index'));
  assert.equal(unknown?.rawValue, '4.2');
  assert.equal(unknown?.abnormalFlag, 'H');
});

test('merges multiple reports and calculates only compatible unit changes', () => {
  const january = structureMedicalDocument('synthetic-patient', cbcReport, [], 'cbc-synthetic.pdf', '10 January 2026');
  const march = structureMedicalDocument('synthetic-patient', lipidReport, [], 'lipid-synthetic.pdf', '10 March 2026');
  const merged = mergeMedicalObservations([january], march);
  assert.ok(merged.observations.some((item) => item.sourceDocument === 'cbc-synthetic.pdf'));
  assert.ok(merged.observations.some((item) => item.sourceDocument === 'lipid-synthetic.pdf'));

  const repeated = {
    patientId: 'synthetic-patient',
    observations: [
      { parameterName: 'Creatinine', rawValue: '0.8', numericValue: 0.8, unit: 'mg/dL', referenceRange: null, abnormalFlag: null, date: '10 January 2026', sourceDocument: 'first.pdf', sourceText: 'Creatinine 0.8 mg/dL', category: 'Kidney function', extractionConfidence: 85, uncertain: false },
      { parameterName: 'Creatinine', rawValue: '1.0', numericValue: 1.0, unit: 'mg/dL', referenceRange: null, abnormalFlag: null, date: '10 March 2026', sourceDocument: 'second.pdf', sourceText: 'Creatinine 1.0 mg/dL', category: 'Kidney function', extractionConfidence: 85, uncertain: false }
    ],
    missingInformation: [],
    warnings: [],
    contradictions: []
  };
  const trends = calculateCompatibleTrends(repeated);
  assert.equal((trends as any).available, true);
  assert.equal((trends as any).trends[0].numericChange, 0.2);
});

function createProcessorRecord(): any {
  return {
    _id: 'record-1',
    patientId: 'patient-1',
    originalFilename: 'synthetic-cbc.txt',
    mimeType: 'application/pdf',
    cloudinaryPublicId: 'synthetic/cbc',
    recordDate: new Date('2026-01-10T00:00:00.000Z'),
    aiProcessingStatus: 'not_started',
    aiError: undefined,
    async save() { return this; }
  };
}

test('OCR succeeds and Gemma succeeds: observations persist with completed AI status', async () => {
  const record = createProcessorRecord();
  let observationSaveSeen = false;
  const originalSave = record.save.bind(record);
  record.save = async function () {
    if (this.medicalObservations?.length > 0) observationSaveSeen = true;
    return originalSave();
  };

  const result = await processMedicalRecord(record, true, {
    getAssetBytes: async () => Buffer.from('synthetic'),
    findOtherRecords: async () => [],
    extractDocumentText: async () => ({
      text: 'Report Date: 10 January 2026\nHemoglobin 12.8 g/dL Reference 12.0-15.5\nPlatelets 245 x10^9/L Reference 150-450',
      warnings: [],
      confidence: 92
    }),
    callGemmaSummary: async () => ({
      response: new Response('{}', { status: 200 }),
      body: {
        selected_summary: 'Synthetic CBC observations summarized.',
        output_type: 'AI_GENERATED',
        basic_checks_passed: true
      }
    })
  });

  assert.equal(observationSaveSeen, true);
  assert.ok(result.medicalObservations.length >= 2);
  assert.ok(result.medicalObservations.some((item: any) => /hemoglobin/i.test(item.parameterName)));
  assert.ok(result.medicalObservations.some((item: any) => /platelet/i.test(item.parameterName)));
  assert.equal(result.aiProcessingStatus, 'completed');
  assert.equal(result.aiSummary, 'Synthetic CBC observations summarized.');
  assert.equal(result.aiOutputType, 'AI_GENERATED');
  assert.equal(result.basicChecksPassed, true);
});

test('OCR succeeds and Gemma fails: observations survive and AI status becomes failed', async () => {
  const record = createProcessorRecord();
  const result = await processMedicalRecord(record, true, {
    getAssetBytes: async () => Buffer.from('synthetic'),
    findOtherRecords: async () => [],
    extractDocumentText: async () => ({
      text: 'Report Date: 10 January 2026\nHemoglobin 12.8 g/dL Reference 12.0-15.5',
      warnings: [],
      confidence: 90
    }),
    callGemmaSummary: async () => ({
      response: new Response('{}', { status: 503 }),
      body: { message: 'Gemma unavailable' }
    })
  });

  assert.ok(result.medicalObservations.length > 0);
  assert.equal(result.structuredMedicalData.observations.length, result.medicalObservations.length);
  assert.equal(result.aiProcessingStatus, 'failed');
  assert.match(result.aiError, /503|Gemma unavailable/);
});

test('OCR succeeds but produces zero observations: extraction is saved for review', async () => {
  const record = createProcessorRecord();
  const result = await processMedicalRecord(record, true, {
    getAssetBytes: async () => Buffer.from('synthetic'),
    findOtherRecords: async () => [],
    extractDocumentText: async () => ({
      text: 'SYNTHETIC REPORT\nNo structured table is readable.',
      warnings: ['OCR quality requires manual review'],
      confidence: 35
    }),
    callGemmaSummary: async () => {
      throw new Error('Gemma must not be called');
    }
  });

  assert.equal(result.ocrText.includes('SYNTHETIC REPORT'), true);
  assert.equal(result.medicalObservations.length, 0);
  assert.equal(result.structuredMedicalData.observations.length, 0);
  assert.equal(result.aiProcessingStatus, 'failed');
  assert.match(result.aiError, /No identifiable medical observations|Manual review/i);
});

test('extracted observations persist independently of a thrown Gemma error', async () => {
  const record = createProcessorRecord();
  const result = await processMedicalRecord(record, true, {
    getAssetBytes: async () => Buffer.from('synthetic'),
    findOtherRecords: async () => [],
    extractDocumentText: async () => ({
      text: 'Report Date: 10 January 2026\nPlatelets 245 x10^9/L Reference 150-450',
      warnings: [],
      confidence: 88
    }),
    callGemmaSummary: async () => {
      throw new Error('ngrok unavailable');
    }
  });

  assert.ok(result.medicalObservations.length > 0);
  assert.equal(result.medicalObservations[0].sourceDocument, 'synthetic-cbc.txt');
  assert.equal(result.aiProcessingStatus, 'failed');
  assert.match(result.aiError, /ngrok unavailable/);
});
