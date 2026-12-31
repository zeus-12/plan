import { sessionFilePath } from "./sessions";

const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export function claudeStartCommand(opts: {
  encoded: string;
  sessionId: string;
  autoMode: boolean;
  focusView: boolean;
  disableAllHooks: boolean;
  followAppTheme: boolean;
}): string {
  const settings: Record<string, unknown> = {
    ...(opts.focusView ? { viewMode: "focus" } : {}),
    ...(opts.disableAllHooks ? { disableAllHooks: true } : {}),
    ...(opts.followAppTheme ? { theme: "auto" } : {}),
  };
  const flags =
    (opts.autoMode ? " --permission-mode auto" : "") +
    (Object.keys(settings).length > 0
      ? ` --settings ${shellQuote(JSON.stringify(settings))}`
      : "");
  const transcript = shellQuote(sessionFilePath(opts.encoded, opts.sessionId));
  return (
    `export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1 && ` +
    `if [ -f ${transcript} ]; ` +
    `then claude --resume ${opts.sessionId}${flags}; ` +
    `else claude --session-id ${opts.sessionId}${flags}; fi`
  );
}
