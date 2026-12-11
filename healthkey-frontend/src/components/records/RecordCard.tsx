import { useEffect, useState } from 'react';
import { FileText, Eye, Download, Trash2, Loader2, ShieldCheck, ShieldAlert, Lock, Sparkles } from 'lucide-react';
import { MedicalObservation, MedicalRecord, RECORD_CATEGORY_LABELS, VerificationResult } from '../../types';
import { cn } from '../../lib/cn';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { formatBytes, formatDate, formatDateTime, shortHash } from '../../lib/format';
import { Modal } from '../ui/Modal';
import { getErrorMessage, blockchainAPI, recordsAPI } from '../../lib/api';

function useRecordDownload() {
  const [downloading, setDownloading] = useState<string | null>(null);

  const download = async (record: MedicalRecord) => {
    if (downloading) return;
    setDownloading(record._id);
    try {
      const res = await recordsAPI.getFileBlob(record._id, true);
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = record.originalFilename || `${record.title || 'document'}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch {
      // surface errors via the viewer; the download button stays safe
    } finally {
      setDownloading(null);
    }
  };

  return { downloading, download };
}

export function RecordCard({
  record,
  onView,
  onVerify,
  onDelete
}: {
  record: MedicalRecord;
  onView?: (record: MedicalRecord) => void;
  onVerify?: (record: MedicalRecord) => void;
  onDelete?: (record: MedicalRecord) => void;
}) {
  const { downloading, download } = useRecordDownload();
  const { objectUrl, loading: previewLoading } = useRecordFile(record.mimeType?.startsWith('image/') ? record : null);
  const isImage = record.mimeType?.startsWith('image/');

  return (
    <div className="rounded-2xl border border-ink-200 bg-white p-4 shadow-soft transition-colors hover:border-ink-300">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-500">
            {isImage ? (
              previewLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : objectUrl ? (
                <img src={objectUrl} alt={record.title} className="h-10 w-10 rounded-lg object-cover" />
              ) : (
                <FileText className="h-5 w-5" />
              )
            ) : (
              <FileText className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-ink-800">{record.title}</p>
            <p className="mt-0.5 text-xs text-ink-400">
              {RECORD_CATEGORY_LABELS[record.category]} · {record.mimeType}
            </p>
          </div>
        </div>
        <IntegrityBadge status={record.verificationStatus} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-400">
        <span>Uploaded {formatDate(record.createdAt)}</span>
        <span>{formatBytes(record.fileSize)}</span>
        <span className="font-mono text-xs text-ink-500">{shortHash(record.sha256Hash)}</span>
      </div>
      {(onView || onVerify || onDelete) && (
        <div className="mt-3 flex gap-2">
          {onView && (
            <Button size="sm" variant="outline" onClick={() => onView(record)}>
              <Eye className="h-3.5 w-3.5" /> View
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => download(record)} disabled={downloading === record._id}>
            <Download className="h-3.5 w-3.5" /> {downloading === record._id ? 'Downloading…' : 'Download'}
          </Button>
          {onVerify && (
            <Button size="sm" variant="ghost" onClick={() => onVerify(record)}>
              Verify
            </Button>
          )}
          {onDelete && (
            <Button size="sm" variant="ghost" className="text-red-600 hover:bg-red-50 hover:text-red-700" onClick={() => onDelete(record)}>
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function IntegrityBadge({ status }: { status: MedicalRecord['verificationStatus'] }) {
  if (status === 'verified') {
    return (
      <Badge variant="success">
        <ShieldCheck className="h-3 w-3" /> Integrity verified
      </Badge>
    );
  }
  if (status === 'failed') {
    return (
      <Badge variant="danger">
        <ShieldAlert className="h-3 w-3" /> Integrity check failed
      </Badge>
    );
  }
  return (
    <Badge variant="warning">
      <Loader2 className="h-3 w-3" /> Integrity pending
    </Badge>
  );
}

export function NoAccessNotice({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-dashed border-ink-200 bg-ink-50/60 px-4 py-5 text-sm text-ink-400">
      <Lock className="h-4 w-4 shrink-0" />
      <span>
        <span className="font-medium text-ink-500">{label}</span> — not included in current consent.
      </span>
    </div>
  );
}

export function useRecordFile(record: MedicalRecord | null) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    if (!record) {
      setObjectUrl(null);
      return;
    }
    setLoading(true);
    setError('');
    recordsAPI
      .getFileBlob(record._id)
      .then((res) => {
        if (cancelled) return;
        url = URL.createObjectURL(res.data);
        setObjectUrl(url);
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, 'Could not open this document.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [record]);

  return { objectUrl, loading, error };
}

export function ObservationSummaryPanel({
  observations,
  reportCount
}: {
  observations: MedicalObservation[];
  reportCount: number;
}) {
  if (observations.length === 0) return null;
  const grouped = observations.reduce<Record<string, MedicalObservation[]>>((groups, observation) => {
    const category = observation.category || 'Other';
    groups[category] = [...(groups[category] || []), observation];
    return groups;
  }, {});

  return (
    <section className="rounded-2xl border border-ink-200 bg-white p-4 shadow-soft" aria-label="Extracted medical observations">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-ink-800">Extracted medical observations</p>
          <p className="mt-0.5 text-xs text-ink-400">Combined across {reportCount} report(s); original sources are preserved.</p>
        </div>
        <Badge variant="warning">{observations.length} observations</Badge>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {Object.entries(grouped).map(([category, items]) => (
          <div key={category} className="rounded-lg border border-ink-100 bg-ink-50/40 p-3">
            <p className="text-xs font-semibold text-ink-700">{category}</p>
            <ul className="mt-2 space-y-1.5">
              {items.map((observation, index) => (
                <li key={`${observation.parameterName}-${observation.sourceDocument}-${index}`} className="text-xs text-ink-600">
                  <span className="font-medium text-ink-700">{observation.parameterName}</span>
                  : {observation.rawValue}{observation.unit ? ` ${observation.unit}` : ''}
                  {observation.referenceRange ? ` · Ref. ${observation.referenceRange}` : ''}
                  {observation.abnormalFlag ? ` · ${observation.abnormalFlag}` : ''}
                  {observation.uncertain ? ' · Manual review' : ''}
                  <span className="block text-[10px] text-ink-400">
                    {observation.date || 'Date not identified'} · {observation.sourceDocument} · {observation.extractionConfidence}% confidence
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

function AiSummaryPanel({ record }: { record: MedicalRecord }) {
  const structured = record.structuredMedicalData;
  const trends = record.verifiedTrends;
  const observations = record.medicalObservations || structured?.observations || [];
  const groupedObservations = observations.reduce<Record<string, typeof observations>>((groups, observation) => {
    const key = observation.category || 'Other';
    groups[key] = [...(groups[key] || []), observation];
    return groups;
  }, {});

  if (record.aiProcessingStatus === 'processing' || record.aiProcessingStatus === 'not_started') {
    return (
      <aside className="rounded-lg border border-ink-200 bg-white p-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink-700">
          <Loader2 className="h-4 w-4 animate-spin" /> AI summary processing
        </div>
        <p className="mt-2 text-xs text-ink-500">The original document remains safely stored while processing is in progress.</p>
      </aside>
    );
  }

  if (record.aiProcessingStatus === 'failed') {
    return (
      <aside className="rounded-lg border border-red-200 bg-red-50 p-4">
        <p className="text-sm font-semibold text-red-700">AI summary unavailable</p>
        <p className="mt-2 text-xs text-red-700">{record.aiError || 'Processing failed. The original document is still available.'}</p>
      </aside>
    );
  }

  if (!record.aiSummary) return null;

  return (
    <aside className="max-h-[70vh] space-y-3 overflow-y-auto rounded-lg border border-amber-200 bg-amber-50/40 p-4">
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-amber-700" />
        <p className="text-sm font-semibold text-ink-800">AI-generated summary</p>
      </div>
      <p className="whitespace-pre-wrap text-xs leading-5 text-ink-700">{record.aiSummary}</p>
      <p className="rounded border border-amber-200 bg-white px-2 py-1.5 text-[11px] text-amber-800">
        Experimental output. Clinician review is required before clinical use.
      </p>
      {record.basicChecksPassed !== undefined && (
        <p className="text-[11px] text-ink-500">
          Basic API checks: {record.basicChecksPassed ? 'passed' : 'not passed'} · Review status: {record.clinicianReviewStatus || 'pending'}
        </p>
      )}
      {trends && typeof trends === 'object' && (trends as any).available && (
        <div className="border-t border-amber-200 pt-3">
          <p className="text-xs font-semibold text-ink-700">Compatible numerical changes</p>
          <ul className="mt-1 space-y-1 text-xs text-ink-600">
            {(trends as any).trends?.map((trend: any, index: number) => (
              <li key={index}>
                {trend.parameterName}: {trend.numericChange >= 0 ? '+' : ''}{trend.numericChange} {trend.unit}
                {' '}· {trend.comparison}
                <span className="block text-[10px] text-ink-400">
                  Sources: {trend.sourceDocuments?.join(', ')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {Object.entries(groupedObservations).map(([category, categoryObservations]) => (
        <div key={category} className="border-t border-amber-200 pt-3">
          <p className="text-xs font-semibold text-ink-700">{category}</p>
          <ul className="mt-1 space-y-1.5 text-xs text-ink-600">
            {categoryObservations.map((observation, index) => (
              <li key={`${observation.parameterName}-${index}`} className="rounded border border-ink-100 bg-white px-2 py-1.5">
                <span className="font-medium text-ink-700">{observation.parameterName}</span>
                {' '}: {observation.rawValue}
                {observation.unit ? ` ${observation.unit}` : ''}
                {observation.referenceRange ? ` · Reference ${observation.referenceRange}` : ''}
                {observation.abnormalFlag ? ` · Flag ${observation.abnormalFlag}` : ''}
                {observation.date ? ` · ${observation.date}` : ''}
                {observation.uncertain ? ' · Manual review required' : ''}
                <span className="block text-[10px] text-ink-400">
                  Source: {observation.sourceDocument} · Confidence {observation.extractionConfidence}%
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {(record.missingInformation?.length || record.ocrWarnings?.length || record.contradictions?.length) ? (
        <div className="border-t border-amber-200 pt-3">
          <p className="text-xs font-semibold text-ink-700">Warnings and missing information</p>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-ink-600">
            {[...(record.missingInformation || []), ...(record.ocrWarnings || []), ...(record.contradictions || [])].map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}

export function RecordViewerModal({
  record,
  onClose
}: {
  record: MedicalRecord | null;
  onClose: () => void;
}) {
  const { objectUrl, loading, error } = useRecordFile(record);
  const { downloading, download } = useRecordDownload();
  const isPdf = record?.mimeType === 'application/pdf';

  return (
    <Modal
      open={Boolean(record)}
      onClose={onClose}
      title={record?.title}
      description={
        record
          ? `${RECORD_CATEGORY_LABELS[record.category]} · ${formatBytes(record.fileSize)} · uploaded ${formatDate(record.createdAt)}`
          : undefined
      }
      size="xl"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <p className="text-[11px] text-ink-400">
            Access is authorization-checked on every view.
          </p>
          <div className="flex gap-2">
            {record && (
              <Button size="sm" variant="outline" onClick={() => download(record)} disabled={downloading === record._id}>
                <Download className="h-3.5 w-3.5" /> {downloading === record._id ? 'Downloading…' : 'Download'}
              </Button>
            )}
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      }
    >
      {loading && (
        <div className="flex h-96 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
        </div>
      )}
      {error && !loading && (
        <div className="flex h-64 flex-col items-center justify-center gap-2 text-center">
          <Lock className="h-6 w-6 text-red-600/70" />
          <p className="text-sm text-ink-600">{error}</p>
        </div>
      )}
      {objectUrl && !loading && (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className={cn('overflow-hidden rounded-lg border border-ink-200 bg-ink-50', isPdf ? 'h-[70vh]' : 'flex items-center justify-center p-4')}>
            {isPdf ? (
              <iframe title="Document preview" src={objectUrl} className="h-full w-full" />
            ) : (
              <img src={objectUrl} alt={record?.title || 'Medical document'} className="max-h-[70vh] max-w-full rounded object-contain" />
            )}
          </div>
          {record && <AiSummaryPanel record={record} />}
        </div>
      )}
    </Modal>
  );
}

export function VerifyModal({
  record,
  onClose
}: {
  record: MedicalRecord | null;
  onClose: () => void;
}) {
  const [result, setResult] = useState<VerificationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!record) return;
    setLoading(true);
    setError('');
    setResult(null);
    blockchainAPI
      .verifyRecord(record._id)
      .then((res) => setResult(res.data))
      .catch((err) => setError(getErrorMessage(err, 'Could not run the integrity check.')))
      .finally(() => setLoading(false));
  }, [record]);

  const matches = result?.matches;

  return (
    <Modal
      open={Boolean(record)}
      onClose={onClose}
      title="Document Integrity Verification"
      description="Compares the current file hash against the hash recorded at upload time."
      size="md"
      footer={<Button variant="outline" onClick={onClose}>Close</Button>}
    >
      {loading && (
        <div className="flex items-center justify-center gap-3 py-12 text-sm text-ink-500">
          <Loader2 className="h-5 w-5 animate-spin text-emerald-600" /> Verifying document integrity…
        </div>
      )}
      {error && !loading && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-600">{error}</p>}
      {result && !loading && (
        <div className="space-y-4">
          <div
            className={
              'flex items-center gap-3 rounded-xl border px-4 py-3.5 ' +
              (matches ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50')
            }
          >
            {matches ? (
              <ShieldCheck className="h-6 w-6 shrink-0 text-emerald-700" />
            ) : (
              <ShieldAlert className="h-6 w-6 shrink-0 text-red-600" />
            )}
            <div>
              <p className={cn('text-sm font-semibold', matches ? 'text-emerald-700' : 'text-red-600')}>
                {matches ? 'Document integrity verified' : 'Integrity check failed'}
              </p>
              <p className="text-xs text-ink-500">
                {matches
                  ? 'The stored file matches the hash recorded at upload.'
                  : 'The current file does not match the recorded hash. The file may have been altered or corrupted.'}
              </p>
            </div>
          </div>

          <dl className="space-y-3 rounded-xl border border-ink-200 bg-ink-50 p-4">
            <div>
              <dt className="stat-label">Document</dt>
              <dd className="mt-0.5 text-sm text-ink-700">{result.title}</dd>
            </div>
            <div>
              <dt className="stat-label">Uploaded</dt>
              <dd className="mt-0.5 text-sm text-ink-700">{formatDateTime(result.uploadedAt)}</dd>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <dt className="stat-label">Current SHA-256</dt>
                <dd className="mt-0.5 break-all font-mono text-xs text-ink-500">{result.currentHash}</dd>
              </div>
              <div>
                <dt className="stat-label">Stored SHA-256</dt>
                <dd className="mt-0.5 break-all font-mono text-xs text-ink-500">{result.storedHash}</dd>
              </div>
            </div>
            {result.transaction && (
              <>
                <div className="border-t border-ink-200 pt-3">
                  <dt className="stat-label">Audit record ID</dt>
                  <dd className="mt-0.5 break-all font-mono text-xs text-ink-500">{result.transaction.txId}</dd>
                  <dd className="mt-1 text-[11px] text-ink-400">
                    Anchored {formatDateTime(result.transaction.timestamp)} · status {result.transaction.status}
                  </dd>
                </div>
              </>
            )}
            {!result.transaction && (
              <div className="border-t border-ink-200 pt-3">
                <dt className="stat-label">Audit record</dt>
                <dd className="mt-0.5 text-xs text-ink-400">No ledger entry recorded for this document.</dd>
              </div>
            )}
          </dl>
        </div>
      )}
    </Modal>
  );
}