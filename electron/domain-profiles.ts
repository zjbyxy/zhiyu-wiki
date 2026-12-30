import type { DomainProfileId, Evidence } from '../src/intelligence-types';
import { localChoices as buildingLocalChoices } from './clarification';
import { buildingTopic, retrievalTopic } from './relevance';

export type TopicConstraint = NonNullable<ReturnType<typeof buildingTopic>>;

export interface DomainProfile {
  id: DomainProfileId | (string & {});
  label: string;
  description: string;
  enableClauseLookup: boolean;
  enableScenarioRank: boolean;
  resolveTopic(query: string, customSynonyms?: string): TopicConstraint | undefined;
  localChoices(query: string, evidence: Evidence[]): string[];
}

const builtInProfiles: DomainProfile[] = [
  {
    id: 'auto',
    label: '自动识别（默认）',
    description: '按提问自动识别通用技术或标准规范意图，兼顾通用文档与条款编号精确检索。',
    enableClauseLookup: true,
    enableScenarioRank: true,
    resolveTopic: (query, customSynonyms) => retrievalTopic(query, customSynonyms),
    localChoices: (query, evidence) => buildingLocalChoices(query, evidence)
  },
  {
    id: 'general',
    label: '通用知识库（无领域偏向）',
    description: '关闭建筑规范词表、本地场景拦截与国标条号特化逻辑，适合任意个人笔记与研究资料。',
    enableClauseLookup: false,
    enableScenarioRank: false,
    resolveTopic: () => undefined,
    localChoices: () => []
  },
  {
    id: 'standards',
    label: '国家与行业标准（GB/JGJ 与建筑规范）',
    description: '显式启用 GB/JGJ 条号定位、跨版本条文对照、建筑意图加权与多场景澄清。',
    enableClauseLookup: true,
    enableScenarioRank: true,
    resolveTopic: (query, customSynonyms) => buildingTopic(query, customSynonyms),
    localChoices: (query, evidence) => buildingLocalChoices(query, evidence)
  }
];

const registry = new Map<string, DomainProfile>(builtInProfiles.map((p) => [p.id, p]));

export const DOMAIN_PROFILE_IDS: readonly DomainProfileId[] = ['auto', 'general', 'standards'];

export function isDomainProfileId(value: unknown): value is DomainProfileId {
  return typeof value === 'string' && DOMAIN_PROFILE_IDS.includes(value as DomainProfileId);
}

export function getDomainProfile(id?: string): DomainProfile {
  return (id && registry.get(id)) || registry.get('auto')!;
}

export function listDomainProfiles(): DomainProfile[] {
  return [...registry.values()];
}

export function registerDomainProfile(profile: DomainProfile): () => void {
  if (!profile.id || typeof profile.id !== 'string') throw new Error('领域预设必须提供唯一 id');
  const previous = registry.get(profile.id);
  registry.set(profile.id, profile);
  return () => {
    if (previous) registry.set(profile.id, previous);
    else registry.delete(profile.id);
  };
}
