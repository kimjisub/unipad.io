'use client';

import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowRight, Folder, Inbox, Pencil, Plus, SquareCheck, Trash2, type LucideIcon } from 'lucide-react';
import { useModalKeyboard } from '@/hooks/useModalKeyboard';
import { checkFolderName, FOLDER_NAME_MAX, folderNameInput } from '@/lib/unipack/folderName';
import type { PackFolder } from '@/lib/unipack/packFolders';
import { isComposingKey, targetHandlesOwnKeys } from './listboxNavigation';

const buttonBase = 'min-h-12 min-w-12 px-4 py-2.5 rounded-lg text-sm transition-colors disabled:opacity-40 disabled:pointer-events-none';
export const primaryButton = `${buttonBase} inline-flex items-center justify-center gap-2 font-medium bg-[#FF8F00] text-[#1B1103] hover:brightness-110 focus-visible:outline-white`;
export const quietButton = `${buttonBase} text-white hover:bg-[#283446]`;
const dangerButton = `${buttonBase} font-medium text-[#FF6B4E] hover:bg-[#283446]`;
export const iconButtonStyle = 'shrink-0 h-[48px] inline-flex items-center justify-center rounded-lg text-[#A6B4C9] hover:text-white hover:bg-[#283446] transition-colors';
export const iconButton = `${iconButtonStyle} w-[48px]`;
export const folderRow = 'w-full min-h-14 px-3 sm:px-4 py-2 flex items-center gap-3 sm:gap-4 rounded-lg text-left text-sm text-white hover:bg-[#283446] transition-colors disabled:pointer-events-none';

