'use client';

import type { KeyboardEvent, ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ChevronLeft, Ellipsis, Folder, Inbox, List, Plus, RotateCw, SquareCheck, type LucideIcon } from 'lucide-react';
import type { StoredUniPack } from '@/lib/unipack';
import { packAccessibleName, packDisplayTitle } from '@/lib/unipack/packTitle';
import { packsInFolder, sortedFolders, type PackFolder, type PackFolders } from '@/lib/unipack/packFolders';
import { PackCover, storeCover } from './PackCover';
import { FolderGroupHeading, folderRow, iconButton, iconButtonStyle, primaryButton, quietButton } from './FolderDialogs';
import { listboxTargetIndex } from './listboxNavigation';
import type { LibraryView } from './usePackFolders';

/** Back to the list of folders. */
export function FoldersButton({ onClick }: { onClick: () => void }) {
  const t = useTranslations('play.folders');
  return (
    <button type="button" className={`${iconButtonStyle} w-[44px] gap-0.5`} aria-label={t('overview')} title={t('overview')} onClick={onClick}>
      <ChevronLeft aria-hidden className="w-[18px] h-[18px]" strokeWidth={1.7} />
      <Folder aria-hidden className="w-[20px] h-[20px]" strokeWidth={1.7} />
    </button>
  );
}

/** Where the list is, with the way back to the folders and what can be done here. */
export function FolderHeader({ title, onBack, onSelect, onMenu, onRetry }: {
  title: string;
  onBack?: () => void;
  onSelect?: () => void;
  onMenu?: () => void;
  /** Shown while the folders cannot be read. */
  onRetry?: () => void;
}) {
  const t = useTranslations('play.folders');
  return (
    <div className="flex items-center gap-1 min-h-[48px] mb-2">
      {onBack && <FoldersButton onClick={onBack} />}
      <h1 tabIndex={-1} className="flex-1 min-w-0 px-1 text-xl font-medium leading-snug outline-none line-clamp-2 [&:lang(ko)]:break-keep [overflow-wrap:anywhere]">{title}</h1>
      {onRetry && (
        <button type="button" className={`${quietButton} inline-flex items-center gap-2 text-muted-foreground`} onClick={onRetry}>
          <RotateCw aria-hidden className="w-5 h-5 shrink-0" strokeWidth={1.7} />
          {t('retryRead')}
        </button>
      )}
      {onSelect && (
        <button type="button" className={iconButton} aria-label={t('selectPacks')} title={t('selectPacks')} onClick={onSelect}>
          <SquareCheck aria-hidden className="w-6 h-6" strokeWidth={1.7} />
        </button>
      )}
      {onMenu && (
        <button type="button" className={iconButton} aria-label={t('folderMenu')} title={t('folderMenu')} onClick={onMenu}>
          <Ellipsis aria-hidden className="w-6 h-6" />
        </button>
      )}
    </div>
  );
}

export function FolderOverview({ record, packs, onOpen, onCreate }: {
  record: PackFolders;
  packs: readonly StoredUniPack[];
  onOpen: (view: LibraryView) => void;
  onCreate: () => void;
}) {
  const t = useTranslations('play.folders');
  const ids = packs.map(pack => pack.id);
  const row = (key: string, Icon: LucideIcon, name: string, count: ReactNode, view: LibraryView) => (
    <button key={key} type="button" className={folderRow} onClick={() => onOpen(view)}>
      <Icon aria-hidden className="w-6 h-6 shrink-0 text-muted-foreground" strokeWidth={1.7} />
      <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">{name}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{count}</span>
    </button>
  );
  return (
    <div data-folder-overview="">
      {row('all', List, t('all'), ids.length, 'all')}
      {row('unfiled', Inbox, t('unfiled'), packsInFolder(record, ids, null).length, 'unfiled')}
      <FolderGroupHeading onCreate={onCreate} />
      {sortedFolders(record).map((folder: PackFolder) => (
        row(folder.id, Folder, folder.name, t('folderCount', { count: packsInFolder(record, ids, folder.id).length }), { folder: folder.id })
      ))}
    </div>
  );
}

