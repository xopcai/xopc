export type GlobalHitKind =
  | 'connector'
  | 'extension'
  | 'route'
  | 'project'
  | 'task'
  | 'session'
  | 'note'
  | 'calendar_event'
  | 'automation'
  | 'local_app'
  | 'agent'
  | 'file'
  | 'command'
  | 'skill'
  | 'setting'
  | 'action';

export type GlobalHit = {
  kind: GlobalHitKind;
  id: string;
  title: string;
  subtitle?: string;
  /** Optional compact status badge (e.g. task phase, automation enabled/paused). */
  status?: string;
  /** Optional epoch ms timestamp for recency display. */
  updatedAt?: number;
  /** Lower is better. */
  rank: number;
  groupLabel: string;
  /** Used for secondary matching (aliases, path, etc.). */
  keywords?: string[];
  /** Execute the hit. */
  run: () => void;
};
