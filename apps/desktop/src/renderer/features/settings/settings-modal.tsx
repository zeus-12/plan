import { useEffect } from "react";
import { useSemanticDiffsEnabled } from "@/renderer/features/semantic/semantic-store";
import { cn } from "@plan/shared/lib/utils";
import { RangeSlider } from "@plan/shared/components/ui/range-slider";
import { Switch } from "@plan/shared/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@plan/shared/components/ui/select";
import {
  SOUND_OPTIONS,
  useNotificationSettings,
  type SoundId,
} from "@/renderer/features/sessions/notifications/notification-settings";
import { playSound } from "@/renderer/features/sessions/notifications/notification-sounds";
import { useAutoModeEnabled } from "@/renderer/features/chat/session/auto-mode-settings";
import {
  useChatEngineId,
  useChatEngines,
} from "@/renderer/features/chat/session/chat-engine-settings";
import type { ChatEngineId } from "@/common/chat-engines";
import { useDisableAllHooks } from "@/renderer/features/chat/session/hooks-settings";
import { useAutoContinueEnabled } from "@/renderer/features/chat/session/auto-continue-settings";
import { useShowChats } from "@/renderer/features/chat/chat-visibility-settings";
import { useCtrlTabEverywhere } from "@/renderer/features/workspace/open-tab-switcher-setting";
import {
  useChatFocusView,
  useChatTerminalView,
} from "@/renderer/features/chat/chat-view-settings";
import { useDebugMode } from "@/renderer/features/debug/debug-mode";
import {
  PROSE_BRIGHTNESS,
  PROSE_FONTS,
  PROSE_SIZE_MAX,
  PROSE_SIZE_MIN,
  useTranscriptPrefs,
  type ProseBrightnessId,
  type ProseFontId,
} from "@/renderer/features/chat/transcript/transcript-prefs";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Open the keyboard-shortcuts reference (a separate, focused modal). */
  onShowShortcuts: () => void;
}

/**
 * Settings modal — opened from the sidebar's gear button. Same overlay/panel
 * shell as the sessions dashboard for visual consistency.
 */
