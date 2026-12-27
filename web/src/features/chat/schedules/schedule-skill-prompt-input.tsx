import * as Popover from '@radix-ui/react-popover';
import { resolveSkillPresentation } from '@xopcai/composer-core/skill-localization';
import { Sparkles } from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import useSWR from 'swr';

import { Skeleton } from '@/components/ui/skeleton';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import {
  agentRuntimeModelsSwrKey,
  fetchAgentRuntimeModelsCached,
} from '@/features/chat/api/registry-api';
import { insertComposerText } from '@/features/chat/composer/composer-editor-scroll';
import {
  applyWireToEditor,
  getWireCaretOffset,
  handleComposerBackspace,
  listSkillNamesInWire,
  normalizeOrphanComposerDom,
  serializeEditorToWire,
  setComposerExternalTokens,
  stripLoneBrowserEmptyBr,
  updateComposerSkillLabels,
} from '@/features/chat/composer/composer-editor-wire';
import type { ComposerCapabilities } from '@/features/chat/composer/composer-capabilities';
import { applyExternalLeadingToken, replaceRange } from '@/features/chat/composer/palette-item-handlers';
import { syncComposerPlaceholderClass } from '@/features/chat/composer/use-composer-editor';
import {
  clearChatSkillsCache,
  getChatSkillsCached,
  type ChatSkillEntry,
} from '@/features/chat/palette/command-palette-api';
import {
  EMPTY_EXTERNAL_WIRE_TOKENS,
  externalWireTokensFromCommands,
  findLeadingExternalWireTokenRange,
  useExternalWireTokens,
} from '@/features/chat/palette/external-wire-tokens';
import { skillWireTokenRe } from '@/features/chat/palette/skill-wire-pattern';
import { detectSlashRange } from '@/features/chat/palette/use-command-palette';
import { useSkillLabel } from '@/features/chat/palette/use-skill-label';
import { parseLeadingSlashCommand } from '@/features/chat/session/slash-command-semantics';
import { isSkillCatalogConfigReload } from '@/features/gateway/config-reload-event';
import type { ExternalRuntimeCommand } from '@/features/settings/types/agent-gateway';
import { cn } from '@/lib/cn';
import { useResolvedPopoverPortalContainer } from '@/lib/settings-shell-layer-context';

const SKILL_ONLY_CAPABILITIES: Readonly<ComposerCapabilities> = {
  commands: false,
  skills: true,
  agentSwitch: false,
};

export interface ScheduleSkillOption {
  canonicalName: string;
  displayName: string;
  description: string;
  aliases: string[];
  searchTerms: string[];
  source?: string;
  /** Wire prefix used on insertion: `/skill:` for built-in agents, `/` for external agents. */
  wirePrefix?: '/skill:' | '/';
}

export function mapAvailableScheduleSkills(
  skills: readonly ChatSkillEntry[] | undefined,
  language: 'en' | 'zh',
): ScheduleSkillOption[] {
  if (!skills?.length) return [];
  const options: ScheduleSkillOption[] = [];
  for (const skill of skills) {
    if (!skill.enabled || !skill.availableForCurrentAgent) continue;
    const presentation = resolveSkillPresentation(skill, language);
    options.push({
      canonicalName: skill.name,
      displayName: presentation.displayName,
      description: presentation.description,
      aliases: presentation.aliases,
      searchTerms: presentation.searchTerms,
      source: skill.source,
      wirePrefix: '/skill:',
    });
  }
  return options;
}

export function mapExternalScheduleSkills(
  commands: readonly ExternalRuntimeCommand[] | undefined,
  runtimeLabel: string,
): ScheduleSkillOption[] {
  if (!commands?.length) return [];
  const seen = new Set<string>();
  const options: ScheduleSkillOption[] = [];
  for (const cmd of commands) {
    const name = cmd.name.trim().replace(/^\/+/, '');
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    options.push({
      canonicalName: name,
      displayName: name,
      description: cmd.description || `${runtimeLabel} ${cmd.source}`,
      aliases: [],
      searchTerms: [cmd.source],
      source: runtimeLabel,
      wirePrefix: '/',
    });
  }
  return options;
}

