import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  FileText,
  QrCode,
  ScrollText,
  ShieldCheck
} from 'lucide-react';
import {
  accessAPI,
  getErrorMessage,
  recordsAPI,
  prescriptionsAPI
} from '../../lib/api';
import { AccessRequest, MedicalRecord, Prescription } from '../../types';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/Card';
import { SkeletonList } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/Feedback';
import { formatDate, countdownLabel } from '../../lib/format';
import { AccessStatusBadge } from '../../components/ui/StatusBadge';
import { IntegrityBadge } from '../../components/records/RecordCard';
import { RECORD_CATEGORY_LABELS } from '../../types';

function StatCard({
  icon,
  label,
  value,
  to,
  accent
}: {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  to?: string;
  accent?: string;
}) {
  const inner = (
    <Card className="h-full transition-colors hover:border-ink-300">
      <CardContent className="flex items-center gap-4">
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${accent || 'bg-ink-100 text-ink-500'}`}>
          {icon}
        </div>
        <div className="min-w-0">
          <p className="stat-label truncate">{label}</p>
          <p className="stat-value">{value}</p>
        </div>
      </CardContent>
    </Card>
  );
  return to ? (
    <Link to={to} className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 rounded-xl">
      {inner}
    </Link>
  ) : inner;
}

export const PatientOverviewPage = () => {
  const [records, setRecords] = useState<MedicalRecord[]>([]);
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [activeAccess, setActiveAccess] = useState<AccessRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [recordsResult, prescriptionsResult, accessResult] = await Promise.all([
        recordsAPI.getMyRecords(),
        prescriptionsAPI.getMyPrescriptions(),
        accessAPI.getActive()
      ]);
      setRecords(recordsResult.data);
      setPrescriptions(prescriptionsResult.data);
      setActiveAccess(accessResult.data);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-52 animate-pulse rounded-lg bg-ink-100" />
        <SkeletonList rows={4} />
      </div>
    );
  }

  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">Welcome back</h1>
        <p className="page-subtitle">Here is your health at a glance.</p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
        <StatCard
          icon={<FileText className="h-5 w-5" />}
          label="Medical Records"
          value={records.length}
          to="/dashboard/records"
          accent="bg-emerald-50 text-emerald-700"
        />
        <StatCard
          icon={<ScrollText className="h-5 w-5" />}
          label="Prescriptions"
          value={prescriptions.length}
          to="/dashboard/prescriptions"
          accent="bg-sky-50 text-sky-700"
        />
        <StatCard
          icon={<ShieldCheck className="h-5 w-5" />}
          label="Active Access"
          value={activeAccess.length}
          to="/dashboard/access"
          accent="bg-amber-50 text-amber-700"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Recent Medical Records</CardTitle>
            <Link to="/dashboard/records" className="flex items-center gap-1 text-xs font-medium text-emerald-600 hover:text-emerald-700">
              View all <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </CardHeader>
          <CardContent>
            {records.length === 0 ? (
              <p className="py-6 text-center text-sm text-ink-400">
                No records yet. <Link to="/dashboard/records" className="text-emerald-600 underline-offset-2 hover:underline">Upload your first document</Link>.
              </p>
            ) : (
              <ul className="divide-y divide-ink-200">
                {records.slice(0, 4).map((record) => (
                  <li key={record._id} className="flex items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink-700">{record.title}</p>
                      <p className="text-xs text-ink-400">{RECORD_CATEGORY_LABELS[record.category]} · {formatDate(record.createdAt)}</p>
                    </div>
                    <IntegrityBadge status={record.verificationStatus} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Active Doctor Access</CardTitle>
            <Link to="/dashboard/access" className="text-xs font-medium text-emerald-600 hover:text-emerald-700">
              Manage
            </Link>
          </CardHeader>
          <CardContent>
            {activeAccess.length === 0 ? (
              <div className="py-4 text-center">
                <p className="text-xs text-ink-400">No active doctor access.</p>
                <Link to="/dashboard/connect" className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700">
                  <QrCode className="h-3.5 w-3.5" /> Connect to Doctor
                </Link>
              </div>
            ) : (
              <div className="space-y-3">
                {activeAccess.slice(0, 2).map((access) => (
                  <div key={access._id} className="rounded-lg bg-ink-100/60 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-medium text-ink-700">{access.doctor?.name}</p>
                      <AccessStatusBadge status="approved" />
                    </div>
                    <p className="mt-1 text-[11px] text-ink-400">
                      Expires {access.expiresAt ? `in ${countdownLabel(access.expiresAt)}` : '—'}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
};