export function SettingsModal({ open, onClose, onShowShortcuts }: Props) {
  const [settings, update] = useNotificationSettings();
  const engines = useChatEngines();
  const [chatEngine, setChatEngine] = useChatEngineId();
  const [autoMode, setAutoMode] = useAutoModeEnabled();
  const [autoContinue, setAutoContinue] = useAutoContinueEnabled();
  const [disableAllHooks, setDisableAllHooks] = useDisableAllHooks();
  const [prose, setProse] = useTranscriptPrefs();
  const [debugMode, setDebugMode] = useDebugMode();
  const [showChats, setShowChats] = useShowChats();
  const [terminalView, setTerminalView] = useChatTerminalView();
  const [semanticDiffs, setSemanticDiffs] = useSemanticDiffsEnabled();
  const [focusView, setFocusView] = useChatFocusView();
  const [ctrlTabEverywhere, setCtrlTabEverywhere] = useCtrlTabEverywhere();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const pickSound = (id: SoundId) => {
    update({ sound: id });
    playSound(id); // Preview the choice immediately.
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30"
      onClick={onClose}
    >
      <div
        className="flex max-h-[80vh] w-[min(480px,86vw)] flex-col overflow-hidden rounded-xl border border-[var(--popover-border)] bg-[var(--popover-bg)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-4 py-2.5">
          <span className="font-[family-name:var(--font-mono)] text-[10px] uppercase tracking-wider text-[var(--text-tertiary)]">
            Settings
          </span>
          <button
            onClick={onClose}
            className="font-[family-name:var(--font-mono)] text-[10px] text-[var(--text-tertiary)] hover:text-[var(--text)]"
          >
            esc
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <section className="mb-6 flex flex-col gap-3">
            <h3 className="font-[family-name:var(--font-mono)] text-[11px] font-semibold text-[var(--text)]">
              Conversations
            </h3>
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col">
                <span className="text-[12px] text-[var(--text)]">
                  Show chats
                </span>
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  Show Claude chats and session controls in the workspace.
                </span>
              </div>
              <Switch
                aria-label="Show chats"
                checked={showChats}
                onCheckedChange={setShowChats}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col">
                <span className="text-[12px] text-[var(--text)]">
                  Semantic diffs (experimental)
                </span>
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  Adds a Semantic tab after Diffs that lists moved, renamed,
                  reformatted and extracted code in each changed file.
                </span>
              </div>
              <Switch
                aria-label="Semantic diffs"
                checked={semanticDiffs}
                onCheckedChange={setSemanticDiffs}
              />
            </div>
            {showChats && (
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[12px] text-[var(--text)]">
                    Terminal view
                  </span>
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    Show each chat as its live Claude Code terminal instead of
                    the rendered transcript.
                  </span>
                </div>
                <Switch
                  aria-label="Terminal view"
                  checked={terminalView}
                  onCheckedChange={setTerminalView}
                />
              </div>
            )}
            {showChats && (
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[12px] text-[var(--text)]">
                    Focus view
                  </span>
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    Show each turn as your prompt, one summary line, and
                    Claude&rsquo;s final reply. Claude is told about it when a
                    chat&rsquo;s terminal next starts.
                  </span>
                </div>
                <Switch
                  aria-label="Focus view"
                  checked={focusView}
                  onCheckedChange={setFocusView}
                />
              </div>
            )}
            {showChats && (
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[12px] text-[var(--text)]">
                    Ctrl+Tab across all projects
                  </span>
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    Cycle every open tab (chats, files, diffs, PRs) in every
                    project and worktree. When off, Ctrl+Tab stays in the
                    current one.
                  </span>
                </div>
                <Switch
                  aria-label="Ctrl+Tab across all projects"
                  checked={ctrlTabEverywhere}
                  onCheckedChange={setCtrlTabEverywhere}
                />
              </div>
            )}
            <div className="mt-2 h-px bg-[var(--border)]" />
          </section>

          <section className="mb-6 flex flex-col gap-3">
            <h3 className="font-[family-name:var(--font-mono)] text-[11px] font-semibold text-[var(--text)]">
              Reading
            </h3>
            <p className="-mt-1.5 text-[11px] text-[var(--text-tertiary)]">
              Font, size, and contrast for chat and PR text.
            </p>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[var(--text-tertiary)]">
                Font
              </span>
              <Select
                value={prose.fontFamily}
                onValueChange={(v) =>
                  setProse({ fontFamily: v as ProseFontId })
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROSE_FONTS.map((opt) => (
                    <SelectItem
                      key={opt.id}
                      value={opt.id}
                      style={{ fontFamily: opt.stack }}
                    >
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between">
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  Text size
                </span>
                <span className="font-[family-name:var(--font-mono)] text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {prose.fontSize}px
                </span>
              </div>
              <RangeSlider
                label="Text size"
                value={prose.fontSize}
                onValueChange={(size) => setProse({ fontSize: size })}
                min={PROSE_SIZE_MIN}
                max={PROSE_SIZE_MAX}
                step={1}
                minLabel={`${PROSE_SIZE_MIN}px`}
                maxLabel={`${PROSE_SIZE_MAX}px`}
                formatValue={(size) => `${size}px`}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[var(--text-tertiary)]">
                Contrast
              </span>
              <Select
                value={prose.brightness}
                onValueChange={(v) =>
                  setProse({ brightness: v as ProseBrightnessId })
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROSE_BRIGHTNESS.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="mt-2 h-px bg-[var(--border)]" />
          </section>

          {/* Which engine drives new chats. Rendered only once there's an
              actual choice to make — with a single engine registered there's
              nothing to pick, and a one-option select would just be noise. */}
          {showChats && engines.length > 1 && (
            <section className="mb-6 flex flex-col gap-3">
              <h3 className="font-[family-name:var(--font-mono)] text-[11px] font-semibold text-[var(--text)]">
                Engine
              </h3>
              <p className="-mt-1.5 text-[11px] text-[var(--text-tertiary)]">
                What runs Claude behind a chat. Applies to sessions you start
                from now on — a session already running keeps its own.
              </p>
              <Select
                value={chatEngine}
                onValueChange={(v) => setChatEngine(v as ChatEngineId)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {engines.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="text-[11px] text-[var(--text-tertiary)]">
                {engines.find((e) => e.id === chatEngine)?.description}
              </span>
            </section>
          )}

          {showChats && (
            <section className="mb-6 flex flex-col gap-3">
              <h3 className="font-[family-name:var(--font-mono)] text-[11px] font-semibold text-[var(--text)]">
                Auto mode
              </h3>

              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[12px] text-[var(--text)]">
                    Run Claude Code in auto mode
                  </span>
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    New sessions start with{" "}
                    <code className="font-[family-name:var(--font-mono)] text-[10px]">
                      --permission-mode auto
                    </code>
                    .
                  </span>
                </div>
                <Switch checked={autoMode} onCheckedChange={setAutoMode} />
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[12px] text-[var(--text)]">
                    Auto-continue on error
                  </span>
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    When a response dies mid-stream, send &ldquo;Please
                    continue&rdquo; once. Rate limits and login errors are left
                    alone.
                  </span>
                </div>
                <Switch
                  checked={autoContinue}
                  onCheckedChange={setAutoContinue}
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[12px] text-[var(--text)]">
                    Disable all hooks
                  </span>
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    Sessions start with{" "}
                    <code className="font-[family-name:var(--font-mono)] text-[10px]">
                      disableAllHooks
                    </code>
                    , so no user, project or plugin hook runs. Applies when a
                    chat&rsquo;s terminal next starts.
                  </span>
                </div>
                <Switch
                  aria-label="Disable all hooks"
                  checked={disableAllHooks}
                  onCheckedChange={setDisableAllHooks}
                />
              </div>
            </section>
          )}

          {showChats && (
            <section className="flex flex-col gap-3">
              <h3 className="font-[family-name:var(--font-mono)] text-[11px] font-semibold text-[var(--text)]">
                Notifications
              </h3>

              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[12px] text-[var(--text)]">
                    Notify when a session finishes
                  </span>
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    Any running Claude session, whether or not it&apos;s on
                    screen.
                  </span>
                </div>
                <Switch
                  checked={settings.enabled}
                  onCheckedChange={(on) => update({ enabled: on })}
                />
              </div>

              <div
                className={cn(
                  "flex flex-col gap-1.5",
                  !settings.enabled && "pointer-events-none opacity-40",
                )}
              >
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  Sound
                </span>
                <Select
                  value={settings.sound}
                  onValueChange={(v) => pickSound(v as SoundId)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SOUND_OPTIONS.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </section>
          )}

          <section className="mt-6 flex flex-col gap-3">
            <h3 className="font-[family-name:var(--font-mono)] text-[11px] font-semibold text-[var(--text)]">
              Keyboard shortcuts
            </h3>
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col">
                <span className="text-[12px] text-[var(--text)]">
                  View all keyboard shortcuts
                </span>
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  Also reachable anywhere with{" "}
                  <code className="font-[family-name:var(--font-mono)] text-[10px]">
                    ⌘/
                  </code>
                  .
                </span>
              </div>
              <button
                onClick={onShowShortcuts}
                className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 font-[family-name:var(--font-mono)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text)]"
              >
                Show
              </button>
            </div>
          </section>

          <section className="mt-6 flex flex-col gap-3">
            <h3 className="font-[family-name:var(--font-mono)] text-[11px] font-semibold text-[var(--text)]">
              Debug
            </h3>

            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col">
                <span className="text-[12px] text-[var(--text)]">
                  Debug mode
                </span>
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  Adds a Debug menu to the header for copying internal state
                  (like what the terminal actually has on screen) to share when
                  something looks wrong. Turns itself off when you quit the app.
                </span>
              </div>
              <Switch checked={debugMode} onCheckedChange={setDebugMode} />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
