import { createPersistedValue } from "@/renderer/lib/external-value";

const store = createPersistedValue<boolean>("plan.disableAllHooks", (raw) =>
  typeof raw === "boolean" ? raw : false,
);

export function useDisableAllHooks(): [boolean, (next: boolean) => void] {
  return [store.useValue(), store.set];
}
