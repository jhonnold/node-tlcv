/**
 * Text from a browser as one line of at most `maxLength` characters, or '' if it isn't a string. Line breaks and
 * other control characters become spaces: the text goes into logs and, for chat, into a line of the TLCS protocol.
 */
export function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, maxLength);
}
