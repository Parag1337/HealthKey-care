export interface MedicalObservation {
  parameterName: string;
  rawValue: string;
  numericValue: number | null;
  unit: string | null;
  referenceRange: string | null;
  abnormalFlag: string | null;
  date: string | null;
  sourceDocument: string;
  sourceText: string;
  category: string;
  extractionConfidence: number;
  uncertain: boolean;
}

export interface StructuredMedicalData {
  patientId: string;
  observations: MedicalObservation[];
  missingInformation: string[];
  warnings: string[];
  contradictions: string[];
}

const DATE_PATTERNS = [
  /\b(\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4})\b/i,
  /\b(\d{4}-\d{2}-\d{2})\b/,
  /\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/
];

function findDate(text: string): string | null {
  for (const pattern of DATE_PATTERNS) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

function inferCategory(parameterName: string): string {
  const name = parameterName.toLowerCase();
  if (/platelet|haemoglobin|hemoglobin|erythrocyte|rbc|wbc|leukocyte|neutrophil|lymphocyte|cbc|haematocrit|hematocrit/.test(name)) return 'CBC';
  if (/alt|ast|bilirubin|albumin|alkaline phosphatase|ggt|liver/.test(name)) return 'Liver function';
  if (/creatinine|urea|egfr|electrolyte|sodium|potassium|chloride|bicarbonate|kidney/.test(name)) return 'Kidney function';
  if (/tsh|triidot|thyroxine|t3|t4|thyroid/.test(name)) return 'Thyroid';
  if (/glucose|hba1c|a1c|insulin/.test(name)) return 'Diabetes';
  if (/cholesterol|hdl|ldl|triglyceride|lipid/.test(name)) return 'Lipid profile';
  if (/bp|blood pressure|heart rate|pulse|spo2|oxygen/.test(name)) return 'Vitals';
  return 'Other';
}

function extractReferenceRange(text: string): string | null {
  const match = text.match(/(\d+(?:\.\d+)?\s*(?:-|–|to)\s*\d+(?:\.\d+)?)/);
  return match?.[1]?.replace(/\s+/g, ' ').trim() || null;
}

function extractAbnormalFlag(text: string): string | null {
  const match = text.match(/\b(HIGH|LOW|CRITICAL|H|L|ABNORMAL|POSITIVE|NEGATIVE)\b/i);
  if (!match) return null;
  return match[1].toUpperCase();
}

export function structureMedicalDocument(
  patientId: string,
  ocrText: string,
  ocrWarnings: string[],
  sourceDocument: string,
  reportDate: string | null = null
): StructuredMedicalData {
  const warnings = [...ocrWarnings];
  const contradictions: string[] = [];
  const observations: MedicalObservation[] = [];
  const lines = ocrText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  for (const line of lines) {
    if (/(?:patient name|address|lab(?:oratory)?|report|sample|page\s+\d|collected|received|verified|doctors?|nabl|accredited)/i.test(line)
      && !/\d/.test(line)) continue;

    const valueMatch = line.match(
      /(?:^|\b)\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|[a-zµμ\/][a-zµμ0-9\/.^% -]{0,18})?/i
    );
    if (!valueMatch) continue;

    let left = line.slice(0, valueMatch.index).replace(/[:=\t]/g, ' ').trim();
    let right = line.slice((valueMatch.index || 0) + valueMatch[0].length).trim();
    const rawValue = valueMatch[1].replace(/,/g, '');
    let numericValue: number | null = Number(rawValue);
    if (!Number.isFinite(numericValue)) numericValue = null;

    let parameterName = left;
    if (!parameterName && right) {
      const match = line.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*(?:\S+)?\s+(.+)$/);
      if (match) parameterName = match[2];
    }
    parameterName = parameterName
      .replace(/\b(reference|normal|range|result|value|flag)\b/gi, '')
      .replace(/[|_*#]/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (!parameterName || parameterName.length > 120) continue;
    if (/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(parameterName)) continue;

    const unitCandidates = line.match(/\b(?:mg\/dL|g\/dL|mmol\/L|mEq\/L|IU\/L|U\/L|ng\/mL|pg\/mL|µIU\/mL|uIU\/mL|mIU\/L|×10(?:\^|\*)?[0369]\/L|%|fL|pg|bpm|mmHg)\b/i);
    const unit = unitCandidates?.[0]?.trim() || null;
    const referenceRange = extractReferenceRange(line);
    const abnormalFlag = extractAbnormalFlag(line);
    const date = findDate(line) || reportDate;
    const uncertain = !unit && numericValue !== null
      ? true
      : /(?:uncertain|illegible|questionable|manual review)/i.test(line);

    if (!date) warnings.push(`Observation "${parameterName}" was extracted without a reliable date.`);
    if (uncertain) warnings.push(`Observation "${parameterName}" has extraction uncertainty and requires manual review.`);

    observations.push({
      parameterName,
      rawValue,
      numericValue,
      unit,
      referenceRange,
      abnormalFlag,
      date,
      sourceDocument,
      sourceText: line,
      category: inferCategory(parameterName),
      extractionConfidence: uncertain ? 55 : 85,
      uncertain
    });
  }

  const seen = new Set<string>();
  const duplicateWarnings: string[] = [];
  for (const observation of observations) {
    const key = [
      observation.parameterName.toLowerCase(),
      observation.rawValue,
      observation.unit?.toLowerCase() || '',
      observation.date || '',
      observation.sourceDocument
    ].join('|');
    if (seen.has(key)) duplicateWarnings.push(`Duplicate observation "${observation.parameterName}" was retained without overwriting the original source line.`);
    seen.add(key);
  }
  warnings.push(...duplicateWarnings);

  return {
    patientId,
    observations,
    missingInformation: observations.length === 0
      ? ['No identifiable medical observations were extracted. Manual review is required.']
      : [],
    warnings,
    contradictions
  };
}

export function mergeMedicalObservations(
  existing: StructuredMedicalData[],
  current: StructuredMedicalData
): StructuredMedicalData {
  const merged: MedicalObservation[] = [];
  const warnings: string[] = [];
  const contradictions: string[] = [];
  const missingInformation: string[] = [];

  for (const structured of [...existing, current]) {
    for (const observation of structured.observations) {
      merged.push(observation);
    }
    warnings.push(...structured.warnings);
    contradictions.push(...structured.contradictions);
    missingInformation.push(...structured.missingInformation);
  }

  const unique: MedicalObservation[] = [];
  const seen = new Set<string>();
  for (const observation of merged) {
    const key = [
      observation.parameterName.toLowerCase().replace(/\s+/g, ' ').trim(),
      observation.rawValue,
      observation.unit?.toLowerCase() || '',
      observation.date || '',
      observation.sourceDocument
    ].join('|');
    if (!seen.has(key)) unique.push(observation);
    seen.add(key);
  }

  for (const observation of unique) {
    const matching = unique.filter((item) =>
      item.parameterName.toLowerCase().replace(/\s+/g, ' ') ===
        observation.parameterName.toLowerCase().replace(/\s+/g, ' ') &&
      item.date === observation.date &&
      item.unit?.toLowerCase() === observation.unit?.toLowerCase()
    );
    if (matching.length > 1) {
      const values = new Set(matching.map((item) => item.rawValue));
      if (values.size > 1) {
        contradictions.push(
          `Conflicting values for "${observation.parameterName}" on ${observation.date || 'an unspecified date'} were preserved as separate observations.`
        );
      }
    }
  }

  return {
    patientId: current.patientId,
    observations: unique,
    missingInformation: [...new Set(missingInformation)],
    warnings: [...new Set(warnings)],
    contradictions: [...new Set(contradictions)]
  };
}

export function calculateCompatibleTrends(data: StructuredMedicalData): Record<string, unknown> {
  const trends: Record<string, unknown>[] = [];
  const groups = new Map<string, MedicalObservation[]>();
  for (const observation of data.observations) {
    if (observation.numericValue === null || !observation.date || !observation.unit) continue;
    const identity = `${observation.parameterName.toLowerCase().replace(/\s+/g, ' ').trim()}|${observation.unit.toLowerCase()}`;
    groups.set(identity, [...(groups.get(identity) || []), observation]);
  }

  for (const [identity, observations] of groups) {
    const dated = observations
      .filter((item) => item.date)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    if (dated.length < 2) continue;
    const first = dated[0];
    const latest = dated[dated.length - 1];
    if (first.numericValue === null || latest.numericValue === null) continue;
    trends.push({
      parameterName: latest.parameterName,
      unit: latest.unit,
      comparison: `${first.date} to ${latest.date}`,
      numericChange: Number((latest.numericValue - first.numericValue).toFixed(6)),
      compatibleConditions: true,
      sourceDocuments: [...new Set([first.sourceDocument, latest.sourceDocument])]
    });
  }

  return { available: trends.length > 0, trends };
}
