/**
 * Trimming without regular expressions such as />+$/, whose run time grows with
 * the square of the input: a crafted email could keep the server busy for minutes.
 */

/** Remove any of `chars` from the end of `text`. */
export function trimEndChars(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}

/** "<id>" -> "id", also without the spaces around or inside the brackets. */
export function stripAngleBrackets(text: string): string {
  return trimEndChars(text.trim().replace(/^<+/, ''), '>').trim();
}
