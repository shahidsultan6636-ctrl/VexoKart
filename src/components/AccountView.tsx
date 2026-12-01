import React, { useEffect, useState } from 'react';
import {
  User,
  MapPin,
  Lock,
  LogOut,
  Plus,
  Trash2,
  Edit3,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  Database,
  Shield,
  ArrowRight,
} from 'lucide-react';
import type { CustomerAddress, IntegrationStatus, UserProfile } from '../types/vexokart';

interface AccountViewProps {
  accessToken: string | null;
  profile: UserProfile | null;
  addresses: CustomerAddress[];
  integrationStatus: IntegrationStatus;
  onAuthSuccess: (token: string, profile: UserProfile) => void;
  onProfileUpdated: (profile: UserProfile) => void;
  onAddressesChanged: (addresses: CustomerAddress[]) => void;
  onLogout: () => void;
  onOpenSetup: () => void;
  onOpenAdmin: () => void;
}

export const AccountView: React.FC<AccountViewProps> = ({
  accessToken,
  profile,
  addresses,
  integrationStatus,
  onAuthSuccess,
  onProfileUpdated,
  onAddressesChanged,
  onLogout,
  onOpenSetup,
  onOpenAdmin,
}) => {
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [showPassword, setShowPassword] = useState(false);

  // Login / Register state
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authMessage, setAuthMessage] = useState<string | null>(null);

  // Authenticated profile editing state
  const [editName, setEditName] = useState(profile?.full_name || '');
  const [editPhone, setEditPhone] = useState(profile?.phone || '');
  const [editPincode, setEditPincode] = useState(profile?.default_pincode || '');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileStatus, setProfileStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (profile) {
      setEditName(profile.full_name || '');
      setEditPhone(profile.phone || '');
      setEditPincode(profile.default_pincode || '');
    }
  }, [profile]);

  // Password change
  const [newPassword, setNewPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordStatus, setPasswordStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Address Form (Add / Edit)
  const [showAddressForm, setShowAddressForm] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [addrLabel, setAddrLabel] = useState<'Home' | 'Work' | 'Other'>('Home');
  const [addrName, setAddrName] = useState(profile?.full_name || '');
  const [addrPhone, setAddrPhone] = useState(profile?.phone || '');
  const [addrLine1, setAddrLine1] = useState('');
  const [addrLine2, setAddrLine2] = useState('');
  const [addrLandmark, setAddrLandmark] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrState, setAddrState] = useState('');
  const [addrPincode, setAddrPincode] = useState('');
  const [addrDefault, setAddrDefault] = useState(true);
  const [addrSaving, setAddrSaving] = useState(false);
  const [addrError, setAddrError] = useState<string | null>(null);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthMessage(null);
    setAuthLoading(true);

    try {
      const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const payload =
        authMode === 'login'
          ? { email, password }
          : { fullName, email, phone, password };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      if (!res.ok) {
        setAuthError(data.error || 'Authentication failed.');
        return;
      }

      if (data.requiresEmailVerification) {
        setAuthMessage(data.message || 'Check your email to verify your account, then sign in.');
        setAuthMode('login');
        return;
      }

      if (data.accessToken && data.profile) {
        onAuthSuccess(data.accessToken, data.profile);
      }
    } catch {
      setAuthError('Network error. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setProfileSaving(true);
    setProfileStatus(null);
    try {
      const res = await fetch('/api/auth/profile', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          fullName: editName,
          phone: editPhone,
          defaultPincode: editPincode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setProfileStatus({ type: 'err', text: data.error || 'Could not update profile.' });
      } else {
        onProfileUpdated(data.profile);
        setProfileStatus({ type: 'ok', text: 'Profile updated successfully.' });
      }
    } catch {
      setProfileStatus({ type: 'err', text: 'Network error while updating profile.' });
    } finally {
      setProfileSaving(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setPasswordSaving(true);
    setPasswordStatus(null);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPasswordStatus({ type: 'err', text: data.error || 'Could not change password.' });
      } else {
        setNewPassword('');
        setPasswordStatus({ type: 'ok', text: 'Password updated successfully.' });
      }
    } catch {
      setPasswordStatus({ type: 'err', text: 'Network error while updating password.' });
    } finally {
      setPasswordSaving(false);
    }
  };

  const openNewAddressForm = () => {
    setEditingAddressId(null);
    setAddrLabel('Home');
    setAddrName(profile?.full_name || '');
    setAddrPhone(profile?.phone || '');
    setAddrLine1('');
    setAddrLine2('');
    setAddrLandmark('');
    setAddrCity('');
    setAddrState('');
    setAddrPincode('');
    setAddrDefault(addresses.length === 0);
    setAddrError(null);
    setShowAddressForm(true);
  };

  const openEditAddressForm = (addr: CustomerAddress) => {
    setEditingAddressId(addr.id);
    setAddrLabel(addr.label);
    setAddrName(addr.full_name);
    setAddrPhone(addr.phone);
    setAddrLine1(addr.address_line1);
    setAddrLine2(addr.address_line2 || '');
    setAddrLandmark(addr.landmark || '');
    setAddrCity(addr.city);
    setAddrState(addr.state);
    setAddrPincode(addr.pincode);
    setAddrDefault(addr.is_default);
    setAddrError(null);
    setShowAddressForm(true);
  };

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setAddrError(null);
    setAddrSaving(true);
    try {
      const url = editingAddressId ? `/api/addresses/${editingAddressId}` : '/api/addresses';
      const method = editingAddressId ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          label: addrLabel,
          fullName: addrName,
          phone: addrPhone,
          addressLine1: addrLine1,
          addressLine2: addrLine2,
          landmark: addrLandmark,
          city: addrCity,
          state: addrState,
          pincode: addrPincode,
          isDefault: addrDefault,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAddrError(data.error || 'Unable to save address.');
      } else {
        const listRes = await fetch('/api/addresses', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const listData = await listRes.json();
        onAddressesChanged(listData.addresses || []);
        setShowAddressForm(false);
        setEditingAddressId(null);
      }
    } catch {
      setAddrError('Network error while saving address.');
    } finally {
      setAddrSaving(false);
    }
  };

  const handleSetDefaultAddress = async (id: string) => {
    if (!accessToken) return;
    const res = await fetch(`/api/addresses/${id}/default`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const listRes = await fetch('/api/addresses', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const listData = await listRes.json();
      onAddressesChanged(listData.addresses || []);
    }
  };

  const handleDeleteAddress = async (id: string) => {
    if (!accessToken) return;
    const res = await fetch(`/api/addresses/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      onAddressesChanged(addresses.filter((a) => a.id !== id));
    }
  };

  if (!accessToken || !profile) {
    return (
      <div className="max-w-xl mx-auto px-4 py-8 sm:py-12 space-y-6">
        {!integrationStatus.supabaseConfigured && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 sm:p-5 space-y-3">
            <div className="flex items-start gap-3">
              <Database className="w-5 h-5 text-[#EA580C] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 className="font-display font-bold text-sm text-[#18181B]">
                  Connect Supabase Environment Variables
                </h2>
                <p className="text-xs text-zinc-700 leading-relaxed">
                  Add <code className="font-mono bg-white/80 px-1 rounded">SUPABASE_URL</code>,{' '}
                  <code className="font-mono bg-white/80 px-1 rounded">SUPABASE_ANON_KEY</code>,{' '}
                  <code className="font-mono bg-white/80 px-1 rounded">SUPABASE_SERVICE_ROLE_KEY</code>, and{' '}
                  <code className="font-mono bg-white/80 px-1 rounded">ADMIN_EMAIL</code> in AI Studio Secrets to activate live sign-in.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenSetup}
              className="min-h-[44px] px-4 rounded-xl bg-[#18181B] text-white text-xs font-semibold hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              Open Setup &amp; Migration 004
            </button>
          </div>
        )}

        <div className="bg-white rounded-2xl border border-zinc-200 p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-1 p-1 bg-zinc-100 rounded-xl mb-6">
            <button
              type="button"
              onClick={() => {
                setAuthMode('login');
                setAuthError(null);
              }}
              className={`flex-1 min-h-[44px] rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                authMode === 'login' ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600 hover:text-[#18181B]'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('register');
                setAuthError(null);
              }}
              className={`flex-1 min-h-[44px] rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                authMode === 'register' ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600 hover:text-[#18181B]'
              }`}
            >
              Create Account
            </button>
          </div>

          <div className="mb-6">
            <h1 className="font-display text-2xl font-bold text-[#18181B]">
              {authMode === 'login' ? 'Welcome back to VexoKart' : 'Create your VexoKart account'}
            </h1>
            <p className="mt-1 text-sm text-zinc-600">
              {authMode === 'login'
                ? 'Manage your delivery addresses, orders, and wishlist.'
                : 'Shop Home & Kitchen essentials with synced wishlist and order tracking.'}
            </p>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            {authMode === 'register' && (
              <>
                <div>
                  <label htmlFor="auth-name" className="block text-sm font-medium text-[#18181B] mb-1.5">
                    Full Name
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Aarav Sharma"
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white text-sm focus:outline-none focus:border-[#18181B]"
                  />
                </div>
                <div>
                  <label htmlFor="auth-phone" className="block text-sm font-medium text-[#18181B] mb-1.5">
                    Mobile Number (India)
                  </label>
                  <div className="flex">
                    <span className="inline-flex items-center px-3 rounded-l-xl border border-r-0 border-zinc-300 bg-zinc-50 font-mono text-sm text-zinc-600">
                      +91
                    </span>
                    <input
                      id="auth-phone"
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))}
                      placeholder="9876543210"
                      className="flex-1 min-h-[44px] px-3.5 rounded-r-xl border border-zinc-300 bg-white font-mono text-sm focus:outline-none focus:border-[#18181B]"
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-sm font-medium text-[#18181B] mb-1.5">
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white text-sm focus:outline-none focus:border-[#18181B]"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-sm font-medium text-[#18181B] mb-1.5">
                Password
              </label>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full min-h-[44px] pl-3.5 pr-12 rounded-xl border border-zinc-300 bg-white text-sm focus:outline-none focus:border-[#18181B]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-zinc-500 hover:text-[#18181B] cursor-pointer"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {authError && (
              <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}

            {authMessage && (
              <div className="flex items-start gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{authMessage}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={authLoading}
              className="w-full min-h-[48px] rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm transition-colors disabled:opacity-60 cursor-pointer"
            >
              {authLoading
                ? 'Please wait...'
                : authMode === 'login'
                ? 'Sign In to VexoKart'
                : 'Create Customer Account'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const isAdmin = profile.role === 'admin' || profile.role === 'super_admin';

  return (
    <div className="max-w-5xl mx-auto px-4 py-8 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-zinc-200">
        <div>
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <span>VexoKart Account</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-[#18181B]">
              {isAdmin ? 'Store Administrator' : 'Customer'}
            </span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B] mt-1">
            {profile.full_name}
          </h1>
          <p className="text-sm text-zinc-600">{profile.email}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-xs font-bold text-[#18181B] inline-flex items-center gap-2 cursor-pointer"
            >
              <Shield className="w-4 h-4 text-[#EA580C]" />
              <span>Open Admin Dashboard</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[44px] px-4 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-sm font-semibold text-[#18181B] inline-flex items-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-5 space-y-6">
          <form onSubmit={handleSaveProfile} className="bg-white rounded-2xl border border-zinc-200 p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <User className="w-5 h-5 text-[#EA580C]" />
              <h2 className="font-display text-lg font-bold text-[#18181B]">Profile Details</h2>
            </div>

            <div>
              <label htmlFor="prof-name" className="block text-xs font-medium text-zinc-700 mb-1">
                Full Name
              </label>
              <input
                id="prof-name"
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-zinc-300 text-sm focus:outline-none focus:border-[#18181B]"
              />
            </div>

            <div>
              <label htmlFor="prof-phone" className="block text-xs font-medium text-zinc-700 mb-1">
                Phone Number (10 digits)
              </label>
              <input
                id="prof-phone"
                type="tel"
                inputMode="numeric"
                maxLength={10}
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value.replace(/\D/g, ''))}
                placeholder="9876543210"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-zinc-300 font-mono text-sm focus:outline-none focus:border-[#18181B]"
              />
            </div>

            <div>
              <label htmlFor="prof-pin" className="block text-xs font-medium text-zinc-700 mb-1">
                Default Delivery Pincode
              </label>
              <input
                id="prof-pin"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={editPincode}
                onChange={(e) => setEditPincode(e.target.value.replace(/\D/g, ''))}
                placeholder="400001"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-zinc-300 font-mono text-sm focus:outline-none focus:border-[#18181B]"
              />
            </div>

            {profileStatus && (
              <p className={`text-xs ${profileStatus.type === 'ok' ? 'text-emerald-700' : 'text-red-700'}`}>
                {profileStatus.text}
              </p>
            )}

            <button
              type="submit"
              disabled={profileSaving}
              className="w-full min-h-[44px] rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-semibold text-sm transition-colors cursor-pointer"
            >
              {profileSaving ? 'Saving...' : 'Save Profile'}
            </button>
          </form>

          <form onSubmit={handleChangePassword} className="bg-white rounded-2xl border border-zinc-200 p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <Lock className="w-5 h-5 text-[#EA580C]" />
              <h2 className="font-display text-lg font-bold text-[#18181B]">Change Password</h2>
            </div>

            <div>
              <label htmlFor="new-pw" className="block text-xs font-medium text-zinc-700 mb-1">
                New Password
              </label>
              <input
                id="new-pw"
                type="password"
                minLength={8}
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-zinc-300 text-sm focus:outline-none focus:border-[#18181B]"
              />
            </div>

            {passwordStatus && (
              <p className={`text-xs ${passwordStatus.type === 'ok' ? 'text-emerald-700' : 'text-red-700'}`}>
                {passwordStatus.text}
              </p>
            )}

            <button
              type="submit"
              disabled={passwordSaving}
              className="w-full min-h-[44px] rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white font-semibold text-sm transition-colors cursor-pointer"
            >
              {passwordSaving ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        </div>

        <div className="lg:col-span-7 space-y-4">
          <div className="bg-white rounded-2xl border border-zinc-200 p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <MapPin className="w-5 h-5 text-[#EA580C]" />
                <h2 className="font-display text-lg font-bold text-[#18181B]">Saved Delivery Addresses</h2>
              </div>
              <button
                type="button"
                onClick={() => (showAddressForm ? setShowAddressForm(false) : openNewAddressForm())}
                className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{showAddressForm ? 'Cancel' : 'Add Address'}</span>
              </button>
            </div>

            {showAddressForm && (
              <form onSubmit={handleSaveAddress} className="p-4 rounded-xl bg-[#FAFAF8] border border-zinc-200 space-y-3">
                <p className="text-xs font-bold text-[#18181B]">
                  {editingAddressId ? 'Edit Saved Address' : 'New Delivery Address'}
                </p>
                <div className="flex gap-2">
                  {(['Home', 'Work', 'Other'] as const).map((lbl) => (
                    <button
                      key={lbl}
                      type="button"
                      onClick={() => setAddrLabel(lbl)}
                      className={`min-h-[40px] px-3.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                        addrLabel === lbl
                          ? 'bg-[#18181B] text-white border-[#18181B]'
                          : 'bg-white text-zinc-700 border-zinc-300'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={addrName}
                    onChange={(e) => setAddrName(e.target.value)}
                    placeholder="Recipient Full Name"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                  />
                  <input
                    type="tel"
                    required
                    maxLength={10}
                    inputMode="numeric"
                    value={addrPhone}
                    onChange={(e) => setAddrPhone(e.target.value.replace(/\D/g, ''))}
                    placeholder="10-digit Mobile Number"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white font-mono text-sm"
                  />
                </div>

                <input
                  type="text"
                  required
                  value={addrLine1}
                  onChange={(e) => setAddrLine1(e.target.value)}
                  placeholder="Flat / House No., Building, Street"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={addrLine2}
                    onChange={(e) => setAddrLine2(e.target.value)}
                    placeholder="Area / Colony (Optional)"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                  />
                  <input
                    type="text"
                    value={addrLandmark}
                    onChange={(e) => setAddrLandmark(e.target.value)}
                    placeholder="Landmark (Optional)"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    required
                    value={addrCity}
                    onChange={(e) => setAddrCity(e.target.value)}
                    placeholder="City"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                  />
                  <input
                    type="text"
                    required
                    value={addrState}
                    onChange={(e) => setAddrState(e.target.value)}
                    placeholder="State"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                  />
                  <input
                    type="text"
                    required
                    maxLength={6}
                    inputMode="numeric"
                    value={addrPincode}
                    onChange={(e) => setAddrPincode(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-digit Pincode"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white font-mono text-sm"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs text-zinc-700 pt-1">
                  <input
                    type="checkbox"
                    checked={addrDefault}
                    onChange={(e) => setAddrDefault(e.target.checked)}
                    className="w-4 h-4 accent-[#18181B]"
                  />
                  <span>Make this my default delivery address</span>
                </label>

                {addrError && <p className="text-xs text-red-700">{addrError}</p>}

                <button
                  type="submit"
                  disabled={addrSaving}
                  className="w-full min-h-[44px] rounded-xl bg-[#18181B] text-white text-sm font-semibold hover:bg-zinc-800 cursor-pointer"
                >
                  {addrSaving
                    ? 'Saving Address...'
                    : editingAddressId
                    ? 'Update Address'
                    : 'Save Delivery Address'}
                </button>
              </form>
            )}

            {addresses.length === 0 ? (
              <div className="py-8 text-center text-sm text-zinc-500">
                No delivery addresses saved yet. Add your primary home or office address for fast checkout.
              </div>
            ) : (
              <div className="divide-y divide-zinc-200">
                {addresses.map((addr) => (
                  <div key={addr.id} className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs text-zinc-500">
                        <span className="font-semibold text-[#18181B]">{addr.label}</span>
                        {addr.is_default && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-[#EA580C]">Default</span>
                          </>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-[#18181B]">
                        {addr.full_name} <span className="font-mono font-normal text-zinc-600">· +91 {addr.phone}</span>
                      </p>
                      <p className="text-xs text-zinc-600 leading-relaxed">
                        {addr.address_line1}
                        {addr.address_line2 ? `, ${addr.address_line2}` : ''}
                        {addr.landmark ? ` (${addr.landmark})` : ''}
                        <br />
                        {addr.city}, {addr.state} — <span className="font-mono font-semibold">{addr.pincode}</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {!addr.is_default && (
                        <button
                          type="button"
                          onClick={() => handleSetDefaultAddress(addr.id)}
                          className="min-h-[40px] px-3 rounded-lg border border-zinc-300 text-xs font-medium text-[#18181B] hover:bg-zinc-50 cursor-pointer"
                        >
                          Set Default
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditAddressForm(addr)}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 hover:text-[#18181B] cursor-pointer"
                        aria-label="Edit address"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteAddress(addr.id)}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 hover:text-red-600 hover:border-red-200 cursor-pointer"
                        aria-label="Delete address"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