export function EmptyFolder({ onChoose }: { onChoose?: () => void }) {
  const t = useTranslations('play.folders');
  return (
    <div className="min-h-full flex flex-col items-center justify-center gap-4 p-4 text-center text-sm">
      <Folder aria-hidden className="w-12 h-12 text-muted-foreground" strokeWidth={1.2} />
      <p>{t('empty')}</p>
      {onChoose && (
        <button type="button" className={primaryButton} onClick={onChoose}>
          <Plus aria-hidden className="w-5 h-5" />
          {t('choosePacks')}
        </button>
      )}
    </div>
  );
}

/** The visible packs with check marks. Arrow keys move, Space and Enter check. */
export function PackPicker({ packs, checked, folderName, onToggle }: {
  packs: readonly StoredUniPack[];
  checked: ReadonlyMap<string, unknown>;
  /** The folder shown under a pack, in lists that mix folders. */
  folderName: (packId: string) => string | null;
  onToggle: (packId: string) => void;
}) {
  const tMain = useTranslations('play.main');
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-pack-id]');
    if (!row) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) onToggle(row.dataset.packId!);
      return;
    }
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-pack-id]'));
    const target = listboxTargetIndex(event.key, rows.indexOf(row), rows.length);
    if (target === null) return;
    event.preventDefault();
    rows[target].focus({ preventScroll: true });
    rows[target].scrollIntoView({ block: 'nearest' });
  };
  return (
    <div role="listbox" aria-multiselectable="true" aria-label={tMain('packListAriaLabel')} className="flex flex-col gap-1" onKeyDown={onKeyDown}>
      {packs.map((pack, index) => {
        const isChecked = checked.has(pack.id);
        const folder = folderName(pack.id);
        return (
          <div key={pack.id} data-pack-id={pack.id} role="option" aria-selected={isChecked} aria-label={packAccessibleName(pack) || undefined}
            tabIndex={index === 0 ? 0 : -1} onClick={() => onToggle(pack.id)}
            className={`${folderRow} cursor-pointer select-none focus-visible:outline-offset-[-2px] ${isChecked ? 'bg-surface-high' : ''}`}>
            <span aria-hidden className={`w-6 h-6 shrink-0 rounded border-2 flex items-center justify-center ${isChecked ? 'border-secondary bg-secondary text-background' : 'border-muted-foreground'}`}>
              {isChecked && <Check className="w-5 h-5" strokeWidth={2.5} />}
            </span>
            <span className="block h-[40px] w-[40px] shrink-0 rounded-lg bg-well p-1">
              <PackCover cover={pack.cover ?? storeCover(pack.storeCode)} rows={pack.buttonX} columns={pack.buttonY} className="h-full w-full" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-base font-medium">{packDisplayTitle(pack)}</span>
              <span className="block truncate text-xs text-muted-foreground">{[pack.producerName, folder].filter(Boolean).join(' · ')}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function SelectionBar({ count, onCancel, onMove }: { count: number; onCancel: () => void; onMove: () => void }) {
  const t = useTranslations('play.folders');
  const tCommon = useTranslations('play.common');
  return (
    <div className="shrink-0 flex flex-wrap items-center gap-x-2 mt-2 pt-2 border-t border-surface-high text-sm">
      <span role="status" className="px-1">{t('selectedCount', { count })}</span>
      <button type="button" className={quietButton} onClick={onCancel}>{tCommon('cancel')}</button>
      <button type="button" className={`${primaryButton} ml-auto`} disabled={count === 0} onClick={onMove}>
        <Folder aria-hidden className="w-5 h-5" strokeWidth={1.7} />
        {t('moveTo')}
      </button>
    </div>
  );
}
