import { sessionFilePath } from "./sessions";

const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export function claudeStartCommand(opts: {
  encoded: string;
  sessionId: string;
  autoMode: boolean;
  focusView: boolean;
}): string {
  const flags =
    (opts.autoMode ? " --permission-mode auto" : "") +
    (opts.focusView ? ` --settings '{"viewMode":"focus"}'` : "");
  const transcript = shellQuote(sessionFilePath(opts.encoded, opts.sessionId));
  return (
    `export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1 && ` +
    `if [ -f ${transcript} ]; ` +
    `then claude --resume ${opts.sessionId}${flags}; ` +
    `else claude --session-id ${opts.sessionId}${flags}; fi`
  );
}
