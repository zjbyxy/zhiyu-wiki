export type VisionSettings = {
  baseUrl: string;
  model: string;
  hasKey: boolean;
  consent: boolean;
  testedAt?: string;
};
export const emptyVision: VisionSettings = {
  baseUrl: '',
  model: '',
  hasKey: false,
  consent: false
};
export type VisualAsset = { id: string; location: string };
export type VisionNote = {
  source: string;
  assetId: string;
  sourceHash: string;
  location: string;
  text: string;
  accepted: boolean;
  model: string;
  created: string;
  revision: string;
};
export type VisionJob = {
  source?: string;
  assetId?: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  progress: string;
  error?: string;
};
