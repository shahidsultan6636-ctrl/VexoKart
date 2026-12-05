import React, { useEffect, useState } from 'react';
import { X, Copy, Check, Database, ShieldCheck, AlertTriangle } from 'lucide-react';
import type { IntegrationStatus } from '../types/vexokart';

interface MigrationFile {
  filename: string;
  sql: string;
}

interface SetupGuideModalProps {
  isOpen: boolean;
  integrationStatus: IntegrationStatus;
  onClose: () => void;
}

export const SetupGuideModal: React.FC<SetupGuideModalProps> = ({
  isOpen,
  integrationStatus,
  onClose,
}) => {
  const [migrations, setMigrations] = useState<MigrationFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || migrations.length > 0) return;
    setLoading(true);
    fetch('/api/setup/migrations')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.migrations)) {
          setMigrations(data.migrations);
        } else {
          setError('Unable to load SQL migrations.');
        }
      })
      .catch(() => setError('Failed to fetch SQL migrations.'))
      .finally(() => setLoading(false));
  }, [isOpen, migrations.length]);

  if (!isOpen) return null;

  const handleCopy = async (sql: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(sql);
      setCopiedIndex(idx);
      setTimeout(() => setCopiedIndex(null), 2000);
    } catch {
      setError('Clipboard access denied. Select the SQL text manually.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-guide-title"
    >
      <div className="w-full sm:max-w-2xl max-h-[90vh] flex flex-col bg-white rounded-t-3xl sm:rounded-2xl border border-zinc-200 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-zinc-200">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#F5C518]/25 flex items-center justify-center">
              <Database className="w-5 h-5 text-[#18181B]" />
            </div>
            <div>
              <h2 id="setup-guide-title" className="font-display text-base sm:text-lg font-bold text-[#18181B]">
                VexoKart Supabase &amp; Storage Setup
              </h2>
              <p className="text-xs text-zinc-500">Mobile-friendly SQL migrations &amp; environment checklist</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            aria-label="Close setup guide"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="p-3.5 rounded-xl border border-zinc-200 bg-[#FAFAF8]">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#18181B]">
                {integrationStatus.supabaseConfigured ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#EA580C]" />
                )}
                <span>Supabase Keys</span>
              </div>
              <p className="mt-1 text-xs text-zinc-600">
                {integrationStatus.supabaseConfigured
                  ? 'Configured on server.'
                  : 'Add URL, Anon & Service Role keys in Secrets.'}
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-zinc-200 bg-[#FAFAF8]">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#18181B]">
                {integrationStatus.supabaseSchemaReady ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#EA580C]" />
                )}
                <span>Database Schema</span>
              </div>
              <p className="mt-1 text-xs text-zinc-600">
                {integrationStatus.supabaseSchemaReady
                  ? 'Tables & RLS active.'
                  : 'Run migrations 001–007.'}
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-zinc-200 bg-[#FAFAF8]">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#18181B]">
                {integrationStatus.storageBucketReady ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#EA580C]" />
                )}
                <span>Image Storage</span>
              </div>
              <p className="mt-1 text-xs text-zinc-600">
                {integrationStatus.storageBucketReady
                  ? 'product-images bucket ready.'
                  : 'Run 004_storage_bucket.sql.'}
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-zinc-200 bg-[#FAFAF8]">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#18181B]">
                {integrationStatus.shiprocketConfigured ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#EA580C]" />
                )}
                <span>Shiprocket API</span>
              </div>
              <p className="mt-1 text-xs text-zinc-600">
                {integrationStatus.shiprocketConfigured
                  ? 'Connected on server.'
                  : 'Add SHIPROCKET_EMAIL & PASSWORD in Secrets.'}
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-zinc-200 bg-[#FAFAF8]">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#18181B]">
                {integrationStatus.razorpayConfigured ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#EA580C]" />
                )}
                <span>Razorpay Gateway</span>
              </div>
              <p className="mt-1 text-xs text-zinc-600">
                {integrationStatus.razorpayConfigured
                  ? integrationStatus.razorpayMode === 'test'
                    ? 'Test Mode ready.'
                    : 'Live Mode active.'
                  : 'Add RAZORPAY_KEY_ID & SECRET in Secrets.'}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-200 p-4 space-y-2 text-sm text-zinc-700">
            <h3 className="font-display font-semibold text-[#18181B]">Mobile Setup Steps</h3>
            <ol className="list-decimal list-inside space-y-1.5 text-xs sm:text-sm leading-relaxed">
              <li>Add <code className="font-mono bg-zinc-100 px-1 rounded">SUPABASE_URL</code>, <code className="font-mono bg-zinc-100 px-1 rounded">SUPABASE_ANON_KEY</code>, <code className="font-mono bg-zinc-100 px-1 rounded">SUPABASE_SERVICE_ROLE_KEY</code>, and <code className="font-mono bg-zinc-100 px-1 rounded">ADMIN_EMAIL</code> in AI Studio Secrets.</li>
              <li>Ensure migrations <strong>001</strong> through <strong>007_gst_invoices_phase6.sql</strong> have been run in Supabase SQL Editor.</li>
              <li>For Razorpay Test Mode &amp; webhook verification, add <code className="font-mono bg-zinc-100 px-1 rounded">RAZORPAY_KEY_ID</code> (<code className="font-mono">rzp_test_...</code>), <code className="font-mono bg-zinc-100 px-1 rounded">RAZORPAY_KEY_SECRET</code>, and <code className="font-mono bg-zinc-100 px-1 rounded">RAZORPAY_WEBHOOK_SECRET</code> in Secrets, then enable Online Payment in Admin → Settings.</li>
              <li>For live Shiprocket AWB &amp; pickup booking, add <code className="font-mono bg-zinc-100 px-1 rounded">SHIPROCKET_EMAIL</code>, <code className="font-mono bg-zinc-100 px-1 rounded">SHIPROCKET_PASSWORD</code>, and <code className="font-mono bg-zinc-100 px-1 rounded">SHIPROCKET_WEBHOOK_SECRET</code> in Secrets.</li>
              <li>Register or sign in with the email matching <code className="font-mono bg-zinc-100 px-1 rounded">ADMIN_EMAIL</code> to unlock the Store Admin &amp; Shipping Dashboard.</li>
            </ol>
          </div>

          {loading && <p className="text-sm text-zinc-500">Loading SQL migration files...</p>}
          {error && <p className="text-sm text-red-700">{error}</p>}

          <div className="space-y-3">
            {migrations.map((m, idx) => (
              <div key={m.filename} className="rounded-xl border border-zinc-200 overflow-hidden">
                <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-[#FAFAF8] border-b border-zinc-200">
                  <span className="font-mono text-xs font-semibold text-[#18181B] truncate">
                    {m.filename}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(m.sql, idx)}
                    className="min-h-[36px] px-3 rounded-lg bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    {copiedIndex === idx ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy SQL</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="p-3 text-[11px] font-mono text-zinc-700 bg-white max-h-40 overflow-auto leading-relaxed">
                  {m.sql}
                </pre>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
