import type { RetrievalTrace } from './embedding-types';
export type DomainProfileId = 'auto' | 'general' | 'standards';
export type RetrievalOptions = {
  domain?: DomainProfileId;
  synonyms?: string;
  mode: 'auto' | 'always' | 'never';
  topK: number;
  wiki: boolean;
  sources: boolean;
  ocr: boolean;
  engine?: 'keyword' | 'hybrid';
};
export const defaultRetrieval: RetrievalOptions = {
  domain: 'auto',
  mode: 'always',
  topK: 8,
  wiki: true,
  sources: true,
  ocr: false
};
export type Evidence = {
  clauseLabel?: string;
  clauseMatch?: 'numbered' | 'undated' | 'commentary' | 'mention';
  matchedBy?: 'keyword' | 'semantic' | 'both';
  origin?: 'reference' | 'neighbor';
  block?: number;
  offset?: number;
  id: number;
  path: string;
  title: string;
  location: string;
  text: string;
  hash: string;
  score: number;
};
export type AnswerStyle = 'natural' | 'concise' | 'professional';
export type Timings = {
  rewrite?: number;
  index?: number;
  warm?: boolean;
  keyword?: number;
  semantic?: number;
  retrieve?: number;
  generate?: number;
  first?: number;
  total: number;
};
export type SourceDifference = {
  kind: 'quantity' | 'permission';
  first: number;
  second: number;
  quotes: [string, string];
};
export type Answer = {
  differences?: SourceDifference[];
  selection?: { compare: boolean; focus?: { selected: string; others: string[] } };
  style?: AnswerStyle;
  timings?: Timings;
  choices?: string[];
  id: string;
  question: string;
  answer: string;
  evidence: Evidence[];
  citations: number[];
  warnings: string[];
  created: string;
  model: string;
  grounded: boolean;
  refused: boolean;
  conversationId?: string;
  searchQuery?: string;
  contextTurns?: number;
  contextTruncated?: boolean;
  retrieval?: RetrievalTrace;
};
export type Conversation = {
  id: string;
  title: string;
  created: string;
  updated: string;
  turns: number;
};
export type EvalCase = {
  question: string;
  expectedPaths: string[];
  keywords?: string[];
  expectRefusal?: boolean;
};
export type EvalRow = {
  question: string;
  recall: number | null;
  reciprocalRank: number | null;
  hit: boolean | null;
  paths: string[];
  answer?: Answer;
  keywordCoverage?: number;
  citationValidity?: number;
  refusalCorrect?: boolean;
  error?: string;
  judge?: { faithfulness: number; completeness: number; explanation: string };
  warnings: string[];
  retrieval?: RetrievalTrace;
};
export type EvalReport = {
  id: string;
  created: string;
  kind: 'retrieval' | 'quality' | 'deep';
  topK: number;
  model: string;
  options: RetrievalOptions;
  datasetHash: string;
  corpusHash?: string;
  rows: EvalRow[];
  elapsed: number;
  cancelled: boolean;
};
export type LiveTurn = {
  searchQuery?: string;
  jobId: string;
  conversationId: string;
  question: string;
  text: string;
  stream: boolean;
  evidence?: Evidence[];
  evidenceRevision?: number;
  provisional?: boolean;
};
export type IntelligenceJob = {
  id: string;
  kind: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  progress: string;
  error?: string;
  resultId?: string;
  warnings?: string[];
};
export type IntelligenceState = {
  retryQuestion?: string;
  options: RetrievalOptions;
  job?: IntelligenceJob;
  answers: Answer[];
  conversations: Conversation[];
  activeConversationId?: string;
  reports: EvalReport[];
  cases: EvalCase[];
  baseline?: string;
};