function rankSkillOption(option: ScheduleSkillOption, query: string): number | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const display = option.displayName.toLowerCase();
  const canonical = option.canonicalName.toLowerCase();
  if (display === needle || canonical === needle) return 0;
  if (option.aliases.some((a) => a.toLowerCase() === needle)) return 1;
  if (display.startsWith(needle) || canonical.startsWith(needle)) return 2;
  if (option.aliases.some((a) => a.toLowerCase().startsWith(needle))) return 3;
  if (display.includes(needle) || canonical.includes(needle)) return 4;
  if (option.aliases.some((a) => a.toLowerCase().includes(needle))) return 5;
  if (option.description.toLowerCase().includes(needle)) return 10;
  if (option.searchTerms.some((term) => term.toLowerCase().includes(needle))) return 11;
  return null;
}

export function filterScheduleSkills(
  options: readonly ScheduleSkillOption[],
  query: string,
  wireValue: string,
): ScheduleSkillOption[] {
  const alreadyPicked = listSkillNamesInWire(wireValue);
  const leadingSlash = parseLeadingSlashCommand(wireValue);
  const scored: Array<{ option: ScheduleSkillOption; rank: number }> = [];
  for (const option of options) {
    if (alreadyPicked.has(option.canonicalName)) continue;
    if (option.wirePrefix === '/' && leadingSlash?.name === option.canonicalName.toLowerCase()) continue;
    const rank = rankSkillOption(option, query);
    if (rank !== null) scored.push({ option, rank });
  }
  scored.sort((a, b) => (
    a.rank !== b.rank
      ? a.rank - b.rank
      : a.option.displayName.localeCompare(b.option.displayName)
  ));
  return scored.map((item) => item.option);
}

/**
 * Insert a skill wire token (`/skill:<name> ` for built-in agents, or leading `/<name> `
 * for external runtimes) either by replacing an active `/` slash range or from `+ Skill`.
 */
export function insertSkillTokenInWire(params: {
  wire: string;
  skillName: string;
  slashRange?: { start: number; end: number } | null;
  caretOffset?: number;
  wirePrefix?: '/skill:' | '/';
}): { nextWire: string; nextCaret: number } {
  const { wire, skillName, slashRange, caretOffset, wirePrefix = '/skill:' } = params;
  if (wirePrefix === '/') {
    const token = `/${skillName} `;
    if (slashRange) {
      const { nextText, caretOffset: nextCaret } = applyExternalLeadingToken(wire, slashRange, token);
      return { nextWire: nextText, nextCaret };
    }
    const trimmedStart = wire.trimStart();
    const tokenLower = `/${skillName.toLowerCase()}`;
    if (trimmedStart.toLowerCase() === tokenLower || trimmedStart.toLowerCase().startsWith(`${tokenLower} `)) {
      return { nextWire: wire, nextCaret: Math.min(caretOffset ?? wire.length, wire.length) };
    }
    const nextWire = trimmedStart ? `${token}${trimmedStart}` : token;
    return { nextWire, nextCaret: token.length };
  }
  const token = `/skill:${skillName} `;
  if (slashRange) {
    const nextWire = replaceRange(wire, slashRange.start, slashRange.end, token);
    return { nextWire, nextCaret: slashRange.start + token.length };
  }
  const trimmedStart = wire.trimStart();
  if (!trimmedStart.startsWith('/skill:')) {
    const nextWire = trimmedStart ? `${token}${trimmedStart}` : token;
    return { nextWire, nextCaret: token.length };
  }
  const safeOffset = Math.max(0, Math.min(caretOffset ?? wire.length, wire.length));
  const before = wire.slice(0, safeOffset);
  const after = wire.slice(safeOffset);
  const leadingSpace = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trailingSpace = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  const insert = `${leadingSpace}/skill:${skillName}${trailingSpace || ' '}`;
  const nextWire = `${before}${insert}${after}`;
  return { nextWire, nextCaret: before.length + insert.length };
}

function highlightMatch(text: string, query: string): ReactNode {
  const needle = query.trim().toLowerCase();
  if (!needle) return text;
  const idx = text.toLowerCase().indexOf(needle);
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="font-semibold text-accent-fg">{text.slice(idx, idx + needle.length)}</span>
      {text.slice(idx + needle.length)}
    </>
  );
}

/**
 * Renders stored schedule prompts for end users with localized skill pills instead of raw `/skill:<id>` syntax.
 */
