'use client';

import { useTranslations } from 'next-intl';
import { SOUND_FAILURE_REASONS, soundFailureCounts, type SoundLoadReport } from '@/lib/unipack/soundLoading';
import { ProblemDialog } from './ProblemDialog';

interface SoundLoadNoticeProps {
  report: SoundLoadReport;
  failed: boolean;
  onClose: () => void;
  onRetry: () => void;
  detailsOpen: boolean;
  onDetailsOpenChange: (open: boolean) => void;
}

export function SoundLoadNotice({ report, failed, onClose, onRetry, detailsOpen, onDetailsOpenChange }: SoundLoadNoticeProps) {
  const t = useTranslations('play.soundLoad');
  const counts = soundFailureCounts(report);
  if (failed) return <ProblemDialog title={t('failedTitle')} failure>
    <div className="flex flex-wrap justify-center gap-3">
      <button className="min-h-11 rounded-lg px-4 py-3 bg-[#FF8F00] text-[#1B1103] font-medium" onClick={onRetry}>{t('retry')}</button>
      <button className="min-h-11 px-4 rounded-lg bg-[#414F66] text-white" onClick={onClose}>{t('packList')}</button>
    </div>
  </ProblemDialog>;
  if (!detailsOpen) return null;
  return <ProblemDialog title={t('title', { count: report.failures.length })} onBack={() => onDetailsOpenChange(false)}
    action={<button className="w-full min-h-11 rounded-lg bg-[#1E2530] text-white px-4 py-3 font-medium" onClick={onRetry}>{t('retry')}</button>}>
    <div className="space-y-6">
      {SOUND_FAILURE_REASONS.filter(reason => counts[reason] > 0).map(reason => <section key={reason}>
        <h3 className="text-sm font-medium text-[#4B5260] mb-2">{t(`reason.${reason}`)} · {counts[reason]}</h3>
        <ul className="space-y-2">
          {report.failures.filter(failure => failure.reason === reason).map(({ file }) =>
            <li key={file} className="font-mono text-sm break-all" title={file}>{file.split('/').at(-1)}</li>)}
        </ul>
      </section>)}
    </div>
  </ProblemDialog>;
}
