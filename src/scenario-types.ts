export type CheckRow = {
  name: string;
  question: string;
  status: 'pass' | 'check';
  detail: string;
  actual: string;
  elapsed?: number;
};
export type ScenarioReport = {
  mode: 'local' | 'model';
  model: string;
  requests: number;
  rows: CheckRow[];
  created: string;
  status: 'running' | 'complete' | 'cancelled' | 'failed';
  progress: string;
};
export const scenarioLimit = 6;
