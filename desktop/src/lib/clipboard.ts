/**
 * Copy text to the OS clipboard. Goes through the Electron main
 * process bridge first — renderer `navigator.clipboard` is subject
 * to the session permission handler and focus rules and silently
 * failed in this app (copy buttons appeared inert). Falls back to
 * the web API where no bridge exists. Returns success honestly so
 * callers can toast failures instead of pretending it worked.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.witness?.clipboardWrite) {
      await window.witness.clipboardWrite(text);
      return true;
    }
  } catch {
    /* fall through to the web API */
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
