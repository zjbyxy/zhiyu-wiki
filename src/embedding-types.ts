export type VectorSummary = {
  total: number;
  indexed: number;
  pending: number;
  characters: number;
  batches: number;
  wiki: boolean;
  sources: boolean;
  ocr: boolean;
  checkedAt: string;
};
export type EmbeddingSettings = {
  baseUrl: string;
  model: string;
  hasKey: boolean;
  consent: boolean;
  testedAt?: string;
  dimensions?: number;
};
export const emptyEmbedding: EmbeddingSettings = {
  baseUrl: '',
  model: '',
  hasKey: false,
  consent: false
};
export type RetrievalTrace = {
  jointTerms?: string[];
  jointHits?: number;
  targets?: string[];
  clause?: string;
  topic?: string[];
  variants?: string[];
  references?: string[];
  neighbors?: number;
  reused?: number;
  updated?: number;
  requested: 'keyword' | 'hybrid';
  used: 'keyword' | 'hybrid';
  total: number;
  indexed: number;
  keywordCandidates: number;
  vectorCandidates: number;
  embeddingModel?: string;
};
export function embeddingEndpoint(base: string): string {
  const url = new URL(base.trim());
  if (url.username || url.password || url.search || url.hash)
    throw new Error('服务地址不能包含账号、查询参数或片段');
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('远程向量服务必须使用 HTTPS；本机服务可以使用 HTTP');
  const p = url.pathname.replace(/\/+$/, '');
  if (p.endsWith('/chat/completions'))
    throw new Error('请填写向量服务基础地址或 /embeddings 地址，不能使用聊天接口');
  url.pathname = p + (p.endsWith('/embeddings') ? '' : '/embeddings');
  return url.toString();
}
export function sameEmbeddingService(a: string, b: string) {
  try {
    return embeddingEndpoint(a) === embeddingEndpoint(b);
  } catch {
    return false;
  }
}