export function SchedulePromptText({
  text,
  conversationId,
  agentId,
  className,
}: {
  text: string;
  conversationId?: string | null;
  agentId?: string;
  className?: string;
}) {
  const externalTokens = useExternalWireTokens(agentId, { forceKind: 'skill', fetchIfMissing: false });
  const segments = useMemo(() => {
    const out: Array<{ kind: 'text'; text: string } | { kind: 'skill'; name: string; external?: boolean }> = [];
    const extHit = findLeadingExternalWireTokenRange(text, externalTokens, { allowSkill: true, allowCommand: false });
    let lastIndex = 0;
    if (extHit) {
      if (extHit.start > 0) {
        out.push({ kind: 'text', text: text.slice(0, extHit.start) });
      }
      out.push({ kind: 'skill', name: extHit.name, external: true });
      lastIndex = extHit.end;
    }
    const re = skillWireTokenRe();
    re.lastIndex = lastIndex;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (match.index > lastIndex) {
        out.push({ kind: 'text', text: text.slice(lastIndex, match.index) });
      }
      if (match[1]) out.push({ kind: 'skill', name: match[1] });
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
      out.push({ kind: 'text', text: text.slice(lastIndex) });
    }
    return out;
  }, [text, externalTokens]);

  const hasSkill = segments.some((seg) => seg.kind === 'skill');
  const hasNativeSkill = segments.some((seg) => seg.kind === 'skill' && !seg.external);
  const resolveSkillLabel = useSkillLabel(agentId, conversationId, hasNativeSkill);

  if (!hasSkill) {
    return <span className={className}>{text}</span>;
  }

  return (
    <span className={cn('inline whitespace-pre-wrap break-words', className)}>
      {segments.map((seg, idx) =>
        seg.kind === 'skill' ? (
          <span
            key={`skill-${seg.name}-${idx}`}
            className="chat-skill-pill mx-0.5 !px-1.5 !py-0 align-baseline !text-[11px] !leading-4"
            title={seg.name}
          >
            {seg.external ? `/${seg.name}` : resolveSkillLabel(seg.name)}
          </span>
        ) : (
          <Fragment key={`text-${idx}`}>{seg.text}</Fragment>
        ),
      )}
    </span>
  );
}

