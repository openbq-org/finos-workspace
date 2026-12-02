export function boundedJson(value: unknown, maxChars: number, space?: number): string | undefined {
  const tooLarge = Symbol();
  let remaining = maxChars;
  try {
    const text = JSON.stringify(value, (key, part: unknown) => {
      remaining -= key.length + (typeof part === "string" ? part.length : 1);
      if (remaining < 0 || (ArrayBuffer.isView(part) && part.byteLength > remaining)) throw tooLarge;
      return part;
    }, space);
    return text !== undefined && text.length <= maxChars ? text : undefined;
  } catch (error) {
    if (error === tooLarge || error instanceof RangeError) return undefined;
    throw error;
  }
}
