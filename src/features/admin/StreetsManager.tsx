import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, MapPin, Pencil, Power, Trash2, XCircle } from 'lucide-react';
import { apiFetch } from '../../shared/api/client';
import { SsoRequiredBanner } from '../../shared/components/SsoRequiredBanner';
import type { Language } from '../../shared/i18n/translations';
import { translations } from '../../shared/i18n/translations';
import type { StreetOption } from '../../shared/location';
import type { UserSession } from '../dashboard/DashboardView';

export const StreetsManager: React.FC<{
  user: UserSession;
  lang: Language;
  onStreetsChanged?: () => void;
}> = ({ user, lang, onStreetsChanged }) => {
  const t = translations[lang];
  const isSso = user.authMethod === 'sso';

  const [streets, setStreets] = useState<StreetOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [formEn, setFormEn] = useState('');
  const [formTa, setFormTa] = useState('');
  const [formStatus, setFormStatus] = useState<'active' | 'inactive'>('active');
  const [saving, setSaving] = useState(false);

  const loadStreets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ streets: StreetOption[] }>('/api/admin/streets');
      setStreets(res.streets || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load streets.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStreets();
  }, [loadStreets]);

  const resetForm = () => {
    setEditingId(null);
    setFormEn('');
    setFormTa('');
    setFormStatus('active');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (editingId) {
        await apiFetch(`/api/admin/streets/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            nameEn: formEn,
            nameTa: formTa,
            status: formStatus,
          }),
        });
        setNotice(lang === 'ta' ? 'தெரு விவரம் புதுப்பிக்கப்பட்டது.' : 'Street updated.');
      } else {
        await apiFetch('/api/admin/streets', {
          method: 'POST',
          body: JSON.stringify({
            nameEn: formEn,
            nameTa: formTa,
            status: formStatus,
          }),
        });
        setNotice(lang === 'ta' ? 'புதிய தெரு சேர்க்கப்பட்டது.' : 'Street added.');
      }
      resetForm();
      await loadStreets();
      onStreetsChanged?.();
    } catch (err: any) {
      setError(err.message || 'Failed to save street.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (item: StreetOption) => {
    setError(null);
    setNotice(null);
    const nextStatus = item.status === 'active' ? 'inactive' : 'active';
    try {
      await apiFetch(`/api/admin/streets/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadStreets();
      onStreetsChanged?.();
    } catch (err: any) {
      setError(err.message || 'Failed to update street status.');
    }
  };

  const handleDelete = async (item: StreetOption) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/admin/streets/${item.id}`, { method: 'DELETE' });
      if (editingId === item.id) resetForm();
      setNotice(lang === 'ta' ? 'தெரு நீக்கப்பட்டது.' : 'Street removed.');
      await loadStreets();
      onStreetsChanged?.();
    } catch (err: any) {
      setError(err.message || 'Failed to delete street.');
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <MapPin className="h-4 w-4 text-emerald-800 dark:text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {t.manageStreets} · {t.defaultVillageLabel}
          </h2>
        </div>
      </div>

      {!isSso && (
        <div className="px-5 pt-4">
          <SsoRequiredBanner lang={lang} />
        </div>
      )}

      {notice && (
        <div className="mx-5 mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      )}
      {error && (
        <div className="mx-5 mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      <form
        onSubmit={handleSave}
        className="mt-2 grid grid-cols-1 gap-3 border-b border-slate-200 bg-slate-50/70 px-5 py-4 sm:grid-cols-12 sm:items-end dark:border-slate-800 dark:bg-slate-950/50"
      >
        <div className="sm:col-span-4">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            {t.streetNameEn} *
          </label>
          <input
            type="text"
            required
            maxLength={120}
            value={formEn}
            onChange={(e) => setFormEn(e.target.value)}
            placeholder="e.g. East Street"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
        <div className="sm:col-span-4">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            {t.streetNameTa} *
          </label>
          <input
            type="text"
            required
            maxLength={120}
            value={formTa}
            onChange={(e) => setFormTa(e.target.value)}
            placeholder="எ.கா. கீழத் தெரு"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            {t.reasonStatus}
          </label>
          <select
            value={formStatus}
            onChange={(e) => setFormStatus(e.target.value as 'active' | 'inactive')}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="active">{t.statusActive}</option>
            <option value="inactive">{t.statusInactive}</option>
          </select>
        </div>
        <div className="flex items-center gap-2 sm:col-span-2">
          <button
            type="submit"
            disabled={saving || !isSso}
            className="inline-flex min-h-[38px] flex-1 items-center justify-center rounded-lg bg-emerald-800 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-60 whitespace-nowrap"
          >
            {saving ? t.loading : editingId ? t.save : t.addStreet}
          </button>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex min-h-[38px] items-center justify-center rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {t.cancel}
            </button>
          )}
        </div>
      </form>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
            <tr>
              <th className="px-5 py-3 font-medium">English (EN)</th>
              <th className="px-5 py-3 font-medium">Tamil (தமிழ் / TA)</th>
              <th className="px-5 py-3 font-medium">{t.reasonStatus}</th>
              <th className="px-5 py-3 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {loading ? (
              <tr>
                <td colSpan={4} className="px-5 py-6 text-center text-slate-500">
                  {t.loading}
                </td>
              </tr>
            ) : streets.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-5 py-6 text-center text-slate-500">
                  {t.noData}
                </td>
              </tr>
            ) : (
              streets.map((s) => {
                const isActive = s.status === 'active';
                return (
                  <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-white">
                      {s.nameEn}
                    </td>
                    <td className="px-5 py-3 text-slate-700 dark:text-slate-300">{s.nameTa}</td>
                    <td className="px-5 py-3">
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
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!isSso}
                          onClick={() => {
                            setEditingId(s.id);
                            setFormEn(s.nameEn);
                            setFormTa(s.nameTa);
                            setFormStatus(s.status);
                          }}
                          title={t.edit}
                          aria-label={t.edit}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!isSso}
                          onClick={() => handleToggleStatus(s)}
                          title={isActive ? 'Deactivate' : 'Activate'}
                          aria-label={isActive ? 'Deactivate' : 'Activate'}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <Power className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!isSso}
                          onClick={() => handleDelete(s)}
                          title={t.deleteLabel}
                          aria-label={t.deleteLabel}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-40 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