export function ScheduleSkillPromptInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  conversationId,
  agentId,
  language,
  minRows = 3,
  disabled = false,
  headerLeft,
}: {
  value: string;
  onChange: (nextWire: string) => void;
  placeholder: string;
  ariaLabel: string;
  conversationId: string;
  agentId?: string;
  language: 'en' | 'zh';
  minRows?: number;
  disabled?: boolean;
  headerLeft?: ReactNode;
}) {
  const zh = language === 'zh';
  const listId = useId();
  const editorRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);

  const lastEmittedWireRef = useRef<string | null>(null);
  const valueRef = useRef(value);
  const cursorRef = useRef(value.length);
  const isComposingRef = useRef(false);

  const [cursor, setCursor] = useState(value.length);
  const [isComposing, setIsComposing] = useState(false);
  const [dismissedSlashStart, setDismissedSlashStart] = useState<number | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  valueRef.current = value;

  const portalContainer = useResolvedPopoverPortalContainer(anchorEl);
  const resolveSkillLabel = useSkillLabel(agentId, conversationId, true);

  const normalizedAgentId = agentId?.trim().toLowerCase() || '';
  const { data: chatAgents } = useSWR(
    ['schedule-skill-agents'],
    () => fetchChatAgents(),
    { revalidateOnFocus: false, dedupingInterval: 30_000, shouldRetryOnError: false },
  );
  const externalAgent = useMemo(
    () =>
      normalizedAgentId
        ? chatAgents?.items.find((item) => item.id === normalizedAgentId && Boolean(item.execution))
        : undefined,
    [chatAgents?.items, normalizedAgentId],
  );

  const { data: skillsPayload, isLoading: builtInSkillsLoading, mutate: mutateBuiltInSkills } = useSWR(
    externalAgent ? null : ['schedule-skill-picker', normalizedAgentId || 'main', conversationId],
    () => getChatSkillsCached(agentId, conversationId),
    { revalidateOnFocus: false, dedupingInterval: 30_000, shouldRetryOnError: false },
  );

  useEffect(() => {
    if (externalAgent) return;
    const onConfigReload = (event: Event) => {
      if (!isSkillCatalogConfigReload((event as CustomEvent<unknown>).detail)) return;
      clearChatSkillsCache(agentId);
      void mutateBuiltInSkills();
    };
    window.addEventListener('config-reload', onConfigReload);
    return () => window.removeEventListener('config-reload', onConfigReload);
  }, [agentId, externalAgent, mutateBuiltInSkills]);

  const { data: externalRuntimeData, isLoading: externalSkillsLoading } = useSWR(
    externalAgent ? agentRuntimeModelsSwrKey(externalAgent.id) : null,
    ([, id]) => fetchAgentRuntimeModelsCached(id),
    { revalidateOnFocus: false, dedupingInterval: 30_000, shouldRetryOnError: false },
  );

  const skillsLoading = externalAgent ? externalSkillsLoading : builtInSkillsLoading;

  const availableSkills = useMemo(
    () =>
      externalAgent
        ? mapExternalScheduleSkills(
            externalRuntimeData?.commands,
            externalRuntimeData?.runtimeLabel || externalAgent.name || externalAgent.id,
          )
        : mapAvailableScheduleSkills(skillsPayload?.skills, language),
    [externalAgent, externalRuntimeData?.commands, externalRuntimeData?.runtimeLabel, skillsPayload?.skills, language],
  );
  const externalTokens = useMemo(
    () => (externalAgent ? externalWireTokensFromCommands(externalRuntimeData?.commands, 'skill') : EMPTY_EXTERNAL_WIRE_TOKENS),
    [externalAgent, externalRuntimeData?.commands],
  );

  const slashRange = useMemo(
    () => (isComposing || disabled ? null : detectSlashRange(value, cursor)),
    [value, cursor, isComposing, disabled],
  );

  useEffect(() => {
    if (!slashRange || dismissedSlashStart !== slashRange.start) {
      setDismissedSlashStart(null);
    }
  }, [slashRange, dismissedSlashStart]);

  const pickerOpen = Boolean(slashRange && dismissedSlashStart !== slashRange.start);
  const activeQuery = slashRange?.query ?? '';

  const filteredSkills = useMemo(
    () => filterScheduleSkills(availableSkills, activeQuery, value),
    [availableSkills, activeQuery, value],
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [activeQuery, pickerOpen]);

  const clampedSelectedIndex = filteredSkills.length === 0
    ? 0
    : Math.min(selectedIndex, filteredSkills.length - 1);

  // Sync external `value` changes (initial mount, dialog reopen, prefill) into the contentEditable DOM.
  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if (lastEmittedWireRef.current === value) return;
    lastEmittedWireRef.current = value;
    updateComposerSkillLabels(el, resolveSkillLabel);
    applyWireToEditor(el, value, undefined, SKILL_ONLY_CAPABILITIES, externalTokens);
    syncComposerPlaceholderClass(el, value);
    cursorRef.current = value.length;
    setCursor(value.length);
  }, [value, resolveSkillLabel, externalTokens]);

  // Upgrade external skill pills once external runtime commands load.
  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    setComposerExternalTokens(el, externalTokens);
    if (isComposing) return;
    const wire = valueRef.current;
    const focused = document.activeElement === el;
    const caret = focused ? getWireCaretOffset(el) : undefined;
    if (focused && caret !== undefined && /^\s*\/[^\s]+$/.test(wire) && caret === wire.length) return;
    const hasRenderedExternalPill = Boolean(el.querySelector('[data-external-skill]'));
    if (!wire.includes('/') && !hasRenderedExternalPill) return;
    applyWireToEditor(el, wire, caret, SKILL_ONLY_CAPABILITIES, externalTokens);
    syncComposerPlaceholderClass(el, wire);
  }, [externalTokens, isComposing]);

  // Refresh localized pill labels once skill metadata loads or language switches.
  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el || isComposing) return;
    updateComposerSkillLabels(el, resolveSkillLabel);
  }, [resolveSkillLabel, isComposing]);

  // Pill-aware Backspace via beforeinput (matches ChatComposerInput).
  useEffect(() => {
    const el = editorRef.current;
    if (!el || disabled) return;
    const beforeInput = (event: InputEvent) => {
      if (
        event.inputType !== 'deleteContentBackward'
        || !event.cancelable
        || event.isComposing
        || isComposingRef.current
      ) {
        return;
      }
      if (handleComposerBackspace(el)) event.preventDefault();
    };
    el.addEventListener('beforeinput', beforeInput);
    return () => el.removeEventListener('beforeinput', beforeInput);
  }, [disabled]);

  // Keep caret offset synced when navigating with clicks or arrow keys while slash picker is active.
  useEffect(() => {
    const el = editorRef.current;
    if (!el || disabled) return;
    const syncCaret = () => {
      if (document.activeElement !== el) return;
      const next = getWireCaretOffset(el);
      cursorRef.current = next;
      setCursor(next);
    };
    document.addEventListener('selectionchange', syncCaret);
    return () => document.removeEventListener('selectionchange', syncCaret);
  }, [disabled]);

  // Scroll highlighted option into view inside the popover list.
  useEffect(() => {
    if (!pickerOpen || filteredSkills.length === 0) return;
    const row = document.getElementById(`${listId}-opt-${clampedSelectedIndex}`);
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [listId, pickerOpen, filteredSkills.length, clampedSelectedIndex]);

  const commitSkillSelection = useCallback(
    (option: ScheduleSkillOption) => {
      const el = editorRef.current;
      const { nextWire, nextCaret } = insertSkillTokenInWire({
        wire: valueRef.current,
        skillName: option.canonicalName,
        slashRange: pickerOpen ? slashRange : null,
        caretOffset: cursorRef.current,
        wirePrefix: option.wirePrefix,
      });
      lastEmittedWireRef.current = nextWire;
      valueRef.current = nextWire;
      cursorRef.current = nextCaret;
      setDismissedSlashStart(null);
      setCursor(nextCaret);
      onChange(nextWire);

      if (el) {
        updateComposerSkillLabels(el, resolveSkillLabel);
        applyWireToEditor(el, nextWire, nextCaret, SKILL_ONLY_CAPABILITIES, externalTokens);
        syncComposerPlaceholderClass(el, nextWire);
        el.focus({ preventScroll: true });
      }
    },
    [onChange, resolveSkillLabel, pickerOpen, slashRange, externalTokens],
  );

  const navigateList = useCallback(
    (dir: 'up' | 'down') => {
      if (filteredSkills.length === 0) return;
      setSelectedIndex((prev) => (
        dir === 'down'
          ? (prev + 1) % filteredSkills.length
          : (prev - 1 + filteredSkills.length) % filteredSkills.length
      ));
    },
    [filteredSkills.length],
  );

  const minHeightClass = minRows >= 4 ? 'min-h-[92px]' : 'min-h-[76px]';

  return (
    <div>
      {headerLeft ? <div className="mb-1.5">{headerLeft}</div> : null}

      <Popover.Root
        open={pickerOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && slashRange) {
            setDismissedSlashStart(slashRange.start);
          }
        }}
      >
        <Popover.Anchor asChild>
          <div
            ref={(node) => {
              anchorRef.current = node;
              setAnchorEl(node);
            }}
            className={cn(
              'rounded-xl border border-edge bg-surface-panel transition-[border-color,box-shadow] focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15',
              disabled && 'opacity-50',
            )}
          >
            <div
              ref={editorRef}
              role="textbox"
              aria-multiline="true"
              aria-label={ariaLabel}
              contentEditable={!disabled}
              suppressContentEditableWarning
              spellCheck
              data-placeholder={placeholder}
              className={cn(
                'composer-input composer-input-empty max-h-48 w-full overflow-y-auto px-3.5 py-2.5 text-[13px] leading-[1.65] text-fg focus:outline-none',
                '[&_.chat-skill-pill]:px-2 [&_.chat-skill-pill]:py-0 [&_.chat-skill-pill]:text-[12px] [&_.chat-skill-pill]:leading-5',
                minHeightClass,
              )}
              onInput={(e) => {
                const el = e.currentTarget;
                let wire = isComposingRef.current
                  ? serializeEditorToWire(el)
                  : normalizeOrphanComposerDom(el);
                const inputType = e.nativeEvent.inputType;
                if (
                  !isComposingRef.current
                  && inputType?.startsWith('delete')
                  && wire === '\n'
                  && stripLoneBrowserEmptyBr(el)
                ) {
                  wire = '';
                }
                syncComposerPlaceholderClass(el, wire, { composing: isComposingRef.current });
                const caret = getWireCaretOffset(el);
                lastEmittedWireRef.current = wire;
                valueRef.current = wire;
                cursorRef.current = caret;
                setCursor(caret);
                onChange(wire);
              }}
              onCompositionStart={() => {
                isComposingRef.current = true;
                setIsComposing(true);
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
                setIsComposing(false);
                queueMicrotask(() => {
                  const el = editorRef.current;
                  if (!el || isComposingRef.current) return;
                  let wire = normalizeOrphanComposerDom(el);
                  if (wire === '\n' && stripLoneBrowserEmptyBr(el)) {
                    wire = '';
                  }
                  syncComposerPlaceholderClass(el, wire);
                  const caret = getWireCaretOffset(el);
                  lastEmittedWireRef.current = wire;
                  valueRef.current = wire;
                  cursorRef.current = caret;
                  setCursor(caret);
                  onChange(wire);
                });
              }}
              onPaste={(e) => {
                const text = e.clipboardData.getData('text/plain');
                if (!text) return;
                e.preventDefault();
                insertComposerText(editorRef.current, text);
              }}
              onKeyDown={(e) => {
                if (isComposingRef.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                  return;
                }
                if (e.key === 'Backspace' && editorRef.current) {
                  if (handleComposerBackspace(editorRef.current)) {
                    e.preventDefault();
                    return;
                  }
                }
                if (pickerOpen) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    navigateList('down');
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    navigateList('up');
                    return;
                  }
                  if ((e.key === 'Enter' || e.key === 'Tab') && filteredSkills.length > 0) {
                    e.preventDefault();
                    commitSkillSelection(filteredSkills[clampedSelectedIndex]);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (slashRange) setDismissedSlashStart(slashRange.start);
                    return;
                  }
                }
              }}
            />
          </div>
        </Popover.Anchor>

        <Popover.Portal container={portalContainer ?? undefined}>
          <Popover.Content
            side="bottom"
            align="start"
            sideOffset={6}
            collisionPadding={12}
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onEscapeKeyDown={(e) => {
              e.stopPropagation();
              if (slashRange) setDismissedSlashStart(slashRange.start);
              editorRef.current?.focus({ preventScroll: true });
            }}
            onInteractOutside={(e) => {
              if (anchorRef.current?.contains(e.target as Node)) {
                e.preventDefault();
              }
            }}
            style={{
              width: anchorEl ? `${anchorEl.offsetWidth}px` : 'var(--radix-popover-trigger-width)',
            }}
            className="z-[165] flex max-h-60 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-popover outline-none"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-2.5 py-1.5 text-[11px] text-fg-subtle">
              <span>{zh ? '技能' : 'Skills'}</span>
              <span>{zh ? '↑↓ 选择 · Enter 插入' : '↑↓ move · Enter insert'}</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1" role="listbox" aria-label={zh ? '技能列表' : 'Skills'}>
              {skillsLoading && availableSkills.length === 0 ? (
                <div className="space-y-2 p-2">
                  {Array.from({ length: 4 }, (_, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <Skeleton className="size-3.5 shrink-0" />
                      <Skeleton className="h-3 w-24" />
                      <Skeleton className="h-3 flex-1" />
                    </div>
                  ))}
                </div>
              ) : filteredSkills.length === 0 ? (
                <div className="px-2.5 py-4 text-center text-xs text-fg-subtle">
                  {availableSkills.length === 0
                    ? (zh ? '当前助手暂无可用技能' : 'No skills available for this assistant')
                    : (zh ? '未找到匹配的技能' : 'No matching skills')}
                </div>
              ) : (
                filteredSkills.map((option, index) => {
                  const selected = index === clampedSelectedIndex;
                  return (
                    <button
                      key={option.canonicalName}
                      id={`${listId}-opt-${index}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setSelectedIndex(index)}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => commitSkillSelection(option)}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors',
                        selected
                          ? 'bg-surface-active text-fg'
                          : 'text-fg hover:bg-surface-hover',
                      )}
                    >
                      <Sparkles className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
                      <span className="shrink-0 font-medium text-fg">
                        {highlightMatch(option.displayName, activeQuery)}
                      </span>
                      {option.description ? (
                        <span className="min-w-0 flex-1 truncate text-[11px] text-fg-muted">
                          {highlightMatch(option.description, activeQuery)}
                        </span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
