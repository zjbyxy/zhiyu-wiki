import type { Evidence } from './intelligence-types';

// These are lexical cues to review in context, never an applicability judgment.
// Use the same hints when selecting evidence and preparing the model request.
const cues = [
  ['限制用语', /不得|严禁|禁止|不应|必须|方可|不允许|不可(?:以)?|应当|仅限|不宜|不准/],
  [
    '数值范围',
    /(?:至少|至多|超过|小于|大于|低于|高于|不满|不少于|上限|下限|达到|最多|最低|最高|净[宽高])[^。\n]{0,12}[0-9一二两三四五六七八九十]/
  ],
  [
    '条件或例外',
    /除外|例外|除[^。\n]{1,28}外|但[应需可在当如]|满足[^。\n]{1,24}条件|适用于|不适用|仅当|前提|如果|情形下|情况下/
  ],
  [
    '可选做法',
    /(?<!不|严禁|禁止|不得|不应|不可|不可以|不能)(?:可(?:以)?(?:采用|通过|改为|改用|使用|申请|选择|设置|提交)|替代|改用|改为|办理流程|操作步骤)/
  ],
  ['术语解释', /是指|指的是|定义为|称为|指[：:]|特指/]
] as const;

export function passageHints(text: string) {
  return cues.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
}

export function answerEvidence(row: Evidence, includeHints: boolean) {
  const { id, path, location, text, clauseMatch, clauseLabel } = row;
  const hints = includeHints ? passageHints(text) : [];
  return { id, path, location, text, clauseMatch, clauseLabel, ...(hints.length ? { hints } : {}) };
}
