export type PreviewSink = (text: string) => void;

// Decode only the top-level "answer" string. Never expose the protocol envelope,
// reasoning fields, choices, or an unfinished JSON escape to the renderer.
export class AnswerPreview {
  private depth = 0;
  private inString = false;
  private keyExpected = false;
  private afterKey = false;
  private valueExpected = false;
  private writing = false;
  private finished = false;
  private escape = '';
  private key = '';
  private text = '';
  private sent = 0;

  feed(fragment: string, show: PreviewSink) {
    for (const ch of fragment) {
      if (this.finished) break;
      if (!this.inString) {
        if (/\s/.test(ch)) continue;
        if (ch === '"') {
          this.inString = true;
          this.writing = this.depth === 1 && this.valueExpected;
          this.key = '';
        } else if (ch === '{' || ch === '[') {
          this.depth++;
          this.keyExpected = this.depth === 1 && ch === '{';
        } else if (ch === '}' || ch === ']') this.depth--;
        else if (ch === ',') this.keyExpected = this.depth === 1;
        this.valueExpected = ch === ':' && this.afterKey;
        this.afterKey = false;
        continue;
      }
      let decoded = ch;
      if (this.escape) {
        this.escape += ch;
        if (this.escape[1] === 'u' && this.escape.length < 6) continue;
        try {
          decoded = JSON.parse('"' + this.escape + '"');
        } catch {
          throw Error('回答含有无效的转义字符，请重试');
        }
        this.escape = '';
      } else if (ch === '\\') {
        this.escape = ch;
        continue;
      } else if (ch === '"') {
        this.inString = false;
        if (this.writing) {
          this.finished = true;
          break;
        }
        this.afterKey = this.keyExpected && this.key === 'answer';
        this.keyExpected = false;
        continue;
      }
      if (this.keyExpected && this.key.length < 8) this.key += decoded;
      if (this.writing) {
        this.text += decoded;
        if (this.text.length > 50000) throw Error('问答返回内容过长');
      }
    }
    const end = this.text.length - (/[\uD800-\uDBFF]$/.test(this.text) ? 1 : 0);
    if (end > this.sent) {
      show(this.text.slice(this.sent, end));
      this.sent = end;
    }
  }
}

// Chat Completions SSE. Decode UTF-8 across network boundaries and dispatch
// only at a blank line, including when CRLF itself spans two chunks.
export async function readChatStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  show: PreviewSink
) {
  const decoder = new TextDecoder('utf-8', { fatal: true }),
    preview = new AnswerPreview();
  let pending = '',
    content = '',
    bytes = 0,
    ended = false,
    stopped = false;
  const lines: string[] = [];
  function dispatch() {
    if (!lines.length) return;
    const payload = lines.join('\n').trim();
    lines.length = 0;
    if (!payload) return;
    if (payload === '[DONE]') {
      ended = true;
      return;
    }
    let item: any;
    try {
      item = JSON.parse(payload);
    } catch {
      throw Error('流式数据格式无效，请重试或关闭流式回答');
    }
    if (item?.error) throw Error('模型服务在生成中返回错误，请重试');
    if (!Array.isArray(item?.choices)) throw Error('服务未返回兼容的流式回答');
    const choice = item.choices.find((c: any) => c?.index == null || c.index === 0);
    if (!choice) return; // usage events can have an empty choices array
    const reason = choice.finish_reason;
    if (reason === 'length') throw Error('模型输出被截断，请缩小问题范围');
    if (reason && reason !== 'stop') throw Error('模型未正常完成回答，请重试');
    const fragment = choice.delta?.content;
    if (fragment != null && typeof fragment !== 'string') throw Error('流式回答内容无效');
    if (fragment) {
      if (stopped) throw Error('流式回答结束后收到了额外内容');
      content += fragment;
      preview.feed(fragment, show);
    }
    if (reason === 'stop') stopped = true;
  }
  function line(value: string) {
    if (!value) dispatch();
    else if (value.startsWith('data:')) lines.push(value.slice(5).replace(/^ /, ''));
  }
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (!ended) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        pending += decoder.decode();
        if (pending) line(pending.replace(/\r$/, ''));
        dispatch();
        break;
      }
      bytes += value.byteLength;
      if (bytes > 8000000) throw Error('流式响应超过安全大小');
      const resume = pending.endsWith('\r') ? pending.length - 1 : pending.length;
      pending += decoder.decode(value, { stream: true });
      let start = 0;
      for (let i = resume; i < pending.length && !ended; i++) {
        if (pending[i] !== '\n' && pending[i] !== '\r') continue;
        if (pending[i] === '\r' && i === pending.length - 1) break;
        line(pending.slice(start, i));
        if (pending[i] === '\r' && pending[i + 1] === '\n') i++;
        start = i + 1;
      }
      pending = pending.slice(start);
      if (pending.length > 500000) throw Error('流式事件过长');
    }
    if (!ended && !stopped) throw Error('回答传输中断，未保存本轮回答，请重试');
    if (!content.trim()) throw Error('模型没有返回回答正文，可尝试关闭流式回答');
    return content;
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
  }
}
