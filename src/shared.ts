// Optional fields preserve older caches; new parses attach stable identities and locators.
export type SourceBlock = {
  text: string;
  location: string;
  id?: string;
  kind?: 'text' | 'table' | 'image';
  locator?: { page?: number; paragraph?: number; startLine?: number; endLine?: number };
  assetId?: string;
  table?: { rows: { text: string; colspan: number; merge?: 'start' | 'continue' }[][] };
};
export type Source = {
  path: string;
  name: string;
  size: number;
  error?: string;
  needsVision?: boolean;
  ingest?: {
    status: 'current' | 'changed' | 'unknown';
    reason: string;
    date: string;
    summaries: string[];
  };
};
export type Extracted = {
  path: string;
  blocks: SourceBlock[];
  warnings: string[];
  schemaVersion?: number;
  parserVersion?: string;
  sourceHash?: string;
  assets?: { id: string; path: string; mediaType: string; location: string }[];
};
export type Page = {
  path: string;
  title: string;
  content: string;
  hash: string;
  links: string[];
  updated: number;
};
export type Change = {
  sources?: string[];
  path: string;
  before: string | null;
  after: string;
  baseHash: string;
  reason: string;
  accepted: boolean;
};
export type TaskStatus =
  'queued' | 'parsing' | 'generating' | 'review' | 'completed' | 'failed' | 'cancelled';
export type Task = {
  id: string;
  kind: 'ingest' | 'synthesis';
  sources: string[];
  sourceHashes?: Record<string, string>;
  visualHashes?: Record<string, string>;
  status: TaskStatus;
  progress: string;
  created: string;
  changes: Change[];
  warnings: string[];
  error?: string;
  transactionId?: string;
};
export type Transaction = {
  id: string;
  date: string;
  label: string;
  status: string;
  paths: string[];
};
export type LibraryInfo = {
  root: string;
  name: string;
  pages: Page[];
  sources: Source[];
  tasks: Task[];
  transactions: Transaction[];
  warnings: string[];
  rules: string;
};
export type Settings = {
  baseUrl: string;
  model: string;
  hasKey: boolean;
  consent: boolean;
  testedAt?: string;
};
export type Boot = { recent: string[]; settings: Settings; version: string };
export type Invoke = (method: string, args?: unknown) => Promise<any>;
declare global {
  interface Window {
    wiki: { invoke: Invoke };
  }
}
