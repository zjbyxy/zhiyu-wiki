export type ImportItem = {
  id: string;
  name: string;
  relative: string;
  size: number;
  status:
    | 'ready'
    | 'copying'
    | 'parsing'
    | 'completed'
    | 'duplicate'
    | 'skipped'
    | 'failed'
    | 'stored';
  target?: string;
  error?: string;
  warnings?: string[];
};
export type ImportBatch = {
  id: string;
  created: string;
  status: 'preview' | 'running' | 'paused' | 'completed' | 'partial';
  items: ImportItem[];
  progress: string;
  ocr?: boolean;
};
