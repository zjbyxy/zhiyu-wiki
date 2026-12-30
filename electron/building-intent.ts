// Retrieval hints only. A related expression is not a legal equivalence.
export const settings = [
  ['公建', '公共建筑'],
  ['住宅', '居住建筑'],
  ['办公楼', '办公建筑'],
  ['医院', '医疗建筑'],
  ['学校', '教学楼'],
  ['厂房'],
  ['仓库'],
  ['车库'],
  ['隧道'],
  ['商场', '商业建筑']
];
const counts = /几个|几处|几部|多少个|数量|只设一个/;
const measures: [RegExp, string[]][] = [
  [/多宽|几米宽|宽多少|宽度|净宽|宽要|宽不得/, ['净宽', '宽度']],
  [/多高|几米高|高多少|高度|净高|高不得/, ['净高', '高度']],
  [/多远|走多少米|隔多少米|相距|间距|距离|最远|隔开多远/, ['距离', '间距', '直线距离']],
  [counts, ['数量', '个数', '不少于', '不应少于', '一个', '两个']]
];
const objects: [RegExp, string[]][] = [
  [/消防车道|消防车通道/, ['消防车道', '消防车通道']],
  [/消防电梯|消防梯/, ['消防电梯', '消防梯']],
  [/安全出口|疏散出口/, ['安全出口', '疏散出口']],
  [/疏散通道/, ['疏散通道']],
  [/疏散走道/, ['疏散走道']],
  [/防烟楼梯间/, ['防烟楼梯间']],
  [/封闭楼梯间/, ['封闭楼梯间']],
  [/疏散楼梯/, ['疏散楼梯', '楼梯梯段']],
  [/楼梯|梯段|梯跑/, ['楼梯', '梯段', '梯跑']],
  [/疏散门/, ['疏散门']],
  [/防火门/, ['防火门']],
  [/疏散/, ['疏散']],
  [/防火间距/, ['防火间距']],
  [/无障碍坡道|轮椅坡道/, ['无障碍坡道', '轮椅坡道']]
];
const has = (text: string, group: string[]) => group.some((term) => text.includes(term));

export function buildingIntent(text: string) {
  const object = objects.find(([re]) => re.test(text))?.[1];
  if (!object) return;
  const metrics = measures.filter(([re]) => re.test(text));
  const stair = text.match(/封闭楼梯间|防烟楼梯间|楼梯间/)?.[0];
  const link = stair && object.includes('安全出口') && /穿|经过|通过|通往|直通|通向/.test(text);
  const detail = link ? [stair] : metrics.flatMap(([, terms]) => terms);
  if (!detail.length) return;
  const contexts = settings.filter((group) => has(text, group)).flat();
  const groups = [object, detail];
  // Keep the supplementary search small and allow multiple settings in a comparison.
  if (contexts.length && contexts.length <= 4) groups.push(contexts);
  const quantityOnly = !link && metrics.length === 1 && metrics[0][0] === counts;
  const includesAll = (value: string) =>
    has(value, object) &&
    has(value, detail) &&
    (!quantityOnly || /数量|个数|[0-9一二三四五六七八九十两]+[个处部]/.test(value));
  return {
    groups,
    score(body: string, heading: string) {
      if (includesAll(body)) {
        const sameLine = body.split(/[。；\n]/).some(includesAll);
        return sameLine ? 2.6 : 1.7;
      }
      if (includesAll(heading + ' ' + body)) return 1;
      if (!has(body + ' ' + heading, object)) return -1;
      return 0;
    },
    // Do not treat an unrelated dimension as a numeric answer to the question.
    conflicts(value: string) {
      return (
        !link &&
        metrics.length === 1 &&
        !quantityOnly &&
        has(value, object) &&
        !has(value, detail) &&
        /净宽|宽度|净高|高度|间距|距离|数量/.test(value) &&
        !/多宽|多高|多远|[宽高约距为]\d|详见|参见|见第|见表|\[\[/.test(value)
      );
    }
  };
}
