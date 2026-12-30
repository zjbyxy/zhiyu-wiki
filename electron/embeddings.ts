import { embeddingEndpoint, sameEmbeddingService } from '../src/embedding-types';
export type StoredEmbedding = {
  baseUrl: string;
  model: string;
  encryptedKey?: string;
  consent: boolean;
  dimensions?: number;
  testedAt?: string;
};
export type EmbeddingConfig = Omit<StoredEmbedding, 'encryptedKey'> & { key: string };
export function updateEmbedding(
  current: StoredEmbedding,
  input: any,
  encrypt: (key: string) => string
): StoredEmbedding {
  if (
    !input ||
    typeof input.baseUrl !== 'string' ||
    typeof input.model !== 'string' ||
    !input.model.trim() ||
    input.model.length > 200 ||
    typeof input.key !== 'string' ||
    input.key.length > 8000
  )
    throw new Error('请填写有效向量服务地址、模型名称和密钥');
  embeddingEndpoint(input.baseUrl);
  const same = sameEmbeddingService(current.baseUrl, input.baseUrl);
  const changed =
    !same ||
    current.model !== input.model.trim() ||
    !!input.key.trim() ||
    current.consent !== (input.consent === true);
  return {
    baseUrl: input.baseUrl.trim(),
    model: input.model.trim(),
    consent: input.consent === true,
    encryptedKey: input.key.trim()
      ? encrypt(input.key.trim())
      : same
        ? current.encryptedKey
        : undefined,
    dimensions: changed ? undefined : current.dimensions,
    testedAt: changed ? undefined : current.testedAt
  };
}
export function normalizeVector(value: unknown, dimensions?: number): number[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > 4096 ||
    (dimensions !== undefined && value.length !== dimensions) ||
    value.some((v) => typeof v !== 'number' || !Number.isFinite(v))
  )
    throw new Error('向量返回维度或数值无效（支持 1–4096 维），请重新测试模型');
  const norm = Math.hypot(...value);
  if (!Number.isFinite(norm) || norm === 0) throw new Error('向量返回零向量或无效数值');
  return value.map((v) => v / norm);
}
export class EmbeddingRateLimit extends Error {
  constructor(readonly delayMs?: number) {
    super('向量服务限流，请稍后继续');
  }
}
function retryDelay(header: string | null) {
  if (!header) return;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}
export async function embed(
  config: EmbeddingConfig,
  input: string[],
  signal?: AbortSignal
): Promise<number[][]> {
  if (!config.consent || !config.model) throw new Error('请先配置向量模型并确认资料发送说明');
  if (!input.length || input.length > 16 || input.some((s) => !s.trim() || s.length > 4000))
    throw new Error('向量输入大小无效');
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(60000);
  let response: Response;
  try {
    response = await fetch(embeddingEndpoint(config.baseUrl), {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        'Content-Type': 'application/json',
        ...(config.key ? { Authorization: `Bearer ${config.key}` } : {})
      },
      body: JSON.stringify({ model: config.model, input, encoding_format: 'float' })
    });
  } catch {
    signal?.throwIfAborted();
    throw new Error('向量服务连接失败或超时，请检查网络及地址');
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429)
      throw new EmbeddingRateLimit(retryDelay(response.headers.get('retry-after')));
    throw new Error(
      [401, 403].includes(response.status)
        ? '向量服务鉴权失败，请检查密钥及权限'
        : `向量请求失败（HTTP ${response.status}）`
    );
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('向量服务返回空响应');
  let size = 0,
    raw = '';
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) throw new Error('向量响应超过 8 MB');
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
  } catch (e) {
    await reader.cancel().catch(() => {});
    signal?.throwIfAborted();
    throw new Error('向量响应读取失败或超出大小限制');
  }
  signal?.throwIfAborted();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('向量服务未返回有效 JSON');
  }
  if (!Array.isArray(data?.data) || data.data.length !== input.length)
    throw new Error('向量返回数量不匹配，当前批次未保存');
  const sorted = [...data.data].sort((a, b) => a?.index - b?.index);
  let dimensions = config.dimensions;
  return sorted.map((item, i) => {
    if (item?.index !== i) throw new Error('向量返回索引重复或缺失');
    const v = normalizeVector(item.embedding, dimensions);
    dimensions ??= v.length;
    return v;
  });
}
