export type BackupProgress = { phase: string; done: number; total: number };
export type BackupReport = {
  operation: 'create' | 'verify' | 'restore';
  folder: string;
  created: string;
  files: number;
  bytes: number;
  skipped: string[];
  counts: Record<string, number>;
  drafts: number;
  included: number;
};
