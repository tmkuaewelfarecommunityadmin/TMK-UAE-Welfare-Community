import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Search,
  Shield,
  UserCheck,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../shared/api/client';
import { SsoRequiredBanner } from '../../shared/components/SsoRequiredBanner';
import { StatusText, formatMoney } from '../../shared/components/StatusText';
import type { Language } from '../../shared/i18n/translations';
import { translations } from '../../shared/i18n/translations';
import {
  DEFAULT_VILLAGE_EN,
  DEFAULT_VILLAGE_TA,
  isDefaultVillageName,
  type StreetOption,
} from '../../shared/location';
import { ASSIGNABLE_ROLE_CODES, hasAdminRole, isSuperAdminRole } from '../../shared/roles';
import type { UserSession } from '../dashboard/DashboardView';

interface MemberRow {
  id: string;
  memberNumber: string;
  fullNameEn: string;
  fullNameTa: string | null;
  phoneNumber: string | null;
  email: string | null;
  streetEn: string | null;
  streetTa: string | null;
  locationEn: string | null;
  locationTa: string | null;
  contributionFrequency: 'monthly' | 'yearly' | 'non_contributor';
  expectedContributionAmount: string;
  expectedContributionCurrency: 'INR' | 'AED';
  status: 'active' | 'inactive';
  roles: string[];
  userAccount: {
    id: string;
    username: string;
    recoveryEmail: string | null;
    avatarUrl?: string | null;
    status: 'active' | 'disabled';
    hasPassword: boolean;
    hasGoogleLink: boolean;
    lastLoginAt?: string | null;
  } | null;
}

interface MemberDetailsResponse {
  member: MemberRow;
  userAccount: {
    id: string;
    username: string;
    recoveryEmail: string | null;
    avatarUrl?: string | null;
    status: 'active' | 'disabled';
    preferredLanguage: string;
    hasPassword: boolean;
    hasGoogleLink: boolean;
    lastLoginAt: string | null;
    createdAt: string;
  } | null;
  roles: string[];
  roleDetails: Array<{
    code: string;
    displayNameEn: string;
    displayNameTa: string;
  }>;
  hasMemberRole: boolean;
  isNonContributor?: boolean;
  contributionSummary: {
    unpaidCount: number;
    paidCount: number;
    unpaidInrTotal: string;
    unpaidAedTotal: string;
    paidInrTotal: string;
    paidAedTotal: string;
    dues: Array<{
      id: string;
      periodStart: string;
      periodEnd: string;
      dueAmount: string;
      currencyCode: string;
      dueDate: string;
      status: string;
    }>;
    recentPayments: Array<{
      id: string;
      paymentDate: string;
      amount: string;
      currencyCode: string;
      paymentMethod: string;
      transactionReference: string;
      status: string;
    }>;
  } | null;
}

const ALL_ROLE_CODES = ASSIGNABLE_ROLE_CODES;

function getMemberInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const MemberStatusBadge: React.FC<{ status: 'active' | 'inactive'; lang: Language }> = ({
  status,
  lang,
}) => {
  const t = translations[lang];
  const isActive = status === 'active';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap ${
        isActive
          ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300'
          : 'border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300'
      }`}
    >
      {isActive ? (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
      ) : (
        <XCircle className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
      )}
      <span>{isActive ? t.statusActive : t.statusInactive}</span>
    </span>
  );
};

export const MembersView: React.FC<{ user: UserSession; lang: Language }> = ({ user, lang }) => {
  const t = translations[lang];
  const isSso = user.authMethod === 'sso';
  const isAdmin = hasAdminRole(user.roles);
  const hasMemberAdminRole = isAdmin || user.roles.includes('committee_member');
  const canEditMembers = hasMemberAdminRole && isSso;
  const canAdminMembers = isAdmin && isSso;

  const [membersList, setMembersList] = useState<MemberRow[]>([]);
  const [streetOptions, setStreetOptions] = useState<StreetOption[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create / Edit member modal
  const [editingMember, setEditingMember] = useState<MemberRow | null>(null);
  const [showMemberModal, setShowMemberModal] = useState(false);
  const [mNameEn, setMNameEn] = useState('');
  const [mNameTa, setMNameTa] = useState('');
  const [mPhone, setMPhone] = useState('');
  const [mEmail, setMEmail] = useState('');
  const [mVillageMode, setMVillageMode] = useState<'default' | 'other'>('default');
  const [mStreet, setMStreet] = useState('');
  const [mStreetTa, setMStreetTa] = useState('');
  const [mLoc, setMLoc] = useState(DEFAULT_VILLAGE_EN);
  const [mLocTa, setMLocTa] = useState(DEFAULT_VILLAGE_TA);
  const [mFreq, setMFreq] = useState<'monthly' | 'yearly' | 'non_contributor'>('monthly');
  const [mAmt, setMAmt] = useState('500');
  const [mCur, setMCur] = useState<'INR' | 'AED'>('INR');
  const [savingMember, setSavingMember] = useState(false);

  // Login & Roles modal (Admin only)
  const [accessTarget, setAccessTarget] = useState<MemberRow | null>(null);
  const [accUsername, setAccUsername] = useState('');
  const [accRecoveryEmail, setAccRecoveryEmail] = useState('');
  const [accPassword, setAccPassword] = useState('');
  const [accStatus, setAccStatus] = useState<'active' | 'disabled'>('active');
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [savingAccess, setSavingAccess] = useState(false);
  const [issuedResetToken, setIssuedResetToken] = useState<{
    username: string;
    resetToken: string;
    expiresAt: string;
  } | null>(null);
  const [issuingResetToken, setIssuingResetToken] = useState(false);

  // User details modal
  const [detailsMember, setDetailsMember] = useState<MemberRow | null>(null);
  const [detailsData, setDetailsData] = useState<MemberDetailsResponse | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [brokenDetailAvatar, setBrokenDetailAvatar] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [memRes, streetRes] = await Promise.all([
        apiFetch<{ members: MemberRow[] }>('/api/members'),
        apiFetch<{ streets: StreetOption[] }>('/api/streets').catch(() => ({ streets: [] })),
      ]);
      setMembersList(memRes.members);
      setStreetOptions(streetRes.streets || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load members.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return membersList.filter((m) => {
      if (statusFilter !== 'all' && m.status !== statusFilter) return false;
      if (!q) return true;
      return (
        m.memberNumber.toLowerCase().includes(q) ||
        m.fullNameEn.toLowerCase().includes(q) ||
        (m.fullNameTa || '').toLowerCase().includes(q) ||
        (m.streetEn || '').toLowerCase().includes(q) ||
        (m.streetTa || '').toLowerCase().includes(q) ||
        (m.locationEn || '').toLowerCase().includes(q) ||
        (m.locationTa || '').toLowerCase().includes(q) ||
        (m.userAccount?.username || '').toLowerCase().includes(q)
      );
    });
  }, [membersList, search, statusFilter]);

  const statusCounts = useMemo(() => {
    let active = 0;
    let inactive = 0;
    for (const m of membersList) {
      if (m.status === 'active') active++;
      else inactive++;
    }
    return { all: membersList.length, active, inactive };
  }, [membersList]);

  const openCreateModal = () => {
    setEditingMember(null);
    setMNameEn('');
    setMNameTa('');
    setMPhone('');
    setMEmail('');
    setMVillageMode('default');
    setMStreet('');
    setMStreetTa('');
    setMLoc(DEFAULT_VILLAGE_EN);
    setMLocTa(DEFAULT_VILLAGE_TA);
    setMFreq('monthly');
    setMCur('INR');
    setMAmt('500');
    setShowMemberModal(true);
  };

  const openEditModal = (m: MemberRow) => {
    setEditingMember(m);
    setMNameEn(m.fullNameEn);
    setMNameTa(m.fullNameTa || '');
    setMPhone(m.phoneNumber || '');
    setMEmail(m.email || '');
    const defaultVillage = isDefaultVillageName(m.locationEn);
    setMVillageMode(defaultVillage ? 'default' : 'other');
    setMStreet(m.streetEn || '');
    setMStreetTa(m.streetTa || '');
    setMLoc(defaultVillage ? DEFAULT_VILLAGE_EN : m.locationEn || '');
    setMLocTa(defaultVillage ? DEFAULT_VILLAGE_TA : m.locationTa || '');
    setMFreq(m.contributionFrequency);
    setMCur(m.expectedContributionCurrency);
    setMAmt(m.expectedContributionAmount);
    setShowMemberModal(true);
  };

  const handleSaveMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingMember(true);
    setError(null);
    setNotice(null);
    try {
      const resolvedLocationEn =
        mVillageMode === 'default' ? DEFAULT_VILLAGE_EN : mLoc.trim();
      const resolvedLocationTa =
        mVillageMode === 'default' ? DEFAULT_VILLAGE_TA : mLocTa.trim() || null;

      const isNonContrib = mFreq === 'non_contributor';
      const payload = {
        fullNameEn: mNameEn,
        fullNameTa: mNameTa,
        phoneNumber: mPhone,
        email: mEmail,
        streetEn: mStreet.trim() || null,
        streetTa: mStreetTa.trim() || null,
        locationEn: resolvedLocationEn,
        locationTa: resolvedLocationTa,
        contributionFrequency: mFreq,
        expectedContributionAmount: isNonContrib ? 0 : Number(mAmt),
        expectedContributionCurrency: mCur,
      };
      if (editingMember) {
        await apiFetch(`/api/members/${editingMember.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice(`Member ${editingMember.memberNumber} updated.`);
      } else {
        const res = await apiFetch<{ member: MemberRow }>('/api/members', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice(`Member ${res.member.memberNumber} created.`);
      }
      setShowMemberModal(false);
      await load();
    } catch (err: any) {
      setError(err.message || 'Failed to save member.');
    } finally {
      setSavingMember(false);
    }
  };

  const handleToggleStatus = async (m: MemberRow) => {
    setError(null);
    setNotice(null);
    try {
      const next = m.status === 'active' ? 'inactive' : 'active';
      await apiFetch(`/api/members/${m.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      setNotice(`Member ${m.memberNumber} marked ${next}. Financial history retained.`);
      await load();
    } catch (err: any) {
      setError(err.message || 'Status update failed.');
    }
  };

  const openDetailsModal = async (m: MemberRow) => {
    setDetailsMember(m);
    setDetailsData(null);
    setDetailsError(null);
    setBrokenDetailAvatar(false);
    setDetailsLoading(true);
    try {
      const res = await apiFetch<MemberDetailsResponse>(`/api/members/${m.id}/details`);
      setDetailsData(res);
    } catch (err: any) {
      setDetailsError(err.message || 'Failed to load user details.');
    } finally {
      setDetailsLoading(false);
    }
  };

  const openAccessModal = (m: MemberRow) => {
    setAccessTarget(m);
    setAccUsername(
      m.userAccount?.username || m.fullNameEn.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 16)
    );
    setAccRecoveryEmail(m.userAccount?.recoveryEmail || m.email || '');
    setAccPassword('');
    setAccStatus(m.userAccount?.status || 'active');
    setSelectedRoles(
      (m.roles.length > 0 ? m.roles : ['member']).filter((r) => r !== 'super_admin')
    );
    setIssuedResetToken(null);
  };

  const handleIssueResetToken = async () => {
    if (!accessTarget) return;
    setIssuingResetToken(true);
    setError(null);
    setIssuedResetToken(null);
    try {
      const res = await apiFetch<{ username: string; resetToken: string; expiresAt: string }>(
        `/api/admin/members/${accessTarget.id}/reset-token`,
        { method: 'POST' }
      );
      setIssuedResetToken(res);
    } catch (err: any) {
      setError(err.message || 'Failed to issue password reset token.');
    } finally {
      setIssuingResetToken(false);
    }
  };

  const handleSaveAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessTarget) return;
    setSavingAccess(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/members/${accessTarget.id}/account`, {
        method: 'POST',
        body: JSON.stringify({
          username: accUsername,
          recoveryEmail: accRecoveryEmail || null,
          password: accPassword || undefined,
          status: accStatus,
        }),
      });
      await apiFetch(`/api/members/${accessTarget.id}/roles`, {
        method: 'PUT',
        body: JSON.stringify({ roles: selectedRoles }),
      });
      setNotice(`Login and roles updated for ${accessTarget.fullNameEn}.`);
      setAccessTarget(null);
      await load();
    } catch (err: any) {
      setError(err.message || 'Failed to save access settings.');
    } finally {
      setSavingAccess(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            {t.members}
          </h1>
        </div>

        {canEditMembers && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-900 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>Add Member</span>
          </button>
        )}
      </div>

      {hasMemberAdminRole && !isSso && <SsoRequiredBanner lang={lang} />}

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Search & Status Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, number, location, username..."
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs dark:border-slate-700 dark:bg-slate-900"
          />
        </div>
        <div className="inline-flex rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
          {(['all', 'active', 'inactive'] as const).map((st) => {
            const label =
              st === 'all'
                ? lang === 'ta'
                  ? 'அனைத்தும்'
                  : 'All'
                : st === 'active'
                  ? t.statusActive
                  : t.statusInactive;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <span>{label}</span>
                <span className="font-mono text-[11px] tabular-nums opacity-70">
                  {statusCounts[st]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <p className="py-10 text-center text-xs text-slate-500">{t.loading}</p>
        ) : filtered.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-500">{t.noData}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Member</th>
                  <th className="px-4 py-3 font-medium">Contact &amp; Location</th>
                  <th className="px-4 py-3 text-right font-medium">Expected Due</th>
                  <th className="px-4 py-3 font-medium">Login &amp; Roles</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((m) => {
                  const rowIsSuperAdmin = m.roles.includes('super_admin');
                  const isSelfSuperAdmin =
                    rowIsSuperAdmin && isSuperAdminRole(user.roles) && user.memberId === m.id;
                  const canModifyRow = !rowIsSuperAdmin || isSelfSuperAdmin;
                  return (
                  <tr key={m.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        {m.userAccount?.avatarUrl ? (
                          <img
                            src={m.userAccount.avatarUrl}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="h-8 w-8 shrink-0 rounded-full border border-slate-200 object-cover dark:border-slate-700"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            {getMemberInitials(m.fullNameEn)}
                          </span>
                        )}
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => void openDetailsModal(m)}
                            className="text-left font-medium text-emerald-900 hover:underline dark:text-emerald-400"
                          >
                            {m.fullNameEn}
                          </button>
                          {m.fullNameTa && (
                            <div className="text-[11px] text-slate-500">{m.fullNameTa}</div>
                          )}
                          <div className="font-mono text-[11px] text-slate-400">
                            {m.memberNumber}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                      <div>{m.phoneNumber || m.email || '—'}</div>
                      <div className="text-[11px] text-slate-400">
                        {(lang === 'ta'
                          ? [m.streetTa || m.streetEn, m.locationTa || m.locationEn]
                          : [m.streetEn, m.locationEn]
                        )
                          .filter(Boolean)
                          .join(', ') || '—'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {!m.roles.includes('member') ? (
                        <div className="text-[11px] text-slate-400">
                          — · {lang === 'ta' ? 'உறுப்பினர் அல்ல' : 'Non-member'}
                        </div>
                      ) : m.contributionFrequency === 'non_contributor' ? (
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          — · {t.freqNonContributor}
                        </div>
                      ) : (
                        <>
                          <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                            {formatMoney(
                              m.expectedContributionAmount,
                              m.expectedContributionCurrency
                            )}
                          </div>
                          <div className="text-[11px] capitalize text-slate-400">
                            {m.contributionFrequency === 'yearly' ? t.freqYearly : t.freqMonthly}
                          </div>
                        </>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono text-[11px] text-slate-800 dark:text-slate-200">
                        {m.userAccount ? `@${m.userAccount.username}` : 'No login account'}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {m.roles
                          .map((r) => t.roles[r as keyof typeof t.roles] || r)
                          .join(' · ') || 'None'}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <MemberStatusBadge status={m.status} lang={lang} />
                        {m.userAccount?.status === 'disabled' && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700 whitespace-nowrap dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                            {lang === 'ta' ? 'உள்நுழைவு முடக்கப்பட்டது' : 'Login Disabled'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {!canModifyRow ? (
                        <span
                          data-testid={`protected-super-admin-${m.memberNumber}`}
                          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400"
                        >
                          <Lock className="h-3.5 w-3.5 shrink-0" />
                          <span>{t.protectedSuperAdminLabel}</span>
                        </span>
                      ) : (
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {canEditMembers && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(m)}
                              title={t.edit}
                              aria-label={t.edit}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            {!rowIsSuperAdmin && (
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(m)}
                                title={m.status === 'active' ? 'Deactivate' : 'Reactivate'}
                                aria-label={m.status === 'active' ? 'Deactivate' : 'Reactivate'}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                              >
                                {m.status === 'active' ? (
                                  <UserX className="h-3.5 w-3.5" />
                                ) : (
                                  <UserCheck className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                          </>
                        )}
                        {canAdminMembers && (
                          <button
                            type="button"
                            onClick={() => openAccessModal(m)}
                            title="Login & Roles"
                            aria-label="Login & Roles"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-slate-900 text-white hover:bg-slate-800 dark:bg-emerald-800 dark:hover:bg-emerald-700"
                          >
                            <Shield className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Member Modal */}
      {showMemberModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleSaveMember}
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              {editingMember ? `Edit Member ${editingMember.memberNumber}` : 'Create New Member'}
            </h3>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Full Name (English) *
                </label>
                <input
                  type="text"
                  required
                  value={mNameEn}
                  onChange={(e) => setMNameEn(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Full Name (Tamil)
                </label>
                <input
                  type="text"
                  value={mNameTa}
                  onChange={(e) => setMNameTa(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Phone Number
                </label>
                <input
                  type="text"
                  value={mPhone}
                  onChange={(e) => setMPhone(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Email (for Google Sign-In &amp; Recovery)
                </label>
                <input
                  type="email"
                  value={mEmail}
                  onChange={(e) => setMEmail(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.villageLabel} *
                </label>
                <select
                  value={mVillageMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as 'default' | 'other';
                    setMVillageMode(nextMode);
                    if (nextMode === 'default') {
                      setMLoc(DEFAULT_VILLAGE_EN);
                      setMLocTa(DEFAULT_VILLAGE_TA);
                      const matchedStreet = streetOptions.find(
                        (s) => s.nameEn.toLowerCase() === mStreet.trim().toLowerCase()
                      );
                      if (matchedStreet) {
                        setMStreet(matchedStreet.nameEn);
                        setMStreetTa(matchedStreet.nameTa);
                      } else {
                        setMStreet('');
                        setMStreetTa('');
                      }
                    } else {
                      if (isDefaultVillageName(mLoc)) {
                        setMLoc('');
                        setMLocTa('');
                      }
                    }
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="default">{t.defaultVillageLabel}</option>
                  <option value="other">{t.otherOption}</option>
                </select>
              </div>
              {mVillageMode === 'other' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {t.customVillageEn} *
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      value={mLoc}
                      onChange={(e) => setMLoc(e.target.value)}
                      placeholder="e.g. Dubai, Abu Dhabi, Chennai"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {t.customVillageTa}
                    </label>
                    <input
                      type="text"
                      maxLength={120}
                      value={mLocTa}
                      onChange={(e) => setMLocTa(e.target.value)}
                      placeholder="எ.கா. துபாய் / சென்னை"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.streetLabel}
                </label>
                {mVillageMode === 'default' ? (
                  <>
                    <select
                      value={mStreet}
                      onChange={(e) => {
                        const val = e.target.value;
                        const matched = streetOptions.find((s) => s.nameEn === val);
                        setMStreet(val);
                        setMStreetTa(matched?.nameTa || '');
                      }}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="">{t.selectStreet}</option>
                      {streetOptions.map((s) => (
                        <option key={s.id} value={s.nameEn}>
                          {lang === 'ta' ? `${s.nameTa} (${s.nameEn})` : `${s.nameEn} (${s.nameTa})`}
                        </option>
                      ))}
                      {mStreet &&
                        !streetOptions.some(
                          (s) => s.nameEn.toLowerCase() === mStreet.trim().toLowerCase()
                        ) && <option value={mStreet}>{mStreet}</option>}
                    </select>
                    {streetOptions.length === 0 && (
                      <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                        {t.noStreetsHint}
                      </p>
                    )}
                  </>
                ) : (
                  <input
                    type="text"
                    maxLength={120}
                    value={mStreet}
                    onChange={(e) => {
                      setMStreet(e.target.value);
                      setMStreetTa('');
                    }}
                    placeholder={lang === 'ta' ? 'தெரு / பகுதி பெயர்' : 'Enter street / area'}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Contribution Frequency
                </label>
                <select
                  value={mFreq}
                  onChange={(e) => {
                    const nextFreq = e.target.value as 'monthly' | 'yearly' | 'non_contributor';
                    setMFreq(nextFreq);
                    if (nextFreq === 'non_contributor') {
                      setMAmt('0');
                    } else if (!Number(mAmt)) {
                      setMAmt(mCur === 'AED' ? '25' : '500');
                    }
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="monthly">{t.freqMonthly}</option>
                  <option value="yearly">{t.freqYearly}</option>
                  <option value="non_contributor">{t.freqNonContributor}</option>
                </select>
              </div>
              {mFreq !== 'non_contributor' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Expected Currency
                    </label>
                    <select
                      value={mCur}
                      onChange={(e) => {
                        const nextCur = e.target.value as 'INR' | 'AED';
                        setMCur(nextCur);
                        setMAmt(nextCur === 'AED' ? '25' : '500');
                      }}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="INR">INR</option>
                      <option value="AED">AED</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Expected Contribution Amount
                    </label>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      value={mAmt}
                      onChange={(e) => setMAmt(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </>
              )}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowMemberModal(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={savingMember}
                className="rounded-lg bg-emerald-800 px-5 py-2 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-60"
              >
                {savingMember ? t.loading : t.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Login & Multi-Role Modal (Admin Only) */}
      {accessTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleSaveAccess}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-emerald-800 dark:text-emerald-400" />
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Login &amp; Roles · {accessTarget.fullNameEn}
              </h3>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Assigned Username *
                </label>
                <input
                  type="text"
                  required
                  value={accUsername}
                  onChange={(e) => setAccUsername(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Google / Recovery Email
                </label>
                <input
                  type="email"
                  value={accRecoveryEmail}
                  onChange={(e) => setAccRecoveryEmail(e.target.value)}
                  placeholder="Optional for Google Sign-In auto-link"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {accessTarget.userAccount?.hasPassword
                    ? 'Reset Password (leave blank to keep current)'
                    : 'Assign Password (min 8 chars)'}
                </label>
                <input
                  type="password"
                  minLength={8}
                  value={accPassword}
                  onChange={(e) => setAccPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Account Status
                </label>
                <select
                  value={accStatus}
                  disabled={accessTarget.roles.includes('super_admin')}
                  onChange={(e) => setAccStatus(e.target.value as 'active' | 'disabled')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="active">Active</option>
                  {!accessTarget.roles.includes('super_admin') && (
                    <option value="disabled">Disabled</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Assigned Roles (Multiple Allowed)
                </label>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {ALL_ROLE_CODES.map((roleCode) => {
                    const checked = selectedRoles.includes(roleCode);
                    return (
                      <label
                        key={roleCode}
                        className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedRoles([...selectedRoles, roleCode]);
                            } else {
                              setSelectedRoles(selectedRoles.filter((r) => r !== roleCode));
                            }
                          }}
                          className="h-3.5 w-3.5 accent-emerald-800"
                        />
                        <span>{t.roles[roleCode]}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
              {accessTarget.userAccount && accStatus === 'active' && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Assisted Recovery
                    </span>
                    <button
                      type="button"
                      onClick={handleIssueResetToken}
                      disabled={issuingResetToken}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {issuingResetToken ? t.loading : t.issueResetToken}
                    </button>
                  </div>
                  {issuedResetToken && (
                    <div className="mt-2 rounded-md border border-emerald-200 bg-emerald-50 p-2 text-[11px] text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                      <div>
                        Token for <span className="font-mono font-semibold">{issuedResetToken.username}</span>:
                      </div>
                      <div className="mt-1 break-all font-mono text-xs font-bold select-all">
                        {issuedResetToken.resetToken}
                      </div>
                      <div className="mt-0.5 text-[10px] opacity-80">
                        Expires {new Date(issuedResetToken.expiresAt).toLocaleTimeString()}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAccessTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={savingAccess}
                className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-60"
              >
                {savingAccess ? t.loading : t.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Member / User Details Modal */}
      {detailsMember && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          onClick={() => setDetailsMember(null)}
          role="dialog"
          aria-modal="true"
          aria-label={t.userDetailsTitle}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
              <div className="flex min-w-0 items-center gap-3.5">
                {(() => {
                  const detailAvatarUrl =
                    detailsData?.userAccount?.avatarUrl ?? detailsMember.userAccount?.avatarUrl;
                  if (detailAvatarUrl && !brokenDetailAvatar) {
                    return (
                      <img
                        data-testid="member-details-avatar"
                        src={detailAvatarUrl}
                        alt={detailsMember.fullNameEn}
                        referrerPolicy="no-referrer"
                        onError={() => setBrokenDetailAvatar(true)}
                        className="h-12 w-12 shrink-0 rounded-full border border-slate-200 object-cover dark:border-slate-700"
                      />
                    );
                  }
                  return (
                    <span
                      data-testid="member-details-avatar-fallback"
                      aria-hidden="true"
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-800 text-sm font-bold text-white dark:bg-emerald-700"
                    >
                      {getMemberInitials(detailsMember.fullNameEn)}
                    </span>
                  );
                })()}
                <div className="min-w-0">
                  <h3 className="truncate text-base font-semibold text-slate-900 dark:text-white">
                    {detailsMember.fullNameEn}
                    {detailsMember.fullNameTa ? ` (${detailsMember.fullNameTa})` : ''}
                  </h3>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-xs text-slate-500">
                    <span>{detailsMember.memberNumber}</span>
                    <span>·</span>
                    <MemberStatusBadge status={detailsMember.status} lang={lang} />
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {canEditMembers &&
                  (!detailsMember.roles.includes('super_admin') ||
                    (isSuperAdminRole(user.roles) && user.memberId === detailsMember.id)) && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailsMember;
                      setDetailsMember(null);
                      openEditModal(target);
                    }}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {t.edit}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailsMember(null)}
                  aria-label={t.close}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6 text-xs">
              {detailsLoading ? (
                <p className="py-8 text-center text-slate-500">{t.loading}</p>
              ) : detailsError ? (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                  {detailsError}
                </div>
              ) : (
                detailsData && (
                  <>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Contact &amp; Location
                        </div>
                        <dl className="mt-2.5 space-y-1.5">
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">{t.phoneNumber}</dt>
                            <dd className="font-mono text-slate-900 dark:text-white">
                              {detailsData.member.phoneNumber || '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">Email</dt>
                            <dd className="truncate font-mono text-slate-900 dark:text-white">
                              {detailsData.member.email || '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">{t.streetLabel}</dt>
                            <dd className="text-right text-slate-900 dark:text-white">
                              {(lang === 'ta'
                                ? detailsData.member.streetTa || detailsData.member.streetEn
                                : detailsData.member.streetEn) || '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">{t.villageLabel}</dt>
                            <dd className="text-right text-slate-900 dark:text-white">
                              {(lang === 'ta'
                                ? detailsData.member.locationTa || detailsData.member.locationEn
                                : detailsData.member.locationEn) || '—'}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Login &amp; Roles
                        </div>
                        <dl className="mt-2.5 space-y-1.5">
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">{t.username}</dt>
                            <dd className="font-mono text-slate-900 dark:text-white">
                              {detailsData.userAccount
                                ? `@${detailsData.userAccount.username}`
                                : 'No login account'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">Account Status</dt>
                            <dd className="capitalize text-slate-900 dark:text-white">
                              {detailsData.userAccount?.status || '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">Auth Methods</dt>
                            <dd className="text-right text-slate-900 dark:text-white">
                              {detailsData.userAccount
                                ? [
                                    detailsData.userAccount.hasGoogleLink ? 'Google SSO' : null,
                                    detailsData.userAccount.hasPassword ? 'Password' : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ') || 'Unclaimed'
                                : '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">Last Login</dt>
                            <dd className="font-mono tabular-nums text-slate-900 dark:text-white">
                              {detailsData.userAccount?.lastLoginAt
                                ? new Date(detailsData.userAccount.lastLoginAt).toLocaleString()
                                : 'Never'}
                            </dd>
                          </div>
                          <div className="pt-1">
                            <dt className="text-slate-500">Roles</dt>
                            <dd className="mt-1 font-medium text-slate-900 dark:text-white">
                              {detailsData.roleDetails
                                .map((r) =>
                                  lang === 'ta' ? r.displayNameTa : r.displayNameEn
                                )
                                .join(' · ') || 'None'}
                            </dd>
                          </div>
                        </dl>
                      </div>
                    </div>

                    {!detailsData.hasMemberRole ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                        {t.memberRoleRequiredForDues}
                      </div>
                    ) : detailsData.isNonContributor ||
                      detailsData.member.contributionFrequency === 'non_contributor' ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                        {t.nonContributorNotice}
                      </div>
                    ) : (
                      detailsData.contributionSummary && (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                              <div className="text-[11px] text-slate-500">
                                {t.expectedContribution}
                              </div>
                              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                                {formatMoney(
                                  detailsData.member.expectedContributionAmount,
                                  detailsData.member.expectedContributionCurrency
                                )}
                              </div>
                              <div className="text-[11px] capitalize text-slate-400">
                                {detailsData.member.contributionFrequency}
                              </div>
                            </div>
                            <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                              <div className="text-[11px] text-slate-500">{t.paidCountLabel}</div>
                              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-emerald-800 dark:text-emerald-400">
                                {detailsData.contributionSummary.paidCount} ·{' '}
                                {formatMoney(detailsData.contributionSummary.paidInrTotal, 'INR')}
                              </div>
                              {Number(detailsData.contributionSummary.paidAedTotal) > 0 && (
                                <div className="font-mono text-[11px] tabular-nums text-slate-500">
                                  {formatMoney(detailsData.contributionSummary.paidAedTotal, 'AED')}
                                </div>
                              )}
                            </div>
                            <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                              <div className="text-[11px] text-slate-500">
                                {t.unpaidCountLabel}
                              </div>
                              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-amber-800 dark:text-amber-400">
                                {detailsData.contributionSummary.unpaidCount} ·{' '}
                                {formatMoney(
                                  detailsData.contributionSummary.unpaidInrTotal,
                                  'INR'
                                )}
                              </div>
                              {Number(detailsData.contributionSummary.unpaidAedTotal) > 0 && (
                                <div className="font-mono text-[11px] tabular-nums text-slate-500">
                                  {formatMoney(
                                    detailsData.contributionSummary.unpaidAedTotal,
                                    'AED'
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="rounded-xl border border-slate-200 dark:border-slate-800">
                            <div className="border-b border-slate-200 px-4 py-2.5 font-semibold text-slate-900 dark:border-slate-800 dark:text-white">
                              Dues &amp; Status ({detailsData.contributionSummary.dues.length})
                            </div>
                            {detailsData.contributionSummary.dues.length === 0 ? (
                              <p className="px-4 py-4 text-center text-slate-500">{t.noData}</p>
                            ) : (
                              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                                {detailsData.contributionSummary.dues.slice(0, 8).map((d) => (
                                  <div
                                    key={d.id}
                                    className="flex items-center justify-between px-4 py-2.5"
                                  >
                                    <span className="font-mono text-slate-700 dark:text-slate-300">
                                      {d.periodStart} → {d.periodEnd}
                                    </span>
                                    <div className="flex items-center gap-3">
                                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                                        {formatMoney(d.dueAmount, d.currencyCode)}
                                      </span>
                                      <StatusText status={d.status} lang={lang} />
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          <div className="rounded-xl border border-slate-200 dark:border-slate-800">
                            <div className="border-b border-slate-200 px-4 py-2.5 font-semibold text-slate-900 dark:border-slate-800 dark:text-white">
                              {t.recentPaymentsLabel} (
                              {detailsData.contributionSummary.recentPayments.length})
                            </div>
                            {detailsData.contributionSummary.recentPayments.length === 0 ? (
                              <p className="px-4 py-4 text-center text-slate-500">{t.noData}</p>
                            ) : (
                              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                                {detailsData.contributionSummary.recentPayments.map((p) => (
                                  <div
                                    key={p.id}
                                    className="flex items-center justify-between px-4 py-2.5"
                                  >
                                    <div>
                                      <span className="font-mono text-slate-900 dark:text-white">
                                        {p.transactionReference}
                                      </span>
                                      <span className="ml-2 text-slate-500">
                                        {p.paymentDate} · {p.paymentMethod}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-3">
                                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                                        {formatMoney(p.amount, p.currencyCode)}
                                      </span>
                                      <StatusText status={p.status} lang={lang} />
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    )}
                  </>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
