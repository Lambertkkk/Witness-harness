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
  /(^|_)(API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS|PRIVATE_?KEY|ACCESS_?KEY|AUTH|KEY)(_|$)|^(AWS_|SSH_|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|NPM_CONFIG__AUTH|HUGGING_FACE_HUB_TOKEN|HF_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|DEEPSEEK_API_KEY|LONGCAT_API_KEY|HARNESS_API_KEY|KUBECONFIG|DATABASE_URL|MYSQL_PWD|PGPASSWORD|GPG_AGENT_INFO|SLACK_WEBHOOK_URL)/i;

/**
 * Value shapes that look like a credential, independent of the var name.
 * ADR 0045: the old `\b` before `-----BEGIN` made PEM private keys NEVER
 * match (`-` is a non-word character). Formats for AWS/GitHub/Google/GitLab/
 * npm/SendGrid/connection strings were missing entirely.
 */
const SECRET_VALUE =
  /(sk-[A-Za-z0-9_-]{12,}|ak[_-][A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|dop_v1_[a-f0-9]{40,}|SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{30,}|-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?|(?:postgres|postgresql|mysql|mongodb|redis|amqp)s?:\/\/[^:\s]+:[^@\s]+@[^\s]+)/g;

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
