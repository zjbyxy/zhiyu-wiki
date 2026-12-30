const repo = 'zjbyxy/zhiyu-wiki';
export const releasesPage = 'https://github.com/' + repo + '/releases';

function versionParts(value: unknown) {
  const match =
    typeof value === 'string' &&
    /^v?(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/.exec(value);
  return match ? match.slice(1).map(Number) : null;
}

function compare(a: number[], b: number[]) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

// The project uses numeric tags and GitHub's prerelease flag for beta builds.
export function selectRelease(data: unknown, current: string, beta: boolean) {
  const installed = versionParts(current);
  if (!Array.isArray(data) || !installed) throw Error('无法识别版本信息，请到发布页核对。');
  const releases = data
    .flatMap((item) => {
      const version = versionParts(item?.tag_name);
      if (
        !version ||
        item.draft !== false ||
        typeof item.prerelease !== 'boolean' ||
        (!beta && item.prerelease)
      )
        return [];
      const filename = 'LLM-Wiki-' + version.join('.') + '-x64-Setup.exe';
      const installer =
        Array.isArray(item.assets) &&
        item.assets.some(
          (asset: any) => asset?.name === filename && asset.state === 'uploaded' && asset.size > 0
        );
      return [{ version, installer, filename, beta: item.prerelease as boolean }];
    })
    .sort((a, b) => compare(b.version, a.version));
  const available = releases.find((r) => r.installer && compare(r.version, installed) > 0);
  return {
    latest: releases[0]?.version.join('.') || null,
    sourceOnly: !!releases.length && !releases[0].installer,
    update: available
      ? { version: available.version.join('.'), filename: available.filename, beta: available.beta }
      : null
  };
}

export async function checkUpdates(current: string, beta: boolean) {
  const response = await fetch('https://api.github.com/repos/' + repo + '/releases?per_page=100', {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Zhiyu-Wiki' }
  }).catch(() => {
    throw Error('无法连接 GitHub，请检查网络或稍后重试。离线功能可照常使用。');
  });
  if ([403, 429].includes(response.status))
    throw Error('GitHub 暂时限制了请求，请稍后重试或直接查看发布页。');
  if (!response.ok) throw Error('GitHub 响应异常，请稍后重试。');
  return selectRelease(await response.json().catch(() => null), current, beta);
}

export const localService = 'http://127.0.0.1:11434';
export async function discoverChatModels() {
  const signal = AbortSignal.timeout(6000);
  const options = { signal, redirect: 'error' as const };
  const tags = await fetch(localService + '/api/tags', options).catch(() => null);
  if (!tags?.ok) throw Error('未连上本机 Ollama。请先启动 Ollama，再重试。');
  const data = await tags.json().catch(() => null);
  if (!Array.isArray(data?.models)) throw Error('无法读取 Ollama 模型列表，请检查服务。');
  const names = new Set<string>();
  for (const model of data.models) {
    if (
      typeof model?.name !== 'string' ||
      !model.name ||
      model.name.length > 200 ||
      model.remote_host ||
      model.remote_model ||
      /[-:]cloud(?:$|:)/i.test(model.name)
    )
      continue;
    names.add(model.name);
  }
  const pending = [...names].slice(0, 64);
  const models: string[] = [];
  let skipped = names.size - pending.length;
  async function worker() {
    while (pending.length && !signal.aborted) {
      const name = pending.shift()!;
      try {
        const response = await fetch(localService + '/api/show', {
          ...options,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: name })
        });
        const info = response.ok && (await response.json());
        if (!Array.isArray(info?.capabilities)) skipped++;
        else if (
          !info.remote_host &&
          !info.remote_model &&
          info.capabilities.includes('completion')
        )
          models.push(name);
      } catch {
        skipped++;
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return { models: models.sort(), skipped: skipped + pending.length };
}
