export const modelProviders = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    model: 'deepseek-flash',
    baseUrl: 'https://api.deepseek.com',
    note: 'DeepSeek 官方 API',
    docs: 'https://api-docs.deepseek.com/'
  },
  {
    id: 'qwen',
    name: '通义千问',
    model: 'qwen-plus',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    note: '阿里云百炼 · 北京地域 API 密钥',
    docs: 'https://help.aliyun.com/en/model-studio/compatibility-of-openai-with-dashscope'
  },
  {
    id: 'kimi',
    name: 'Kimi',
    model: 'kimi-k3.1-pro',
    baseUrl: 'https://api.moonshot.cn/v1',
    note: 'Kimi 开放平台 · 国内 API',
    docs: 'https://platform.kimi.com/docs/get-api-key'
  },
  {
    id: 'glm',
    name: '智谱 GLM',
    model: 'glm-5.4',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    note: '智谱开放平台 · 通用 API',
    docs: 'https://docs.bigmodel.cn/cn/guide/develop/openai/introduction'
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    model: 'MiniMax-M3.1-Flash',
    baseUrl: 'https://api.minimax.cn/v1',
    note: 'MiniMax 开放平台 · 国内 API',
    docs: 'https://platform.minimax.cn/docs/api-reference/text-openai-api'
  }
] as const;

// One canonical destination for both credential binding and actual requests.
export function completionEndpoint(base: string): string {
  const url = new URL(base.trim());
  if (url.username || url.password || url.search || url.hash)
    throw new Error('服务地址不能包含账号、查询参数或片段');
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('远程模型服务必须使用 HTTPS；本机服务可以使用 HTTP');
  const pathname = url.pathname.replace(/\/+$/, '');
  url.pathname = pathname + (pathname.endsWith('/chat/completions') ? '' : '/chat/completions');
  return url.toString();
}
export function sameModelService(a: string, b: string): boolean {
  try {
    return completionEndpoint(a) === completionEndpoint(b);
  } catch {
    return false;
  }
}
export function needsProviderKey(baseUrl: string) {
  return modelProviders.some((provider) => sameModelService(provider.baseUrl, baseUrl));
}
export function providerFor(baseUrl: string, model: string) {
  return modelProviders.find((p) => sameModelService(p.baseUrl, baseUrl) && p.model === model);
}
