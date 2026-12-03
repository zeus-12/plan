import { createPersistedValue } from "@/renderer/lib/external-value";

const store = createPersistedValue<boolean>("plan.ctrlTabAcrossChats", (raw) =>
  typeof raw === "boolean" ? raw : false,
);

export const getCtrlTabAcrossChats = store.get;

export function useCtrlTabAcrossChats(): [boolean, (next: boolean) => void] {
  return [store.useValue(), store.set];
}

export const useCtrlTabAcrossChatsEnabled = store.useValue;
