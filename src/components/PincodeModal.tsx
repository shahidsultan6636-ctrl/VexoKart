import React, { useState } from 'react';
import { MapPin, X, CheckCircle2, AlertCircle } from 'lucide-react';

interface PincodeModalProps {
  isOpen: boolean;
  currentPincode: string;
  currentZone: string;
  onClose: () => void;
  onSelectPincode: (pincode: string, zone: string) => void;
}

export const PincodeModal: React.FC<PincodeModalProps> = ({
  isOpen,
  currentPincode,
  currentZone,
  onClose,
  onSelectPincode,
}) => {
  const [input, setInput] = useState(currentPincode);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifiedNote, setVerifiedNote] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setVerifiedNote(null);

    const trimmed = input.trim();
    if (!/^[1-9][0-9]{5}$/.test(trimmed)) {
      setError('Enter a valid 6-digit Indian pincode (e.g. 110001 or 400001).');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/pincode/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pincode: trimmed }),
      });
      const data = await res.json();
      if (!res.ok || !data.valid) {
        setError(data.error || 'Unable to verify pincode.');
      } else {
        setVerifiedNote(data.note);
        onSelectPincode(data.pincode, data.zone);
      }
    } catch {
      setError('Network error while checking pincode. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/45 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pincode-modal-title"
    >
      <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-zinc-200 shadow-xl p-6">
        <div className="w-10 h-1 bg-zinc-300 rounded-full mx-auto mb-4 sm:hidden" aria-hidden="true" />
        <div className="flex items-start justify-between gap-4 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-[#F5C518]/20 flex items-center justify-center text-[#18181B]">
              <MapPin className="w-5 h-5 text-[#EA580C]" />
            </div>
            <div>
              <h2 id="pincode-modal-title" className="font-display text-lg font-bold text-[#18181B]">
                Delivery Location
              </h2>
              <p className="text-xs text-zinc-500">Enter your 6-digit Indian pincode</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-[#18181B] transition-colors cursor-pointer"
            aria-label="Close delivery location dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {currentPincode && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-[#FAFAF8] border border-zinc-200 text-xs text-zinc-700">
            Active location: <span className="font-mono font-semibold text-[#18181B]">{currentPincode}</span>
            {currentZone ? <span className="text-zinc-500"> · {currentZone}</span> : null}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="pincode-input" className="block text-sm font-medium text-[#18181B] mb-1.5">
              Pincode
            </label>
            <div className="flex gap-2">
              <input
                id="pincode-input"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={input}
                onChange={(e) => setInput(e.target.value.replace(/\D/g, ''))}
                placeholder="e.g. 400001"
                className="flex-1 min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white font-mono text-base tracking-wider text-[#18181B] focus:outline-none focus:border-[#18181B]"
              />
              <button
                type="submit"
                disabled={loading}
                className="min-h-[44px] px-5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-semibold text-sm transition-colors disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {loading ? 'Checking...' : 'Apply'}
              </button>
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {verifiedNote && (
            <div className="flex items-start gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{verifiedNote}</span>
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
