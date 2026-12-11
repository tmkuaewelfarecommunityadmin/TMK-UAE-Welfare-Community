import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, RotateCcw, Square, Trash2, Upload } from 'lucide-react';
import { fileToBase64Attachment } from '../../shared/api/client';

export interface VoiceAttachmentPayload {
  fileName: string;
  mimeType: string;
  fileDataBase64: string;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const VoiceRecorderField: React.FC<{
  value: VoiceAttachmentPayload | null;
  onChange: (next: VoiceAttachmentPayload | null) => void;
  onRecordingStateChange?: (recording: boolean) => void;
  filePrefix?: string;
  labels: {
    startRecording: string;
    stopRecording: string;
    rerecordVoice: string;
    uploadAudioFallback: string;
    microphoneError: string;
  };
}> = ({
  value,
  onChange,
  onRecordingStateChange,
  filePrefix = 'request-voice',
  labels,
}) => {
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordChunksRef = useRef<BlobPart[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const stopStreams = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore stopped recorder
      }
    }
    mediaRecorderRef.current = null;
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setRecording(false);
    onRecordingStateChange?.(false);
  }, [onRecordingStateChange]);

  const clearRecording = useCallback(() => {
    stopStreams();
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
    setRecordSeconds(0);
    setVoiceError(null);
    onChange(null);
  }, [onChange, stopStreams]);

  useEffect(() => {
    if (!value && previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
      setPreviewUrl(null);
      setRecordSeconds(0);
      setVoiceError(null);
    }
  }, [value]);

  useEffect(() => {
    return () => {
      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const startRecording = async () => {
    setVoiceError(null);
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setVoiceError(labels.microphoneError);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const candidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/ogg',
        'audio/mp4',
      ];
      const chosenMime = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      recordChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordChunksRef.current.push(ev.data);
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
        onRecordingStateChange?.(false);

        const rawMime = (recorder.mimeType || chosenMime || 'audio/webm')
          .split(';')[0]
          .trim()
          .toLowerCase();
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
          if (previewUrlRef.current) {
            URL.revokeObjectURL(previewUrlRef.current);
          }
          const url = URL.createObjectURL(blob);
          previewUrlRef.current = url;
          setPreviewUrl(url);
          onChange({
            fileName: `${filePrefix}-${Date.now()}.${ext}`,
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
      onRecordingStateChange?.(true);
      setRecordSeconds(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setVoiceError(labels.microphoneError);
    }
  };

  const stopRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      stopStreams();
    }
  };

  const handleFileFallback = async (e: React.ChangeEvent<HTMLInputElement>) => {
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
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      const url = URL.createObjectURL(file);
      previewUrlRef.current = url;
      setPreviewUrl(url);
      onChange({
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

  return (
    <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
      <div className="flex flex-wrap items-center gap-2">
        {!recording ? (
          <button
            type="button"
            onClick={startRecording}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-900"
          >
            <Mic className="h-3.5 w-3.5" />
            <span>{value ? labels.rerecordVoice : labels.startRecording}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={stopRecording}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-red-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-800"
          >
            <Square className="h-3.5 w-3.5" />
            <span>
              {labels.stopRecording} ({formatDuration(recordSeconds)})
            </span>
          </button>
        )}

        {value && !recording && (
          <button
            type="button"
            onClick={clearRecording}
            title="Clear voice note"
            aria-label="Clear voice note"
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-900"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {previewUrl && value && (
        <div className="flex flex-wrap items-center gap-2">
          <audio controls preload="metadata" src={previewUrl} className="h-9 w-full max-w-xs" />
          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-500">
            <RotateCcw className="h-3 w-3" />
            {value.fileName}
          </span>
        </div>
      )}

      {voiceError && (
        <p className="text-xs text-red-700 dark:text-red-400">{voiceError}</p>
      )}

      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-[11px] text-slate-600 hover:bg-white dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-900">
        <Upload className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{labels.uploadAudioFallback}</span>
        <input
          type="file"
          accept="audio/webm,audio/ogg,audio/mp4,audio/mpeg,audio/wav,.webm,.ogg,.m4a,.mp3,.wav"
          onChange={handleFileFallback}
          className="hidden"
        />
      </label>
    </div>
  );
};
