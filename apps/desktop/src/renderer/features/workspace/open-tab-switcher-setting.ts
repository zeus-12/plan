import { createPersistedValue } from "@/renderer/lib/external-value";

const store = createPersistedValue<boolean>("plan.ctrlTabAcrossChats", (raw) =>
  typeof raw === "boolean" ? raw : false,
);

export function useCtrlTabEverywhere(): [boolean, (next: boolean) => void] {
  return [store.useValue(), store.set];
}

export const useCtrlTabEverywhereEnabled = store.useValue;