function FolderDialog({ title, role = 'dialog', children, actions, initialFocusRef, uncoveredFocusRef, onEnter, onClose }: {
  title: string;
  role?: 'dialog' | 'alertdialog';
  children?: ReactNode;
  actions: ReactNode;
  initialFocusRef: RefObject<HTMLElement | null>;
  uncoveredFocusRef?: RefObject<HTMLButtonElement | null>;
  onEnter?: () => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const layerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalKeyboard({
    dialogRef, layerRef, initialFocusRef, uncoveredFocusRef, ignoreRepeatedActivation: true, onEscape: onClose,
    onEnter: (event, inside) => {
      if (!onEnter || isComposingKey(event) || (inside && targetHandlesOwnKeys(event))) return;
      event.preventDefault();
      onEnter();
    },
  });
  return (
    <div ref={layerRef} className="fixed inset-0 z-[80] flex items-center justify-center p-4 text-white animate-[fadeIn_150ms_ease-out] motion-reduce:animate-none">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div ref={dialogRef} role={role} aria-modal="true" aria-labelledby={titleId}
        className="relative w-full max-w-[520px] max-h-full flex flex-col rounded-xl bg-[#1E2736]">
        <h2 id={titleId} className="shrink-0 px-6 pt-5 pb-3 text-xl font-medium leading-snug break-words [&:lang(ko)]:break-keep [overflow-wrap:anywhere]">{title}</h2>
        <div className="min-h-0 overflow-y-auto px-6 pb-3 text-sm">{children}</div>
        <div className="shrink-0 flex flex-wrap justify-end gap-2 px-6 pt-1 pb-4">{actions}</div>
      </div>
    </div>
  );
}

/** Creates a folder, or renames `folder`. The text stays while a failure dialog is shown over this one. */
export function FolderNameDialog({ folder, isTaken, onSubmit, onClose }: {
  folder?: PackFolder;
  isTaken: (name: string) => boolean;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations('play.folders');
  const tCommon = useTranslations('play.common');
  const fieldId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [input, setInput] = useState(folder?.name ?? '');
  const check = checkFolderName(input);
  const taken = isTaken(input);
  const length = check.valid ? 0 : check.graphemes;
  const tooLong = !check.valid && check.reason === 'too_long';
  const invalid = taken || (!check.valid && check.reason !== 'empty');
  const submit = () => {
    if (!check.valid || taken) return;
    if (check.name === folder?.name) onClose();
    else onSubmit(check.name);
  };
  return (
    <FolderDialog title={folder ? t('rename') : t('create')} initialFocusRef={inputRef} onEnter={submit} onClose={onClose} actions={<>
      <button type="button" className={quietButton} onClick={onClose}>{tCommon('cancel')}</button>
      <button type="button" className={primaryButton} disabled={!check.valid || taken} onClick={submit}>{folder ? t('save') : t('createAction')}</button>
    </>}>
      <label htmlFor={fieldId} className="block mb-2 text-[#A6B4C9]">{t('folderName')}</label>
      <input id={fieldId} ref={inputRef} value={input} autoComplete="off" onChange={event => setInput(folderNameInput(event.target.value))}
        aria-invalid={invalid} aria-describedby={invalid ? `${fieldId}-problem` : undefined}
        className={`w-full min-h-12 px-4 rounded-lg bg-[#161E2B] border text-base text-white ${invalid ? 'border-[#FF6B4E]' : 'border-[#A6B4C9]'}`} />
      <p id={`${fieldId}-problem`} role="alert" className="mt-2 text-[#FF6B4E] empty:hidden">
        {taken ? t('nameTaken') : tooLong ? `${length}/${FOLDER_NAME_MAX}` : null}
      </p>
    </FolderDialog>
  );
}

function MenuItem({ icon: Icon, label, onClick, buttonRef }: { icon: LucideIcon; label: string; onClick: () => void; buttonRef?: RefObject<HTMLButtonElement | null> }) {
  return (
    <button ref={buttonRef} type="button" className={`${folderRow} rounded-none first:rounded-t-lg last:rounded-b-lg [&:not(:first-child)]:border-t border-[#414F66]`} onClick={onClick}>
      <Icon aria-hidden className="w-6 h-6 shrink-0 text-[#A6B4C9]" strokeWidth={1.7} />
      {label}
    </button>
  );
}

export function FolderMenuDialog({ folder, onRename, onDelete, onClose }: {
  folder: PackFolder; onRename: () => void; onDelete: () => void; onClose: () => void;
}) {
  const t = useTranslations('play.folders');
  const tCommon = useTranslations('play.common');
  const firstRef = useRef<HTMLButtonElement>(null);
  return (
    <FolderDialog title={folder.name} initialFocusRef={firstRef} onClose={onClose}
      actions={<button type="button" className={`${quietButton} bg-[#414F66]`} onClick={onClose}>{tCommon('close')}</button>}>
      <MenuItem buttonRef={firstRef} icon={Pencil} label={t('rename')} onClick={onRename} />
      <MenuItem icon={Trash2} label={t('deleteOnly')} onClick={onDelete} />
    </FolderDialog>
  );
}

export function PackMenuDialog({ title, onMove, onSelect, onDelete, onClose }: {
  title: string; onMove: () => void; onSelect: () => void; onDelete: () => void; onClose: () => void;
}) {
  const t = useTranslations('play.folders');
  const tCommon = useTranslations('play.common');
  const firstRef = useRef<HTMLButtonElement>(null);
  return (
    <FolderDialog title={title} initialFocusRef={firstRef} onClose={onClose}
      actions={<button type="button" className={`${quietButton} bg-[#414F66]`} onClick={onClose}>{tCommon('close')}</button>}>
      <MenuItem buttonRef={firstRef} icon={Folder} label={t('moveTo')} onClick={onMove} />
      <MenuItem icon={SquareCheck} label={t('selectPacks')} onClick={onSelect} />
      <MenuItem icon={Trash2} label={t('deletePack')} onClick={onDelete} />
    </FolderDialog>
  );
}

/** Chooses where packs go. `destination` is undefined until one is chosen, null for Unfiled. */
export function MoveDialog({ subject, folders, current, destination, onChoose, onCreate, onMove, onClose }: {
  subject: string;
  folders: readonly PackFolder[];
  /** The one folder all of the packs are in now (null: Unfiled), which cannot be chosen; undefined when they differ. */
  current: string | null | undefined;
  destination: PackFolder | null | undefined;
  onChoose: (destination: PackFolder | null) => void;
  onCreate: () => void;
  onMove: () => void;
  onClose: () => void;
}) {
  const t = useTranslations('play.folders');
  const tCommon = useTranslations('play.common');
  const startRef = useRef<HTMLButtonElement>(null);
  const createRef = useRef<HTMLButtonElement>(null);
  const ready = destination !== undefined;
  // Focus starts on the first place the packs can go, or on the one already chosen.
  const [startId] = useState(() => (ready ? destination?.id ?? null : current === null ? folders[0]?.id : null));
  const row = (folder: PackFolder | null) => {
    const id = folder?.id ?? null;
    const chosen = ready && (destination?.id ?? null) === id;
    const Icon = folder ? Folder : Inbox;
    return (
      <button key={id ?? 'unfiled'} ref={id === startId ? startRef : undefined} type="button" disabled={current === id} aria-pressed={chosen} onClick={() => onChoose(folder)}
        className={`${folderRow} relative ${chosen ? 'bg-[#283446] before:absolute before:left-0 before:inset-y-2 before:w-1 before:rounded-sm before:bg-[#00B8D4]' : ''}`}>
        <Icon aria-hidden className={`w-6 h-6 shrink-0 ${chosen ? 'text-white' : 'text-[#A6B4C9]'}`} strokeWidth={1.7} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {folder?.name ?? t('unfiled')}
          {current === id && <span className="block text-xs text-[#A6B4C9]">{t('currentFolder')}</span>}
        </span>
      </button>
    );
  };
  return (
    <FolderDialog title={t('moveTo')} initialFocusRef={startId === undefined ? createRef : startRef} onEnter={ready ? onMove : undefined} onClose={onClose} actions={<>
      <button type="button" className={quietButton} onClick={onClose}>{tCommon('cancel')}</button>
      <button type="button" className={primaryButton} disabled={!ready} onClick={onMove}>{t('move')}</button>
    </>}>
      <p className="mb-2 text-[#A6B4C9] [overflow-wrap:anywhere]">{subject}</p>
      {row(null)}
      <FolderGroupHeading onCreate={onCreate} buttonRef={createRef} />
      {folders.map(row)}
    </FolderDialog>
  );
}

/** Separates the person's own folders from All packs and Unfiled above. */
export function FolderGroupHeading({ onCreate, buttonRef }: { onCreate: () => void; buttonRef?: RefObject<HTMLButtonElement | null> }) {
  const t = useTranslations('play.folders');
  return (
    <div className="mt-2 pt-1 pl-3 sm:pl-4 flex items-center justify-between border-t border-[#414F66]">
      <h2 className="text-sm text-[#A6B4C9]">{t('folders')}</h2>
      <button ref={buttonRef} type="button" className={iconButton} aria-label={t('create')} title={t('create')} onClick={onCreate}>
        <Plus aria-hidden className="w-6 h-6" strokeWidth={1.7} />
      </button>
    </div>
  );
}

export function DeleteFolderDialog({ folder, count, onDelete, onClose }: {
  folder: PackFolder; count: number; onDelete: () => void; onClose: () => void;
}) {
  const t = useTranslations('play.folders');
  const tCommon = useTranslations('play.common');
  const cancelRef = useRef<HTMLButtonElement>(null);
  const box = 'mb-3 p-4 flex items-center gap-4 rounded-lg bg-[#283446]';
  const icon = 'w-6 h-6 shrink-0 text-[#A6B4C9]';
  return (
    <FolderDialog role="alertdialog" title={t('deleteOnly')} initialFocusRef={cancelRef} uncoveredFocusRef={cancelRef} onClose={onClose} actions={<>
      <button ref={cancelRef} type="button" className={quietButton} onClick={onClose}>{tCommon('cancel')}</button>
      <button type="button" className={dangerButton} onClick={onDelete}>{t('deleteOnly')}</button>
    </>}>
      <div className={box}>
        <Folder aria-hidden className={icon} strokeWidth={1.7} />
        <span className="min-w-0 [overflow-wrap:anywhere]">{folder.name}<span className="text-xs text-[#A6B4C9]"> · {t('packCount', { count })}</span></span>
      </div>
      {count > 0 && <>
        <div className={box}>
          <ArrowRight aria-hidden className={icon} strokeWidth={1.7} />
          <span className="flex-1">{t('packCount', { count })}</span>
          <Inbox aria-hidden className={icon} strokeWidth={1.7} />
          <span>{t('unfiled')}</span>
        </div>
        <p className="text-[#A6B4C9]">{t('packsKept')}</p>
      </>}
    </FolderDialog>
  );
}

/** One sentence and two ways on: a write or read that failed, or a list that changed. */
export function FolderProblemDialog({ title, message, primary, secondary, onEscape }: {
  title: string;
  message: string;
  primary: { label: string; onPress: () => void };
  secondary: { label: string; onPress: () => void };
  onEscape: () => void;
}) {
  const primaryRef = useRef<HTMLButtonElement>(null);
  return (
    <FolderDialog role="alertdialog" title={title} initialFocusRef={primaryRef} onClose={onEscape} actions={<>
      <button type="button" className={quietButton} onClick={secondary.onPress}>{secondary.label}</button>
      <button ref={primaryRef} type="button" className={primaryButton} onClick={primary.onPress}>{primary.label}</button>
    </>}>
      <p className="[&:lang(ko)]:break-keep">{message}</p>
    </FolderDialog>
  );
}
