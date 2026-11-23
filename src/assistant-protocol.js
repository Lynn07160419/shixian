const marker = /<\/?(?:tool_calls?|arg_(?:key|value))(?=[:>\s]|$)/i;
const prefixes = ['<tool_calls', '</tool_calls', '<tool_call', '</tool_call', '<arg_key', '</arg_key', '<arg_value', '</arg_value'];
export const hasProtocol = (text) => marker.test(text || '');

export function assistantText(text, { partial = false } = {}) {
  text = text || '';
  const start = text.search(marker);
  if (start >= 0) {
    const prefix = text.slice(0, start).trim();
    return partial ? prefix : [prefix, '这条回复没有生成完成，可以点「继续回复」重新整理。'].filter(Boolean).join('\n\n');
  }
  if (partial) {
    const from = text.lastIndexOf('<');
    if (from >= 0 && prefixes.some((prefix) => prefix.startsWith(text.slice(from).toLowerCase()))) return text.slice(0, from);
  }
  return text;
}
