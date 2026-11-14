/**
 * Child-process environment hygiene + output redaction.
 *
 * Why: `loadConfig` loads the harness's `.env` into `process.env`, which also
 * holds the real DEEPSEEK_API_KEY / LONGCAT_API_KEY. A naive `spawn` without an
 * explicit `env` inherits the WHOLE environment, so any `bash` command or
 * model-generated `run_script` could `console.log(process.env)` and exfiltrate
 * secrets straight into the model's context. Verified live 2026-11-14.
 *
 * Policy (user decision): a DENY-LIST, not a strict allow-list. We keep the
 * user's normal environment (PATH, HOME, toolchains, venvs, git config) so real
 * workflows keep working, and strip only credential-shaped variables. Output
 * redaction is the second layer: even if a script finds another way to read a
 * secret, we mask it before it is fed back to the model.
 */

/** Variable names that must NEVER reach a child process. Case-insensitive. */
const DENY_NAME =
  /(^|_)(API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS|PRIVATE_?KEY|ACCESS_?KEY)(_|$)|^(AWS_|SSH_|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|HUGGING_FACE_HUB_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|DEEPSEEK_API_KEY|LONGCAT_API_KEY|HARNESS_API_KEY)/i;

/** Value shapes that look like a credential, independent of the var name. */
const SECRET_VALUE =
  /\b(sk-[A-Za-z0-9_-]{16,}|ak[_-][A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g;

/** Build a sanitized child environment. Keeps everything except deny-listed. */
export function cleanChildEnv(
  extra?: Record<string, string>,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (DENY_NAME.test(k)) continue;
    // Belt and braces: drop any value that itself looks like a credential,
    // even if the variable name is innocuous.
    if (SECRET_VALUE.test(v)) {
      SECRET_VALUE.lastIndex = 0; // global regex is stateful
      continue;
    }
    SECRET_VALUE.lastIndex = 0;
    out[k] = v;
  }
  return { ...out, ...extra };
}

/** Mask credential-shaped substrings in tool output before it reaches the model. */
export function redactSecrets(text: string): string {
  if (!text) return text;
  SECRET_VALUE.lastIndex = 0;
  return text.replace(SECRET_VALUE, (m) =>
    m.startsWith("-----") ? "[REDACTED PRIVATE KEY]" : "[REDACTED]",
  );
}
