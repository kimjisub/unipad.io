'use client';

import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import type { PackIssue } from '@/lib/unipack/packIssues';
import { ProblemDialog } from './ProblemDialog';

interface PackErrorDialogProps {
  issues: readonly PackIssue[];
  critical: boolean;
  onClose: () => void;
}

export function PackErrorDialog({ issues, critical, onClose }: PackErrorDialogProps) {
  const t = useTranslations('play.packIssues');
  if (critical) return <ProblemDialog title={t('failedTitle')} failure>
    <div className="flex flex-col items-center py-4 gap-6">
      <button className="min-h-11 px-4 py-3 rounded-lg bg-[#FF8F00] text-[#1B1103] font-medium" onClick={onClose}>{t('packList')}</button>
    </div>
  </ProblemDialog>;
  const groups = new Map<string, PackIssue[]>();
  const lineNumberWidth = issues.reduce((width, { line }) => Math.max(width, String(line ?? '').length), 3);
  for (const issue of issues) {
    const key = `${issue.file}:${issue.kind}`;
    const group = groups.get(key) ?? [];
    group.push(issue); groups.set(key, group);
  }
  const sections = new Set(issues.map(issue => issue.section));
  const section = sections.size === 1 ? issues[0].section : null;
  const guide = section === 'keySound' ? '/docs/unipack/key-sound' : section === 'keyLed' ? '/docs/unipack/key-led' : section === 'autoPlay' ? '/docs/unipack/auto-play' : section === 'info' ? '/docs/unipack/info' : '/docs/unipack';
  return <ProblemDialog title={t('title', { count: issues.length })} onBack={onClose}
    action={<Link href={guide} target="_blank" rel="noopener noreferrer" className="min-h-11 flex items-center justify-end text-sm text-[#4B5260] underline underline-offset-4 py-3">{t('guide')}<span aria-hidden="true" className="ml-1">↗</span></Link>}>
    <div className="space-y-6">
      {[...groups].map(([key, group]) => <section key={key}>
        <h3 className="text-sm font-medium text-[#4B5260] mb-2 break-words">{t(`kind.${group[0].kind}`, { file: group[0].file })} · {group.length}</h3>
        <ul className="space-y-2">
          {group.map((issue, index) => <li key={index} className="grid gap-3 font-mono text-sm items-start"
            style={{ gridTemplateColumns: `${lineNumberWidth}ch minmax(0,1fr)` }}>
            <span className="text-[#4B5260] text-right tabular-nums">{issue.line ?? '—'}</span>
            <span className="break-all whitespace-pre-wrap">{issue.content}</span>
          </li>)}
        </ul>
      </section>)}
    </div>
  </ProblemDialog>;
}
