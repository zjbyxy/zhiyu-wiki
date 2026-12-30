import { mapCitations } from '../src/answer-citations';
import type { Answer } from '../src/intelligence-types';

export type HistoryTurn = { question: string; answer: string };
export const contextLimits = { turns: 6, characters: 12000, answerCharacters: 3000 };

// Input is newest first. Keep a contiguous suffix and whole question/answer pairs.
// Historical citation numbers belong to another evidence set and must not be reused.
export function chatContext(answers: Answer[]) {
  const history: HistoryTurn[] = [];
  let characters = 0,
    truncated = answers.length > contextLimits.turns;
  for (const answer of answers.slice(0, contextLimits.turns)) {
    const options = answer.choices?.length ? '\n可选条件：' + answer.choices.join('、') : '';
    const clean = mapCitations(answer.answer, () => '') + options;
    const text =
      clean.length > contextLimits.answerCharacters
        ? clean.slice(0, contextLimits.answerCharacters) + '\n（历史回答节选）'
        : clean;
    if (text !== clean) truncated = true;
    if (characters + answer.question.length + text.length > contextLimits.characters) {
      truncated = true;
      break;
    }
    history.unshift({ question: answer.question, answer: text });
    characters += answer.question.length + text.length;
  }
  return { history, truncated };
}
