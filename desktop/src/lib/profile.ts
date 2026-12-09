const KEY = "witness:profile-name";

/** Fired on `window` whenever the locally stored display name changes. */
export const PROFILE_CHANGED_EVENT = "witness:profile-changed";

/**
 * Local-only display name (no account/login system). Empty means "fall back
 * to the OS username, then to 本地用户" — see the sidebar identity row.
 */
export function getProfileName(): string {
  try {
    return (localStorage.getItem(KEY) ?? "").trim();
  } catch {
    return "";
  }
}

export function setProfileName(name: string): void {
  try {
    const trimmed = name.trim();
    if (trimmed) localStorage.setItem(KEY, trimmed);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage may be unavailable */
  }
  window.dispatchEvent(new Event(PROFILE_CHANGED_EVENT));
}
