import { completionEndpoint, sameModelService } from '../src/model-providers';
export type StoredModelSettings = {
  baseUrl: string;
  model: string;
  encryptedKey?: string;
  consent: boolean;
};
export function updateModelSettings(
  current: StoredModelSettings,
  input: { baseUrl: unknown; model: unknown; key: unknown; consent: unknown },
  encrypt: (plain: string) => string
): StoredModelSettings {
  const { baseUrl, model, key, consent } = input;
  if (
    typeof baseUrl !== 'string' ||
    typeof model !== 'string' ||
    typeof key !== 'string' ||
    model.length > 200 ||
    key.length > 8000
  )
    throw new Error('无效模型设置');
  completionEndpoint(baseUrl);
  // Blank key retains a credential only for precisely the same API destination.
  const encryptedKey = key.trim()
    ? encrypt(key.trim())
    : sameModelService(current.baseUrl, baseUrl)
      ? current.encryptedKey
      : undefined;
  return { baseUrl: baseUrl.trim(), model: model.trim(), consent: consent === true, encryptedKey };
}
