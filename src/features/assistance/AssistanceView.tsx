import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Banknote,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  Filter,
  ListChecks,
  MessageSquareText,
  Mic,
  Pencil,
  Plus,
  Power,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Upload,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import {
  apiFetch,
  fetchAuthorizedAttachmentBlob,
  fileToBase64Attachment,
} from '../../shared/api/client';
import { AttachmentPreviewModal } from '../../shared/components/AttachmentPreviewModal';
import { SsoRequiredBanner } from '../../shared/components/SsoRequiredBanner';
import { StatusText, formatMoney } from '../../shared/components/StatusText';
import type { Language } from '../../shared/i18n/translations';
import { translations } from '../../shared/i18n/translations';
import { hasAdminRole } from '../../shared/roles';
import type { UserSession } from '../dashboard/DashboardView';
import { VoiceRecorderField, type VoiceAttachmentPayload } from './VoiceRecorderField';

interface AssistanceReason {
  id: string;
  nameEn: string;
  nameTa: string;
  status: 'active' | 'inactive';
}

interface AssistanceItem {
  id: string;
  requestNumber: string;
  publicRequesterName: string | null;
  publicRequesterPhone?: string | null;
  beneficiaryNameEn: string;
  beneficiaryNameTa: string | null;
  familyNameEn: string | null;
  streetEn: string | null;
  requestedAmount: string;
  currencyCode: 'INR' | 'AED';
  reasonId?: string | null;
  reasonNameEn?: string | null;
  reasonNameTa?: string | null;
  reason: string;
  requestType: 'normal' | 'emergency';
  status: string;
  payoutAmount: string | null;
  payoutCurrencyCode: string | null;
  payoutReference: string | null;
  createdAt: string;
  round: {
    id: string;
    eligibleCommitteeCount: number;
    requiredApprovals: number;
    approvalsCount: number;
    rejectionsCount: number;
    isEligibleVoter: boolean;
    hasVoted: boolean;
    votes: Array<{
      id: string;
      memberNameEn: string;
      memberNameTa: string | null;
      memberAvatarUrl?: string | null;
      decision: string;
      comments: string | null;
      voiceAttachmentId: string | null;
      voiceFileName: string | null;
      voiceMimeType: string | null;
      canDeleteVoice?: boolean;
      decidedAt: string;
    }>;
  } | null;
  attachments: Array<{
    id: string;
    entityType?: string;
    fileName: string;
    mimeType?: string;
    canDelete?: boolean;
  }>;
}

interface AttachmentPayload {
  fileName: string;
  mimeType: string;
  fileDataBase64: string;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const VoiceNotePlayer: React.FC<{
  attachmentId: string;
  fileName?: string | null;
  label: string;
}> = ({ attachmentId, fileName, label }) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let localUrl: string | null = null;
    fetchAuthorizedAttachmentBlob(attachmentId)
      .then((res) => {
        if (!active) {
          URL.revokeObjectURL(res.blobUrl);
          return;
        }
        localUrl = res.blobUrl;
        setBlobUrl(res.blobUrl);
        setFailed(false);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (localUrl) {
        URL.revokeObjectURL(localUrl);
      }
    };
  }, [attachmentId]);

  if (failed) {
    return (
      <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
        <Volume2 className="h-3.5 w-3.5" />
        <span>{fileName || label}</span>
      </div>
    );
  }

  if (!blobUrl) {
    return (
      <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
        <Volume2 className="h-3.5 w-3.5" />
        <span>{label}...</span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <audio
        controls
        preload="metadata"
        src={blobUrl}
        aria-label={fileName || label}
        className="h-9 w-full max-w-xs"
      />
    </div>
  );
};

function getVoterInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'CM';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const AssistanceView: React.FC<{
  user: UserSession;
  lang: Language;
}> = ({ user, lang }) => {
  const t = translations[lang];
  const isSso = user.authMethod === 'sso';
  const isAdmin = hasAdminRole(user.roles);
  const canEditRequests = isAdmin || user.roles.includes('committee_member');
  const canSearchAssistance =
    isAdmin || user.roles.some((r) => ['committee_member', 'treasurer', 'auditor'].includes(r));
  const isPrivileged = user.roles.some((r) => r !== 'member');
  const canManageReasons = isAdmin && isSso;
  const canExecutePayout = (user.roles.includes('treasurer') || isAdmin) && isSso;
  const [requests, setRequests] = useState<AssistanceItem[]>([]);
  const [activeReasons, setActiveReasons] = useState<AssistanceReason[]>([]);
  const [adminReasons, setAdminReasons] = useState<AssistanceReason[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Search, Filter & Pagination state (Committee & Admin / Privileged)
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [pageSize, setPageSize] = useState<'5' | '10' | 'all'>('5');
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  // Lazy-loaded recordings toggle & inline voice delete state
  const [expandedRecordingsById, setExpandedRecordingsById] = useState<Record<string, boolean>>({});
  const [confirmDeleteVoiceId, setConfirmDeleteVoiceId] = useState<string | null>(null);
  const [deletingVoiceId, setDeletingVoiceId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Admin Reason Management state
  const [showManageReasons, setShowManageReasons] = useState(false);
  const [editingReasonId, setEditingReasonId] = useState<string | null>(null);
  const [reasonFormEn, setReasonFormEn] = useState('');
  const [reasonFormTa, setReasonFormTa] = useState('');
  const [reasonFormStatus, setReasonFormStatus] = useState<'active' | 'inactive'>('active');
  const [savingReason, setSavingReason] = useState(false);

  // Create form
  const [showCreate, setShowCreate] = useState(false);
  const [benNameEn, setBenNameEn] = useState('');
  const [benNameTa, setBenNameTa] = useState('');
  const [familyNameEn, setFamilyNameEn] = useState('');
  const [streetEn, setStreetEn] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'INR' | 'AED'>('INR');
  const [requestType, setRequestType] = useState<'normal' | 'emergency'>('normal');
  const [reasonId, setReasonId] = useState('');
  const [reason, setReason] = useState('');
  const [attachment, setAttachment] = useState<{
    fileName: string;
    mimeType: string;
    fileDataBase64: string;
  } | null>(null);
  const [createVoice, setCreateVoice] = useState<VoiceAttachmentPayload | null>(null);
  const [createVoiceRecording, setCreateVoiceRecording] = useState(false);
  const [creating, setCreating] = useState(false);

  // Payout confirmation modal
  const [payoutTarget, setPayoutTarget] = useState<AssistanceItem | null>(null);
  const [payoutAmount, setPayoutAmount] = useState('');
  const [payoutCurrency, setPayoutCurrency] = useState<'INR' | 'AED'>('INR');
  const [payoutAccountCode, setPayoutAccountCode] = useState('1010');
  const [payoutRef, setPayoutRef] = useState('');
  const [payoutOverrideReason, setPayoutOverrideReason] = useState('');
  const [payoutAttachment, setPayoutAttachment] = useState<AttachmentPayload | null>(null);
  const [payoutModalError, setPayoutModalError] = useState<string | null>(null);
  const [payoutBusy, setPayoutBusy] = useState(false);

  // Admin / Committee Edit Assistance Request modal
  const [editTarget, setEditTarget] = useState<AssistanceItem | null>(null);
  const [editBenEn, setEditBenEn] = useState('');
  const [editBenTa, setEditBenTa] = useState('');
  const [editFamilyEn, setEditFamilyEn] = useState('');
  const [editStreetEn, setEditStreetEn] = useState('');
  const [editReqName, setEditReqName] = useState('');
  const [editReqPhone, setEditReqPhone] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [editCurrency, setEditCurrency] = useState<'INR' | 'AED'>('INR');
  const [editType, setEditType] = useState<'normal' | 'emergency'>('normal');
  const [editReasonId, setEditReasonId] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editVoice, setEditVoice] = useState<VoiceAttachmentPayload | null>(null);
  const [editVoiceRecording, setEditVoiceRecording] = useState(false);
  const [removeEditVoiceIds, setRemoveEditVoiceIds] = useState<string[]>([]);
  const [editBusy, setEditBusy] = useState(false);

  // Vote comment / voice modal
  const [voteTarget, setVoteTarget] = useState<{
    item: AssistanceItem;
    decision: 'approved' | 'rejected';
  } | null>(null);
  const [voteMode, setVoteMode] = useState<'text' | 'voice'>('text');
  const [voteComment, setVoteComment] = useState('');
  const [voteVoice, setVoteVoice] = useState<AttachmentPayload | null>(null);
  const [voicePreviewUrl, setVoicePreviewUrl] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voteBusy, setVoteBusy] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordChunksRef = useRef<BlobPart[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const voicePreviewUrlRef = useRef<string | null>(null);

  const [previewAtt, setPreviewAtt] = useState<{ id: string; fileName: string } | null>(null);
  const [pollDetailsItem, setPollDetailsItem] = useState<AssistanceItem | null>(null);

  const stopRecorderStreams = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore already stopped recorder
      }
    }
    mediaRecorderRef.current = null;
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setRecording(false);
  }, []);

  const clearVoiceRecording = useCallback(() => {
    stopRecorderStreams();
    if (voicePreviewUrlRef.current) {
      URL.revokeObjectURL(voicePreviewUrlRef.current);
      voicePreviewUrlRef.current = null;
    }
    setVoicePreviewUrl(null);
    setVoteVoice(null);
    setRecordSeconds(0);
    setVoiceError(null);
  }, [stopRecorderStreams]);

  useEffect(() => {
    return () => {
      clearVoiceRecording();
    };
  }, [clearVoiceRecording]);

  const loadReasons = useCallback(async () => {
    try {
      const pubRes = await apiFetch<{ reasons: AssistanceReason[] }>('/api/public/assistance-reasons', {
        skipAuth: true,
      });
      setActiveReasons(pubRes.reasons || []);
      if (isAdmin) {
        const adminRes = await apiFetch<{ reasons: AssistanceReason[] }>('/api/assistance-reasons');
        setAdminReasons(adminRes.reasons || []);
      }
    } catch {
      // Handled gracefully if unavailable
    }
  }, [isAdmin]);

  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (canSearchAssistance) {
        if (debouncedSearch) params.set('q', debouncedSearch);
        if (statusFilter) params.set('status', statusFilter);
        if (typeFilter) params.set('requestType', typeFilter);
        params.set('pageSize', pageSize);
        params.set('page', String(page));
      }
      const query = params.toString();
      const res = await apiFetch<{
        requests: AssistanceItem[];
        totalCount?: number;
        page?: number;
        totalPages?: number;
      }>(`/api/assistance${query ? `?${query}` : ''}`);
      if (seq !== loadSeqRef.current) return;
      setRequests(res.requests || []);
      setTotalCount(res.totalCount ?? (res.requests?.length || 0));
      setTotalPages(res.totalPages ?? 1);
    } catch (err: any) {
      if (seq !== loadSeqRef.current) return;
      setError(err.message || 'Failed to load assistance requests.');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    canSearchAssistance,
    debouncedSearch,
    statusFilter,
    typeFilter,
    pageSize,
    page,
  ]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    loadReasons();
  }, [loadReasons]);

  const handleDeleteVoiceAttachment = async (attachmentId: string) => {
    setDeletingVoiceId(attachmentId);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/attachments/${attachmentId}/voice`, {
        method: 'DELETE',
      });
      setConfirmDeleteVoiceId(null);
      setNotice(t.voiceRecordingDeleted);
      window.dispatchEvent(new CustomEvent('vwcf:assistance-updated'));
      await load();
    } catch (err: any) {
      setError(err.message || 'Failed to delete voice recording.');
    } finally {
      setDeletingVoiceId(null);
    }
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setAttachment(null);
      return;
    }
    try {
      const encoded = await fileToBase64Attachment(file);
      setAttachment(encoded);
      setError(null);
    } catch (err: any) {
      setError(err.message);
      e.target.value = '';
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createVoiceRecording) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ request: { requestNumber: string } }>('/api/assistance', {
        method: 'POST',
        body: JSON.stringify({
          beneficiaryNameEn: benNameEn,
          beneficiaryNameTa: benNameTa,
          familyNameEn,
          streetEn,
          requestedAmount: Number(amount),
          currencyCode: currency,
          requestType: canEditRequests ? requestType : 'normal',
          reasonId,
          reason,
          attachment,
          voiceAttachment: canEditRequests ? createVoice || undefined : undefined,
        }),
      });
      setShowCreate(false);
      setBenNameEn('');
      setBenNameTa('');
      setFamilyNameEn('');
      setStreetEn('');
      setAmount('');
      setRequestType('normal');
      setReasonId('');
      setReason('');
      setAttachment(null);
      setCreateVoice(null);
      setNotice(`Assistance request ${res.request.requestNumber} created.`);
      window.dispatchEvent(new CustomEvent('vwcf:assistance-updated'));
      await load();
    } catch (err: any) {
      setError(err.message || 'Failed to submit assistance request.');
    } finally {
      setCreating(false);
    }
  };

  const resetReasonForm = () => {
    setEditingReasonId(null);
    setReasonFormEn('');
    setReasonFormTa('');
    setReasonFormStatus('active');
  };

  const handleSaveReason = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingReason(true);
    setError(null);
    setNotice(null);
    try {
      if (editingReasonId) {
        await apiFetch(`/api/assistance-reasons/${editingReasonId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            nameEn: reasonFormEn,
            nameTa: reasonFormTa,
            status: reasonFormStatus,
          }),
        });
        setNotice(`Assistance reason "${reasonFormEn}" updated.`);
      } else {
        await apiFetch('/api/assistance-reasons', {
          method: 'POST',
          body: JSON.stringify({
            nameEn: reasonFormEn,
            nameTa: reasonFormTa,
            status: reasonFormStatus,
          }),
        });
        setNotice(`Assistance reason "${reasonFormEn}" added.`);
      }
      resetReasonForm();
      await loadReasons();
    } catch (err: any) {
      setError(err.message || 'Failed to save assistance reason.');
    } finally {
      setSavingReason(false);
    }
  };

  const handleToggleReasonStatus = async (item: AssistanceReason) => {
    setError(null);
    setNotice(null);
    const nextStatus = item.status === 'active' ? 'inactive' : 'active';
    try {
      await apiFetch(`/api/assistance-reasons/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice(`Reason "${item.nameEn}" marked ${nextStatus}.`);
      await loadReasons();
    } catch (err: any) {
      setError(err.message || 'Failed to update reason status.');
    }
  };

  const handleDeleteReason = async (item: AssistanceReason) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/assistance-reasons/${item.id}`, {
        method: 'DELETE',
      });
      if (editingReasonId === item.id) {
        resetReasonForm();
      }
      setNotice(`Reason "${item.nameEn}" deleted.`);
      await loadReasons();
    } catch (err: any) {
      setError(err.message || 'Failed to delete reason.');
    }
  };

  const startVoiceRecording = async () => {
    clearVoiceRecording();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceError(t.microphoneError);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const candidateTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/ogg',
        'audio/mp4',
      ];
      const chosenMime =
        candidateTypes.find((type) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(type)) ||
        '';
      const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      recordChunksRef.current = [];

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          recordChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        if (recordTimerRef.current !== null) {
          window.clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getTracks().forEach((track) => track.stop());
          mediaStreamRef.current = null;
        }
        setRecording(false);

        const rawMime = (recorder.mimeType || chosenMime || 'audio/webm').split(';')[0].trim().toLowerCase();
        const normalizedMime = rawMime || 'audio/webm';
        const extMap: Record<string, string> = {
          'audio/webm': 'webm',
          'audio/ogg': 'ogg',
          'audio/mp4': 'm4a',
          'audio/wav': 'wav',
          'audio/mpeg': 'mp3',
        };
        const ext = extMap[normalizedMime] || 'webm';
        const blob = new Blob(recordChunksRef.current, { type: normalizedMime });
        if (blob.size === 0) {
          setVoiceError('Empty audio recording captured. Please try again.');
          return;
        }
        if (blob.size > 2 * 1024 * 1024) {
          setVoiceError('Recorded audio exceeds 2 MB limit. Please keep it shorter.');
          return;
        }

        const reader = new FileReader();
        reader.onload = () => {
          const url = URL.createObjectURL(blob);
          voicePreviewUrlRef.current = url;
          setVoicePreviewUrl(url);
          setVoteVoice({
            fileName: `committee-voice-${Date.now()}.${ext}`,
            mimeType: normalizedMime,
            fileDataBase64: String(reader.result || ''),
          });
          setVoiceError(null);
        };
        reader.onerror = () => {
          setVoiceError('Failed to process audio recording.');
        };
        reader.readAsDataURL(blob);
      };

      recorder.start();
      setRecording(true);
      setRecordSeconds(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setVoiceError(t.microphoneError);
    }
  };

  const stopVoiceRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      stopRecorderStreams();
    }
  };

  const handleVoiceFileFallback = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const encoded = await fileToBase64Attachment(file);
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      const inferredMime =
        encoded.mimeType && encoded.mimeType !== 'application/octet-stream'
          ? encoded.mimeType.split(';')[0].trim().toLowerCase()
          : ext === 'm4a' || ext === 'mp4'
            ? 'audio/mp4'
            : ext === 'mp3'
              ? 'audio/mpeg'
              : ext === 'ogg'
                ? 'audio/ogg'
                : ext === 'wav'
                  ? 'audio/wav'
                  : 'audio/webm';
      clearVoiceRecording();
      const url = URL.createObjectURL(file);
      voicePreviewUrlRef.current = url;
      setVoicePreviewUrl(url);
      setVoteVoice({
        fileName: encoded.fileName,
        mimeType: inferredMime,
        fileDataBase64: encoded.fileDataBase64,
      });
      setVoiceError(null);
    } catch (err: any) {
      setVoiceError(err.message || 'Unable to attach audio file.');
      e.target.value = '';
    }
  };

  const handleVoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voteTarget || recording) return;
    if (voteTarget.decision === 'rejected') {
      if (voteMode === 'text' && !voteComment.trim()) {
        setError('Please enter a review comment when rejecting.');
        return;
      }
      if (voteMode === 'voice' && !voteVoice) {
        setVoiceError('Please record or attach a voice note when rejecting.');
        return;
      }
    }
    setVoteBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ status: string; approvedCount: number; requiredApprovals: number }>(
        `/api/assistance/${voteTarget.item.id}/vote`,
        {
          method: 'POST',
          body: JSON.stringify({
            decision: voteTarget.decision,
            comments: voteMode === 'text' ? voteComment.trim() || undefined : undefined,
            voiceAttachment: voteMode === 'voice' ? voteVoice || undefined : undefined,
          }),
        }
      );
      setNotice(
        `Vote recorded (${res.approvedCount}/${res.requiredApprovals} approvals). Current status: ${res.status}.`
      );
      setVoteTarget(null);
      setVoteComment('');
      clearVoiceRecording();
      window.dispatchEvent(new CustomEvent('vwcf:assistance-updated'));
      await load();
    } catch (err: any) {
      setError(err.message || 'Vote failed.');
    } finally {
      setVoteBusy(false);
    }
  };

  const handlePayoutFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setPayoutAttachment(null);
      return;
    }
    try {
      const encoded = await fileToBase64Attachment(file);
      setPayoutAttachment(encoded);
      setPayoutModalError(null);
    } catch (err: any) {
      setPayoutModalError(err.message || 'Unable to read attachment.');
      e.target.value = '';
    }
  };

  const handlePayoutConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutTarget) return;
    if (!payoutAttachment) {
      setPayoutModalError(t.payoutAttachmentMissingError);
      return;
    }
    setPayoutBusy(true);
    setPayoutModalError(null);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ transactionNumber: string }>(
        `/api/assistance/${payoutTarget.id}/payout`,
        {
          method: 'POST',
          body: JSON.stringify({
            payoutAmount: Number(payoutAmount),
            currencyCode: payoutCurrency,
            accountCode: payoutAccountCode,
            payoutReference: payoutRef,
            overrideReason: payoutOverrideReason,
            attachment: payoutAttachment,
            idempotencyKey: `payout-${payoutTarget.id}`,
          }),
        }
      );
      setNotice(`Assistance payout executed and posted (${res.transactionNumber}).`);
      setPayoutTarget(null);
      setPayoutRef('');
      setPayoutOverrideReason('');
      setPayoutAttachment(null);
      setPayoutModalError(null);
      window.dispatchEvent(new CustomEvent('vwcf:payout-updated'));
      await load();
    } catch (err: any) {
      setPayoutModalError(err.message || 'Payout failed.');
    } finally {
      setPayoutBusy(false);
    }
  };

  const openEditAssistanceModal = (item: AssistanceItem) => {
    setEditTarget(item);
    setEditBenEn(item.beneficiaryNameEn || '');
    setEditBenTa(item.beneficiaryNameTa || '');
    setEditFamilyEn(item.familyNameEn || '');
    setEditStreetEn(item.streetEn || '');
    setEditReqName(item.publicRequesterName || '');
    setEditReqPhone(item.publicRequesterPhone || '');
    setEditAmount(item.requestedAmount || '');
    setEditCurrency(item.currencyCode || 'INR');
    setEditType(item.requestType || 'normal');
    setEditReasonId(item.reasonId || '');
    setEditVoice(null);
    setRemoveEditVoiceIds([]);
    if (item.reasonId && item.reasonNameEn) {
      if (item.reason.startsWith(`${item.reasonNameEn} — `)) {
        setEditReason(item.reason.slice(item.reasonNameEn.length + 3));
      } else if (item.reason === item.reasonNameEn) {
        setEditReason('');
      } else {
        setEditReason(item.reason || '');
      }
    } else {
      setEditReason(item.reason || '');
    }
  };

  const handleEditAssistanceSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || editVoiceRecording) return;
    setEditBusy(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, any> = {
        beneficiaryNameEn: editBenEn,
        beneficiaryNameTa: editBenTa,
        familyNameEn: editFamilyEn,
        streetEn: editStreetEn,
        publicRequesterName: editReqName,
        publicRequesterPhone: editReqPhone,
        requestType: editType,
        reasonId: editReasonId,
        reason: editReason,
      };
      if (editVoice) {
        payload.voiceAttachment = editVoice;
      }
      if (removeEditVoiceIds.length > 0 && editTarget.status !== 'paid') {
        payload.removeVoiceAttachmentIds = removeEditVoiceIds;
      }
      if (editTarget.status !== 'paid') {
        payload.requestedAmount = Number(editAmount);
        payload.currencyCode = editCurrency;
      }
      await apiFetch(`/api/assistance/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setNotice(`Assistance request ${editTarget.requestNumber} updated.`);
      setEditTarget(null);
      setEditVoice(null);
      setRemoveEditVoiceIds([]);
      window.dispatchEvent(new CustomEvent('vwcf:assistance-updated'));
      await load();
    } catch (err: any) {
      setError(err.message || 'Failed to update assistance request.');
    } finally {
      setEditBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            {t.assistance}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canManageReasons && (
            <button
              type="button"
              onClick={() => setShowManageReasons((v) => !v)}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-lg border px-4 py-2 text-xs font-medium transition whitespace-nowrap ${
                showManageReasons
                  ? 'border-emerald-800 bg-emerald-50 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-300'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              <ListChecks className="h-4 w-4" />
              <span>{t.manageReasons}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white transition hover:bg-emerald-900 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>New Assistance Request</span>
          </button>
        </div>
      </div>

      {isPrivileged && !isSso && <SsoRequiredBanner lang={lang} />}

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

      {/* Search, Priority Filter & Pagination Toolbar (Committee, Admin, Treasurer, Auditor) */}
      {canSearchAssistance && (
        <div
          data-testid="assistance-filter-toolbar"
          className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
            <div className="flex items-center gap-2">
              <Filter className="h-3.5 w-3.5" />
              <span>{t.allStatusesPriorityFirst}</span>
            </div>
            {(searchInput || statusFilter || typeFilter) && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedSearch('');
                  setStatusFilter('');
                  setTypeFilter('');
                  setPage(1);
                }}
                className="text-xs font-medium text-emerald-800 hover:underline dark:text-emerald-400"
              >
                {t.clearFilters}
              </button>
            )}
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="relative sm:col-span-6">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                data-testid="assistance-search-input"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setPage(1);
                }}
                placeholder={t.assistanceSearchPlaceholder}
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 outline-none focus:border-emerald-800 focus:ring-1 focus:ring-emerald-800 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>

            <div className="sm:col-span-3">
              <select
                data-testid="assistance-status-filter"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by status"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              >
                <option value="">{t.allStatusesPriorityFirst}</option>
                <option value="pending">{t.statusPending}</option>
                <option value="approved">{t.statusApproved}</option>
                <option value="paid">{t.statusPaid}</option>
                <option value="rejected">{t.statusRejected}</option>
                <option value="cancelled">{t.statusCancelled}</option>
              </select>
            </div>

            <div className="sm:col-span-3">
              <select
                data-testid="assistance-type-filter"
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by request type"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              >
                <option value="">{t.allTypesLabel}</option>
                <option value="normal">{t.normalRequest}</option>
                <option value="emergency">{t.emergencyRequest}</option>
              </select>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-slate-800">
            <span className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
              {totalCount === 0
                ? `${t.showingCountOf} 0 ${t.ofTotalLabel} 0`
                : (() => {
                    const effectiveSize = pageSize === 'all' ? totalCount : Number(pageSize);
                    const start = (page - 1) * effectiveSize + 1;
                    const end = Math.min(page * effectiveSize, totalCount);
                    return `${t.showingCountOf} ${start}–${end} ${t.ofTotalLabel} ${totalCount}`;
                  })()}
            </span>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {t.pageSizeLabel}:
              </span>
              <div className="inline-flex rounded-lg bg-slate-100 p-1 dark:bg-slate-950">
                {(['5', '10', 'all'] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    data-testid={`page-size-${sz}`}
                    onClick={() => {
                      setPageSize(sz);
                      setPage(1);
                    }}
                    className={`rounded-md px-3 py-1 font-mono text-xs font-medium transition whitespace-nowrap ${
                      pageSize === sz
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {sz === 'all' ? t.pageSizeAll : sz}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Admin: Manage Assistance Reasons (EN, TA, Status) */}
      {canManageReasons && showManageReasons && (
        <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              {t.manageReasons}
            </h2>
          </div>

          <form
            onSubmit={handleSaveReason}
            className="grid grid-cols-1 gap-3 border-b border-slate-200 bg-slate-50/70 px-5 py-4 sm:grid-cols-12 sm:items-end dark:border-slate-800 dark:bg-slate-950/50"
          >
            <div className="sm:col-span-4">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.reasonNameEn} *
              </label>
              <input
                type="text"
                required
                value={reasonFormEn}
                onChange={(e) => setReasonFormEn(e.target.value)}
                placeholder="e.g. Housing Repair Support"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.reasonNameTa} *
              </label>
              <input
                type="text"
                required
                value={reasonFormTa}
                onChange={(e) => setReasonFormTa(e.target.value)}
                placeholder="எ.கா. வீடு பழுது உதவி"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.reasonStatus}
              </label>
              <select
                value={reasonFormStatus}
                onChange={(e) => setReasonFormStatus(e.target.value as 'active' | 'inactive')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="active">{t.statusActive}</option>
                <option value="inactive">{t.statusInactive}</option>
              </select>
            </div>
            <div className="flex items-center gap-2 sm:col-span-2">
              <button
                type="submit"
                disabled={savingReason}
                className="inline-flex min-h-[38px] flex-1 items-center justify-center rounded-lg bg-emerald-800 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-60 whitespace-nowrap"
              >
                {savingReason ? t.loading : editingReasonId ? t.save : t.addReason}
              </button>
              {editingReasonId && (
                <button
                  type="button"
                  onClick={resetReasonForm}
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
                {adminReasons.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-6 text-center text-slate-500">
                      {t.noData}
                    </td>
                  </tr>
                ) : (
                  adminReasons.map((r) => {
                    const isActive = r.status === 'active';
                    return (
                      <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-5 py-3 font-medium text-slate-900 dark:text-white">
                          {r.nameEn}
                        </td>
                        <td className="px-5 py-3 text-slate-700 dark:text-slate-300">
                          {r.nameTa}
                        </td>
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
                              onClick={() => {
                                setEditingReasonId(r.id);
                                setReasonFormEn(r.nameEn);
                                setReasonFormTa(r.nameTa);
                                setReasonFormStatus(r.status);
                              }}
                              title={t.edit}
                              aria-label={t.edit}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleReasonStatus(r)}
                              title={isActive ? 'Deactivate' : 'Activate'}
                              aria-label={isActive ? 'Deactivate' : 'Activate'}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <Power className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteReason(r)}
                              title={t.deleteLabel}
                              aria-label={t.deleteLabel}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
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
      )}

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900"
        >
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Submit Assistance Request
          </h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.beneficiaryNameEn} *
              </label>
              <input
                type="text"
                required
                value={benNameEn}
                onChange={(e) => setBenNameEn(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.beneficiaryNameTa}
              </label>
              <input
                type="text"
                value={benNameTa}
                onChange={(e) => setBenNameTa(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Family / Street
              </label>
              <input
                type="text"
                value={familyNameEn}
                onChange={(e) => setFamilyNameEn(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.amount} *
              </label>
              <input
                type="number"
                min="1"
                step="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={t.amountPlaceholder}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.currency}
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value as 'INR' | 'AED')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="INR">INR</option>
                <option value="AED">AED</option>
              </select>
            </div>
            {canEditRequests && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.urgency}
                </label>
                <select
                  value={requestType}
                  onChange={(e) => setRequestType(e.target.value as 'normal' | 'emergency')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="normal">{t.normalRequest}</option>
                  <option value="emergency">{t.emergencyRequest}</option>
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.reason} *
              </label>
              <select
                required
                value={reasonId}
                onChange={(e) => setReasonId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">{t.selectReason}</option>
                {activeReasons.map((r) => (
                  <option key={r.id} value={r.id}>
                    {lang === 'ta' ? r.nameTa : r.nameEn}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.reasonDetails}
              </label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={lang === 'ta' ? 'கூடுதல் விவரம்...' : 'Optional notes...'}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Attachment (Optional)
              </label>
              <label className="mt-1 flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300">
                <Upload className="h-4 w-4 shrink-0" />
                <span className="truncate">{attachment ? attachment.fileName : 'Attach proof...'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,application/pdf,.png,.jpg,.jpeg,.webp,.pdf"
                  onChange={handleFile}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {canEditRequests && (
            <div className="mt-4">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                {t.requestVoiceNoteLabel}
              </label>
              <p className="mb-2 mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {t.requestVoiceHint}
              </p>
              <VoiceRecorderField
                value={createVoice}
                onChange={setCreateVoice}
                onRecordingStateChange={setCreateVoiceRecording}
                filePrefix="request-voice"
                labels={{
                  startRecording: t.startRecording,
                  stopRecording: t.stopRecording,
                  rerecordVoice: t.rerecordVoice,
                  uploadAudioFallback: t.uploadAudioFallback,
                  microphoneError: t.microphoneError,
                }}
              />
            </div>
          )}

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowCreate(false);
                setCreateVoice(null);
              }}
              className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={creating || createVoiceRecording}
              className="rounded-lg bg-emerald-800 px-5 py-2 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-60"
            >
              {creating ? t.loading : t.submit}
            </button>
          </div>
        </form>
      )}

      {/* Assistance Requests List */}
      {loading ? (
        <p className="py-10 text-center text-xs text-slate-500">{t.loading}</p>
      ) : requests.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          {t.noData}
        </div>
      ) : (
        <div className="space-y-4">
          {requests.map((item) => {
            const requestVoiceAttachments = item.attachments.filter((att) =>
              att.mimeType?.startsWith('audio/')
            );
            const payoutProofAttachments = item.attachments.filter(
              (att) => !att.mimeType?.startsWith('audio/') && att.entityType === 'assistance_payout'
            );
            const supportingAttachments = item.attachments.filter(
              (att) => !att.mimeType?.startsWith('audio/') && att.entityType !== 'assistance_payout'
            );
            const voteVoiceNotes = (item.round?.votes || []).filter((v) =>
              Boolean(v.voiceAttachmentId)
            );
            const totalRecordingsCount = requestVoiceAttachments.length + voteVoiceNotes.length;
            const recordingsExpanded = Boolean(expandedRecordingsById[item.id]);
            const canDeleteOnCard = item.status !== 'paid' && item.status !== 'cancelled';

            return (
              <div
                key={item.id}
                data-testid={`assistance-card-${item.requestNumber}`}
                className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono font-semibold text-slate-900 dark:text-white">
                        {item.requestNumber}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">
                        {item.requestType === 'emergency'
                          ? `${t.emergencyRequest} (1 approval)`
                          : `${t.normalRequest} (50%)`}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{new Date(item.createdAt).toLocaleDateString()}</span>
                      {item.publicRequesterName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Public req: {item.publicRequesterName}</span>
                        </>
                      )}
                      {requestVoiceAttachments.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-800 dark:text-emerald-400">
                            <Mic className="h-3 w-3" />
                            <span>{t.requestVoiceNoteLabel}</span>
                          </span>
                        </>
                      )}
                    </div>
                    <h3 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-white">
                      {lang === 'ta' && item.beneficiaryNameTa
                        ? item.beneficiaryNameTa
                        : item.beneficiaryNameEn}
                      {item.familyNameEn ? ` · ${item.familyNameEn}` : ''}
                    </h3>
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                      {lang === 'ta' && item.reasonNameTa ? (
                        <>
                          <span>{item.reasonNameTa}</span>
                          {item.reasonNameEn && item.reason.startsWith(`${item.reasonNameEn} — `) && (
                            <span> — {item.reason.slice(item.reasonNameEn.length + 3)}</span>
                          )}
                        </>
                      ) : (
                        item.reason
                      )}
                    </p>
                  </div>

                  <div className="text-right">
                    <div className="font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-white">
                      {formatMoney(item.requestedAmount, item.currencyCode)}
                    </div>
                    <div className="mt-1">
                      <StatusText status={item.status} lang={lang} />
                    </div>
                  </div>
                </div>

                {/* Approval Round Progress + Actions */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3.5 text-xs dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-400">
                    {item.round ? (
                      <span className="font-mono tabular-nums">
                        {item.round.approvalsCount}/{item.round.requiredApprovals} required ·{' '}
                        {item.round.eligibleCommitteeCount} voters
                      </span>
                    ) : (
                      <span>Awaiting committee assignment</span>
                    )}

                    {supportingAttachments.map((att) => (
                      <button
                        key={att.id}
                        type="button"
                        onClick={() => setPreviewAtt({ id: att.id, fileName: att.fileName })}
                        title={att.fileName}
                        aria-label={att.fileName}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </button>
                    ))}

                    {payoutProofAttachments.map((att) => (
                      <button
                        key={att.id}
                        type="button"
                        data-testid={`payout-proof-btn-${att.id}`}
                        onClick={() => setPreviewAtt({ id: att.id, fileName: att.fileName })}
                        title={`${t.payoutProofLabel}: ${att.fileName}`}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-[11px] font-medium text-emerald-900 hover:bg-emerald-100/70 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                      >
                        <Eye className="h-3.5 w-3.5 shrink-0" />
                        <span>{t.payoutProofLabel}</span>
                      </button>
                    ))}

                    {item.status === 'paid' && item.payoutReference && (
                      <span className="font-mono text-emerald-800 dark:text-emerald-400">
                        {formatMoney(item.payoutAmount, item.payoutCurrencyCode || 'INR')} ·{' '}
                        {item.payoutReference}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {isSso &&
                      item.status === 'pending_approval' &&
                      item.round?.isEligibleVoter &&
                      !item.round.hasVoted && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              clearVoiceRecording();
                              setVoteMode('text');
                              setVoteTarget({ item, decision: 'approved' });
                              setVoteComment('');
                            }}
                            title={t.approve}
                            aria-label={t.approve}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-800 text-white hover:bg-emerald-900"
                          >
                            <Check className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              clearVoiceRecording();
                              setVoteMode('text');
                              setVoteTarget({ item, decision: 'rejected' });
                              setVoteComment('');
                            }}
                            title={t.reject}
                            aria-label={t.reject}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </>
                      )}

                    {item.status === 'approved' && canExecutePayout && (
                      <button
                        type="button"
                        onClick={() => {
                          setPayoutTarget(item);
                          setPayoutAmount(item.requestedAmount);
                          setPayoutCurrency(item.currencyCode);
                          setPayoutAccountCode(item.currencyCode === 'AED' ? '1030' : '1010');
                          setPayoutRef('');
                          setPayoutOverrideReason('');
                          setPayoutAttachment(null);
                          setPayoutModalError(null);
                        }}
                        title={t.payout}
                        aria-label={t.payout}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-emerald-700"
                      >
                        <Banknote className="h-4 w-4" />
                      </button>
                    )}

                    {canEditRequests && isSso && item.status !== 'cancelled' && (
                      <button
                        type="button"
                        onClick={() => openEditAssistanceModal(item)}
                        title={t.editAssistanceRequest}
                        aria-label={t.editAssistanceRequest}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* WhatsApp-Style Poll Votes & Lazy-Loaded Recordings */}
                {(item.round || totalRecordingsCount > 0) && (
                  <div
                    data-testid="whatsapp-votes-section"
                    className="mt-4 border-t border-slate-100 pt-3.5 dark:border-slate-800"
                  >
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                        {t.committeeReviewsTitle}
                      </span>
                      {totalRecordingsCount > 0 && (
                        <button
                          type="button"
                          data-testid="more-recordings-btn"
                          onClick={() =>
                            setExpandedRecordingsById((prev) => ({
                              ...prev,
                              [item.id]: !prev[item.id],
                            }))
                          }
                          aria-expanded={recordingsExpanded}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                        >
                          <Mic className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                          <span>
                            {recordingsExpanded
                              ? t.hideRecordingsLabel
                              : `${t.moreRecordingsLabel} (${totalRecordingsCount})`}
                          </span>
                          {recordingsExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </div>

                    {item.round && (() => {
                      const round = item.round;
                      const approvedVotes = round.votes.filter((v) => v.decision === 'approved');
                      const rejectedVotes = round.votes.filter((v) => v.decision === 'rejected');
                      const denominator = Math.max(
                        round.eligibleCommitteeCount,
                        round.approvalsCount + round.rejectionsCount,
                        1
                      );
                      const approvedPct = Math.min(
                        100,
                        Math.round((round.approvalsCount / denominator) * 100)
                      );
                      const rejectedPct = Math.min(
                        100,
                        Math.round((round.rejectionsCount / denominator) * 100)
                      );
                      const canVoteInPoll =
                        isSso &&
                        item.status === 'pending_approval' &&
                        round.isEligibleVoter &&
                        !round.hasVoted;
                      const myVote = round.votes.find((v) =>
                        user.fullNameEn && v.memberNameEn === user.fullNameEn
                      );
                      const senderName =
                        item.publicRequesterName ||
                        (lang === 'ta' && item.beneficiaryNameTa
                          ? item.beneficiaryNameTa
                          : item.beneficiaryNameEn);
                      const pollTime = new Date(item.createdAt).toLocaleTimeString([], {
                        hour: 'numeric',
                        minute: '2-digit',
                      });

                      const openVoteFromPoll = (decision: 'approved' | 'rejected') => {
                        if (!canVoteInPoll) return;
                        clearVoiceRecording();
                        setVoteMode('text');
                        setVoteTarget({ item, decision });
                        setVoteComment('');
                      };

                      return (
                        <div className="rounded-xl bg-[#EFEAE2]/75 p-3 sm:p-4 dark:bg-slate-950/85">
                          <div className="flex items-start gap-2.5">
                            <span
                              aria-hidden="true"
                              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-800 text-[11px] font-bold text-white shadow-xs"
                            >
                              {getVoterInitials(senderName)}
                            </span>

                            <div className="min-w-0 flex-1 overflow-hidden rounded-2xl rounded-tl-sm border border-slate-200/90 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
                              <div className="px-4 pt-3 pb-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                                    {senderName}
                                  </span>
                                  <span className="font-mono text-[11px] tabular-nums text-slate-400">
                                    {item.requestNumber}
                                  </span>
                                </div>

                                <div className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-white">
                                  {lang === 'ta' && item.beneficiaryNameTa
                                    ? item.beneficiaryNameTa
                                    : item.beneficiaryNameEn}{' '}
                                  ·{' '}
                                  <span className="font-mono tabular-nums">
                                    {formatMoney(item.requestedAmount, item.currencyCode)}
                                  </span>
                                </div>

                                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                                  <CheckCheck className="h-3.5 w-3.5 text-slate-400" />
                                  <span>{t.pollSelectOneHint}</span>
                                </div>

                                {/* Poll Options (Approved & Rejected) */}
                                <div className="mt-3.5 space-y-3.5">
                                  {/* Option 1: Approved */}
                                  <div className="space-y-1.5">
                                    <div className="flex items-center justify-between gap-3">
                                      <button
                                        type="button"
                                        data-testid={`poll-option-approved-${item.requestNumber}`}
                                        disabled={!canVoteInPoll}
                                        onClick={() => openVoteFromPoll('approved')}
                                        aria-label={`Vote ${t.approvedVotesLabel}`}
                                        className={`group flex min-w-0 items-center gap-2.5 text-left ${
                                          canVoteInPoll ? 'cursor-pointer' : 'cursor-default'
                                        }`}
                                      >
                                        <span
                                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition ${
                                            myVote?.decision === 'approved'
                                              ? 'border-[#00A884] bg-[#00A884] text-white'
                                              : canVoteInPoll
                                                ? 'border-slate-400 group-hover:border-[#00A884] dark:border-slate-500'
                                                : 'border-slate-300 dark:border-slate-700'
                                          }`}
                                        >
                                          {myVote?.decision === 'approved' && (
                                            <Check className="h-3 w-3 stroke-[3]" />
                                          )}
                                        </span>
                                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                          {t.approvedVotesLabel} ({round.approvalsCount})
                                        </span>
                                      </button>

                                      <div className="flex shrink-0 items-center gap-2">
                                        {approvedVotes.length > 0 && (
                                          <div className="flex items-center -space-x-1.5">
                                            {approvedVotes.slice(0, 3).map((v) => {
                                              const vName =
                                                lang === 'ta' && v.memberNameTa
                                                  ? v.memberNameTa
                                                  : v.memberNameEn;
                                              return v.memberAvatarUrl ? (
                                                <img
                                                  key={v.id}
                                                  src={v.memberAvatarUrl}
                                                  alt={vName}
                                                  title={vName}
                                                  referrerPolicy="no-referrer"
                                                  className="h-5 w-5 rounded-full object-cover ring-2 ring-white dark:ring-slate-900"
                                                />
                                              ) : (
                                                <span
                                                  key={v.id}
                                                  title={vName}
                                                  className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100 text-[9px] font-bold text-emerald-900 ring-2 ring-white dark:bg-emerald-900 dark:text-emerald-100 dark:ring-slate-900"
                                                >
                                                  {getVoterInitials(vName)}
                                                </span>
                                              );
                                            })}
                                          </div>
                                        )}
                                        <span className="font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                                          {round.approvalsCount}
                                        </span>
                                      </div>
                                    </div>
                                    <div className="pl-7">
                                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200/85 dark:bg-slate-800">
                                        <div
                                          className="h-full rounded-full bg-[#00A884] transition-all duration-300 dark:bg-emerald-500"
                                          style={{ width: `${approvedPct}%` }}
                                        />
                                      </div>
                                    </div>
                                  </div>

                                  {/* Option 2: Rejected */}
                                  <div className="space-y-1.5">
                                    <div className="flex items-center justify-between gap-3">
                                      <button
                                        type="button"
                                        data-testid={`poll-option-rejected-${item.requestNumber}`}
                                        disabled={!canVoteInPoll}
                                        onClick={() => openVoteFromPoll('rejected')}
                                        aria-label={`Vote ${t.rejectedVotesLabel}`}
                                        className={`group flex min-w-0 items-center gap-2.5 text-left ${
                                          canVoteInPoll ? 'cursor-pointer' : 'cursor-default'
                                        }`}
                                      >
                                        <span
                                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition ${
                                            myVote?.decision === 'rejected'
                                              ? 'border-rose-600 bg-rose-600 text-white'
                                              : canVoteInPoll
                                                ? 'border-slate-400 group-hover:border-rose-600 dark:border-slate-500'
                                                : 'border-slate-300 dark:border-slate-700'
                                          }`}
                                        >
                                          {myVote?.decision === 'rejected' && (
                                            <X className="h-3 w-3 stroke-[3]" />
                                          )}
                                        </span>
                                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                          {t.rejectedVotesLabel} ({round.rejectionsCount})
                                        </span>
                                      </button>

                                      <div className="flex shrink-0 items-center gap-2">
                                        {rejectedVotes.length > 0 && (
                                          <div className="flex items-center -space-x-1.5">
                                            {rejectedVotes.slice(0, 3).map((v) => {
                                              const vName =
                                                lang === 'ta' && v.memberNameTa
                                                  ? v.memberNameTa
                                                  : v.memberNameEn;
                                              return v.memberAvatarUrl ? (
                                                <img
                                                  key={v.id}
                                                  src={v.memberAvatarUrl}
                                                  alt={vName}
                                                  title={vName}
                                                  referrerPolicy="no-referrer"
                                                  className="h-5 w-5 rounded-full object-cover ring-2 ring-white dark:ring-slate-900"
                                                />
                                              ) : (
                                                <span
                                                  key={v.id}
                                                  title={vName}
                                                  className="flex h-5 w-5 items-center justify-center rounded-full bg-rose-100 text-[9px] font-bold text-rose-900 ring-2 ring-white dark:bg-rose-900 dark:text-rose-100 dark:ring-slate-900"
                                                >
                                                  {getVoterInitials(vName)}
                                                </span>
                                              );
                                            })}
                                          </div>
                                        )}
                                        <span className="font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                                          {round.rejectionsCount}
                                        </span>
                                      </div>
                                    </div>
                                    <div className="pl-7">
                                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200/85 dark:bg-slate-800">
                                        <div
                                          className="h-full rounded-full bg-rose-500 transition-all duration-300"
                                          style={{ width: `${rejectedPct}%` }}
                                        />
                                      </div>
                                    </div>
                                  </div>
                                </div>

                                {/* Inline voter remarks & vote timestamps */}
                                {round.votes.length === 0 ? (
                                  <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                                    {t.noCommitteeVotesYet}
                                  </p>
                                ) : (
                                  <div className="mt-3.5 divide-y divide-slate-100 border-t border-slate-100 pt-2 dark:divide-slate-800 dark:border-slate-800">
                                    {round.votes.map((v) => {
                                      const isApproved = v.decision === 'approved';
                                      const displayName =
                                        lang === 'ta' && v.memberNameTa
                                          ? v.memberNameTa
                                          : v.memberNameEn;
                                      return (
                                        <div
                                          key={v.id}
                                          data-testid={`whatsapp-vote-${v.id}`}
                                          className="flex items-start gap-2.5 py-2 text-xs"
                                        >
                                          {v.memberAvatarUrl ? (
                                            <img
                                              src={v.memberAvatarUrl}
                                              alt={displayName}
                                              referrerPolicy="no-referrer"
                                              className="mt-0.5 h-6 w-6 shrink-0 rounded-full object-cover"
                                            />
                                          ) : (
                                            <span
                                              aria-hidden="true"
                                              className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white ${
                                                isApproved ? 'bg-emerald-800' : 'bg-rose-700'
                                              }`}
                                            >
                                              {getVoterInitials(displayName)}
                                            </span>
                                          )}
                                          <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="font-semibold text-slate-900 dark:text-white">
                                                  {displayName}
                                                </span>
                                                <span
                                                  className={`inline-flex items-center gap-0.5 font-semibold ${
                                                    isApproved
                                                      ? 'text-[#008069] dark:text-emerald-400'
                                                      : 'text-rose-700 dark:text-rose-400'
                                                  }`}
                                                >
                                                  {isApproved ? (
                                                    <CheckCheck className="h-3.5 w-3.5" />
                                                  ) : (
                                                    <XCircle className="h-3.5 w-3.5" />
                                                  )}
                                                  <span>
                                                    {isApproved
                                                      ? t.approvedVotesLabel
                                                      : t.rejectedVotesLabel}
                                                  </span>
                                                </span>
                                              </div>
                                              <span className="font-mono text-[10px] tabular-nums text-slate-400">
                                                {new Date(v.decidedAt).toLocaleString()}
                                              </span>
                                            </div>
                                            {v.comments && (
                                              <p className="mt-0.5 whitespace-pre-wrap text-xs text-slate-700 dark:text-slate-300">
                                                {v.comments}
                                              </p>
                                            )}
                                            {v.voiceAttachmentId && (
                                              <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-400">
                                                <Mic className="h-3 w-3" />
                                                <span>{v.voiceFileName || t.voiceNoteAttached}</span>
                                              </div>
                                            )}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}

                                <div className="mt-2 text-right font-mono text-[10px] tabular-nums text-slate-400">
                                  {pollTime}
                                </div>
                              </div>

                              <button
                                type="button"
                                data-testid={`view-votes-btn-${item.requestNumber}`}
                                onClick={() => setPollDetailsItem(item)}
                                className="w-full border-t border-slate-100 py-2.5 text-center text-xs font-semibold text-[#008069] transition hover:bg-slate-50 dark:border-slate-800 dark:text-emerald-400 dark:hover:bg-slate-800/60"
                              >
                                {t.viewVotesLabel}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Lazy-loaded recordings panel: ONLY mounted when user clicks "More" */}
                    {recordingsExpanded && totalRecordingsCount > 0 && (
                      <div
                        data-testid="lazy-recordings-panel"
                        className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 dark:border-slate-800 dark:bg-slate-950/60"
                      >
                        {requestVoiceAttachments.map((att) => (
                          <div
                            key={att.id}
                            data-testid={`voice-row-${att.id}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                {t.requestVoiceNoteLabel} · {att.fileName}
                              </div>
                              <VoiceNotePlayer
                                attachmentId={att.id}
                                fileName={att.fileName}
                                label={t.voiceNoteAttached}
                              />
                            </div>
                            {att.canDelete && canDeleteOnCard && (
                              <div className="flex items-center gap-1.5">
                                {confirmDeleteVoiceId === att.id ? (
                                  <>
                                    <button
                                      type="button"
                                      data-testid={`confirm-delete-voice-${att.id}`}
                                      disabled={deletingVoiceId === att.id}
                                      onClick={() => void handleDeleteVoiceAttachment(att.id)}
                                      className="inline-flex min-h-[32px] items-center gap-1 rounded-md bg-red-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                                    >
                                      {deletingVoiceId === att.id ? t.loading : t.deleteLabel}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteVoiceId(null)}
                                      className="inline-flex min-h-[32px] items-center rounded-md border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                                    >
                                      {t.cancel}
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    data-testid={`delete-voice-btn-${att.id}`}
                                    onClick={() => setConfirmDeleteVoiceId(att.id)}
                                    className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-red-200 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span>{t.deleteVoiceRecording}</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        ))}

                        {voteVoiceNotes.map((v) => {
                          const attId = v.voiceAttachmentId!;
                          const voterName =
                            lang === 'ta' && v.memberNameTa ? v.memberNameTa : v.memberNameEn;
                          return (
                            <div
                              key={`vote-voice-${attId}`}
                              data-testid={`voice-row-${attId}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900"
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                  {voterName} · {v.voiceFileName || t.voiceNoteAttached}
                                </div>
                                <VoiceNotePlayer
                                  attachmentId={attId}
                                  fileName={v.voiceFileName}
                                  label={t.voiceNoteAttached}
                                />
                              </div>
                              {v.canDeleteVoice && canDeleteOnCard && (
                                <div className="flex items-center gap-1.5">
                                  {confirmDeleteVoiceId === attId ? (
                                    <>
                                      <button
                                        type="button"
                                        data-testid={`confirm-delete-voice-${attId}`}
                                        disabled={deletingVoiceId === attId}
                                        onClick={() => void handleDeleteVoiceAttachment(attId)}
                                        className="inline-flex min-h-[32px] items-center gap-1 rounded-md bg-red-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                                      >
                                        {deletingVoiceId === attId ? t.loading : t.deleteLabel}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteVoiceId(null)}
                                        className="inline-flex min-h-[32px] items-center rounded-md border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                                      >
                                        {t.cancel}
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      data-testid={`delete-voice-btn-${attId}`}
                                      onClick={() => setConfirmDeleteVoiceId(attId)}
                                      className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-red-200 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      <span>{t.deleteVoiceRecording}</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* Pagination Footer */}
          {canSearchAssistance && pageSize !== 'all' && totalPages > 1 && (
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-900">
              <button
                type="button"
                data-testid="assistance-pagination-prev"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>{t.prevPage}</span>
              </button>
              <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
                {page} / {totalPages}
              </span>
              <button
                type="button"
                data-testid="assistance-pagination-next"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span>{t.nextPage}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Vote Modal: Type Comment OR Voice Recording */}
      {voteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleVoteSubmit}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Confirm Committee Vote: {voteTarget.decision === 'approved' ? t.approve : t.reject}
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {voteTarget.item.requestNumber} · {voteTarget.item.beneficiaryNameEn} (
              {formatMoney(voteTarget.item.requestedAmount, voteTarget.item.currencyCode)})
            </p>

            {/* Input Mode Segmented Toggle */}
            <div
              role="tablist"
              aria-label="Review feedback mode"
              className="mt-4 grid grid-cols-2 gap-1.5 rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-950"
            >
              <button
                type="button"
                role="tab"
                aria-selected={voteMode === 'text'}
                onClick={() => {
                  stopRecorderStreams();
                  setVoteMode('text');
                  setVoiceError(null);
                }}
                className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  voteMode === 'text'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <MessageSquareText className="h-3.5 w-3.5 shrink-0" />
                <span>{t.typeCommentMode}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={voteMode === 'voice'}
                onClick={() => {
                  setVoteMode('voice');
                  setVoiceError(null);
                }}
                className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  voteMode === 'voice'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <Mic className="h-3.5 w-3.5 shrink-0" />
                <span>{t.voiceNoteMode}</span>
              </button>
            </div>

            {voteMode === 'text' ? (
              <textarea
                rows={3}
                required={voteTarget.decision === 'rejected'}
                value={voteComment}
                onChange={(e) => setVoteComment(e.target.value)}
                placeholder="Committee review comment (required if rejecting)..."
                className="mt-4 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            ) : (
              <div className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {!recording ? (
                    <button
                      type="button"
                      onClick={startVoiceRecording}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-emerald-800 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-emerald-900"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      <span>{voteVoice ? t.rerecordVoice : t.startRecording}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={stopVoiceRecording}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-red-700 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-red-800"
                    >
                      <Square className="h-3.5 w-3.5" />
                      <span>{t.stopRecording}</span>
                    </button>
                  )}

                  {recording ? (
                    <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold tabular-nums text-red-700 dark:text-red-400">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />
                      <span>{formatDuration(recordSeconds)}</span>
                    </div>
                  ) : voteVoice ? (
                    <button
                      type="button"
                      onClick={clearVoiceRecording}
                      title={t.rerecordVoice}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Clear</span>
                    </button>
                  ) : null}
                </div>

                {voicePreviewUrl && voteVoice && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-emerald-800 dark:text-emerald-400">
                      {voteVoice.fileName}
                    </div>
                    <audio controls src={voicePreviewUrl} className="h-9 w-full" />
                  </div>
                )}

                <div className="border-t border-slate-200 pt-2.5 dark:border-slate-800">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200">
                    <Upload className="h-3.5 w-3.5 shrink-0" />
                    <span>{t.uploadAudioFallback}</span>
                    <input
                      type="file"
                      accept="audio/webm,audio/ogg,audio/mp4,audio/mpeg,audio/wav,.webm,.ogg,.m4a,.mp3,.wav"
                      onChange={handleVoiceFileFallback}
                      className="hidden"
                    />
                  </label>
                </div>

                {voiceError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                    {voiceError}
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  clearVoiceRecording();
                  setVoteTarget(null);
                }}
                className="min-h-[40px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={voteBusy || recording}
                className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60 ${
                  voteTarget.decision === 'approved'
                    ? 'bg-emerald-800 hover:bg-emerald-900'
                    : 'bg-red-700 hover:bg-red-800'
                }`}
              >
                {voteBusy ? t.loading : 'Submit Vote'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Payout Confirmation Modal (UX-REQ: Review amount & currency before final action) */}
      {payoutTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handlePayoutConfirm}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Confirm Assistance Payout
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              {payoutTarget.requestNumber} · {payoutTarget.beneficiaryNameEn}
            </p>

            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Payout Amount *
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={payoutAmount}
                    onChange={(e) => setPayoutAmount(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Currency
                  </label>
                  <select
                    value={payoutCurrency}
                    onChange={(e) => {
                      const c = e.target.value as 'INR' | 'AED';
                      setPayoutCurrency(c);
                      setPayoutAccountCode(c === 'AED' ? '1030' : '1010');
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="INR">INR</option>
                    <option value="AED">AED</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Source Fund Account
                </label>
                <select
                  value={payoutAccountCode}
                  onChange={(e) => setPayoutAccountCode(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  {payoutCurrency === 'INR' ? (
                    <>
                      <option value="1010">1010 · India Bank Account (INR)</option>
                      <option value="1020">1020 · India Cash in Hand (INR)</option>
                    </>
                  ) : (
                    <option value="1030">1030 · UAE Collection Account (AED)</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Bank / Cash Voucher Reference *
                </label>
                <input
                  type="text"
                  required
                  value={payoutRef}
                  onChange={(e) => setPayoutRef(e.target.value)}
                  placeholder="NEFT / UPI / Voucher Reference"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              {!user.roles.includes('treasurer') && isAdmin && (
                <div>
                  <label className="block text-xs font-medium text-amber-800 dark:text-amber-300">
                    Admin Override Reason *
                  </label>
                  <input
                    type="text"
                    required
                    value={payoutOverrideReason}
                    onChange={(e) => setPayoutOverrideReason(e.target.value)}
                    placeholder="Reason for executing payout as Admin"
                    className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm dark:border-amber-700 dark:bg-slate-950"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.payoutAttachmentLabel} *
                </label>
                <label className="mt-1 flex min-w-0 cursor-pointer items-center gap-2 overflow-hidden rounded-lg border border-dashed border-slate-300 px-3 py-2.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
                  <Upload className="h-4 w-4 shrink-0" />
                  <span className="truncate">
                    {payoutAttachment ? payoutAttachment.fileName : t.attachment}
                  </span>
                  <input
                    type="file"
                    data-testid="payout-attachment-input"
                    accept="image/png,image/jpeg,image/webp,application/pdf,.png,.jpg,.jpeg,.webp,.pdf"
                    onChange={handlePayoutFile}
                    className="hidden"
                  />
                </label>
              </div>

              {payoutModalError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                  {payoutModalError}
                </div>
              )}

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                Review: Posting irreversible ledger debit of{' '}
                <strong className="font-mono">
                  {formatMoney(payoutAmount || '0', payoutCurrency)}
                </strong>{' '}
                from account <strong className="font-mono">{payoutAccountCode}</strong>.
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPayoutTarget(null);
                  setPayoutAttachment(null);
                  setPayoutModalError(null);
                }}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={payoutBusy}
                className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-60"
              >
                {payoutBusy ? t.loading : 'Confirm & Post Payout'}
              </button>
            </div>
          </form>
        </div>
      )}

      {editTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleEditAssistanceSave}
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.editAssistanceRequest} · {editTarget.requestNumber}
            </h3>
            {editTarget.status === 'paid' && (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                {t.amountLockedAfterPayout}
              </p>
            )}
            <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.beneficiaryNameEn} *
                </label>
                <input
                  type="text"
                  required
                  value={editBenEn}
                  onChange={(e) => setEditBenEn(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.beneficiaryNameTa}
                </label>
                <input
                  type="text"
                  value={editBenTa}
                  onChange={(e) => setEditBenTa(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Family Name
                </label>
                <input
                  type="text"
                  value={editFamilyEn}
                  onChange={(e) => setEditFamilyEn(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.streetLocation}
                </label>
                <input
                  type="text"
                  value={editStreetEn}
                  onChange={(e) => setEditStreetEn(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.requesterName}
                </label>
                <input
                  type="text"
                  value={editReqName}
                  onChange={(e) => setEditReqName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.requesterPhone}
                </label>
                <input
                  type="text"
                  value={editReqPhone}
                  onChange={(e) => setEditReqPhone(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.amount} *
                </label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  disabled={editTarget.status === 'paid'}
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.currency}
                </label>
                <select
                  disabled={editTarget.status === 'paid'}
                  value={editCurrency}
                  onChange={(e) => setEditCurrency(e.target.value as 'INR' | 'AED')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="INR">INR</option>
                  <option value="AED">AED</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.urgency}
                </label>
                <select
                  value={editType}
                  onChange={(e) => setEditType(e.target.value as 'normal' | 'emergency')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="normal">{t.normalRequest}</option>
                  <option value="emergency">{t.emergencyRequest}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.reason}
                </label>
                <select
                  value={editReasonId}
                  onChange={(e) => setEditReasonId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">{t.selectReason}</option>
                  {activeReasons.map((r) => (
                    <option key={r.id} value={r.id}>
                      {lang === 'ta' ? r.nameTa : r.nameEn}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.reasonDetails}
                </label>
                <textarea
                  rows={2}
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div className="sm:col-span-2 space-y-2.5">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.requestVoiceNoteLabel}
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {t.requestVoiceHint}
                </p>

                {editTarget.attachments.some(
                  (a) => a.mimeType?.startsWith('audio/') && !removeEditVoiceIds.includes(a.id)
                ) && (
                  <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      {t.existingVoiceNotes}
                    </div>
                    {editTarget.attachments
                      .filter(
                        (a) =>
                          a.mimeType?.startsWith('audio/') && !removeEditVoiceIds.includes(a.id)
                      )
                      .map((att) => (
                        <div key={att.id} className="flex flex-wrap items-center justify-between gap-2">
                          <VoiceNotePlayer
                            attachmentId={att.id}
                            fileName={att.fileName}
                            label={t.voiceNoteAttached}
                          />
                          {editTarget.status !== 'paid' && att.canDelete && (
                            <button
                              type="button"
                              onClick={() =>
                                setRemoveEditVoiceIds((prev) =>
                                  prev.includes(att.id) ? prev : [...prev, att.id]
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-red-200 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>{t.removeVoiceNote}</span>
                            </button>
                          )}
                        </div>
                      ))}
                  </div>
                )}

                <VoiceRecorderField
                  value={editVoice}
                  onChange={setEditVoice}
                  onRecordingStateChange={setEditVoiceRecording}
                  filePrefix="request-voice"
                  labels={{
                    startRecording: t.startRecording,
                    stopRecording: t.stopRecording,
                    rerecordVoice: t.rerecordVoice,
                    uploadAudioFallback: t.uploadAudioFallback,
                    microphoneError: t.microphoneError,
                  }}
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditTarget(null);
                  setEditVoice(null);
                  setRemoveEditVoiceIds([]);
                }}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={editBusy || editVoiceRecording}
                className="rounded-lg bg-emerald-800 px-5 py-2 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-60"
              >
                {editBusy ? t.loading : t.saveChanges}
              </button>
            </div>
          </form>
        </div>
      )}

      <AttachmentPreviewModal
        attachmentId={previewAtt?.id || null}
        fileName={previewAtt?.fileName || ''}
        onClose={() => setPreviewAtt(null)}
      />

      {/* WhatsApp-Style Poll Details Modal ("View votes") */}
      {pollDetailsItem && pollDetailsItem.round && (
        <div
          data-testid="whatsapp-poll-details-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t.pollDetailsTitle}
          onClick={() => setPollDetailsItem(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  {t.pollDetailsTitle}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {pollDetailsItem.requestNumber} ·{' '}
                  {lang === 'ta' && pollDetailsItem.beneficiaryNameTa
                    ? pollDetailsItem.beneficiaryNameTa
                    : pollDetailsItem.beneficiaryNameEn}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPollDetailsItem(null)}
                aria-label={t.close}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
              {(['approved', 'rejected'] as const).map((bucket) => {
                const isApprovedBucket = bucket === 'approved';
                const bucketVotes = pollDetailsItem.round!.votes.filter(
                  (v) => v.decision === bucket
                );
                return (
                  <div
                    key={bucket}
                    className="rounded-xl border border-slate-200 dark:border-slate-800"
                  >
                    <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/80 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
                      <span
                        className={`inline-flex items-center gap-1.5 font-semibold ${
                          isApprovedBucket
                            ? 'text-[#008069] dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {isApprovedBucket ? (
                          <CheckCheck className="h-4 w-4" />
                        ) : (
                          <XCircle className="h-4 w-4" />
                        )}
                        <span>
                          {isApprovedBucket ? t.approvedVotesLabel : t.rejectedVotesLabel}
                        </span>
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                        {bucketVotes.length}
                      </span>
                    </div>

                    {bucketVotes.length === 0 ? (
                      <p className="px-4 py-3 text-slate-500 dark:text-slate-400">
                        {t.noCommitteeVotesYet}
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800">
                        {bucketVotes.map((v) => {
                          const voterName =
                            lang === 'ta' && v.memberNameTa ? v.memberNameTa : v.memberNameEn;
                          return (
                            <div key={v.id} className="flex items-start gap-3 px-4 py-3">
                              {v.memberAvatarUrl ? (
                                <img
                                  src={v.memberAvatarUrl}
                                  alt={voterName}
                                  referrerPolicy="no-referrer"
                                  className="h-8 w-8 shrink-0 rounded-full object-cover"
                                />
                              ) : (
                                <span
                                  aria-hidden="true"
                                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white ${
                                    isApprovedBucket ? 'bg-emerald-800' : 'bg-rose-700'
                                  }`}
                                >
                                  {getVoterInitials(voterName)}
                                </span>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-900 dark:text-white">
                                    {voterName}
                                  </span>
                                  <span className="font-mono text-[10px] tabular-nums text-slate-400">
                                    {new Date(v.decidedAt).toLocaleString()}
                                  </span>
                                </div>
                                {v.comments && (
                                  <p className="mt-1 whitespace-pre-wrap text-slate-700 dark:text-slate-300">
                                    {v.comments}
                                  </p>
                                )}
                                {v.voiceAttachmentId && (
                                  <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-400">
                                    <Mic className="h-3 w-3" />
                                    <span>{v.voiceFileName || t.voiceNoteAttached}</span>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end border-t border-slate-200 px-5 py-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setPollDetailsItem(null)}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-emerald-800 dark:hover:bg-emerald-700"
              >
                {t.close}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
