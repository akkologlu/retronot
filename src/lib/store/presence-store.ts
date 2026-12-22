import { create } from "zustand";
import { sameData } from "@/lib/same-data";

/**
 * Whether it is known who is online: only while the channel is joined, the
 * server has sent its list and this user is on it. Otherwise `online` of the
 * participants is just what was last known.
 */
export type Presence = "connecting" | "synced" | "disconnected";

interface PresenceStore {
  presence: Presence;
  /** Users the server lists right now, without the grace that `online` has. Empty unless synced. */
  presentUserIds: string[];
  setPresence: (presence: Presence, presentUserIds?: string[]) => void;
}

// Apart from the retro store: a connection that comes and goes renders the
// places that show it, not everything that subscribes to the retro.
export const usePresenceStore = create<PresenceStore>((set) => ({
  presence: "connecting",
  presentUserIds: [],
  setPresence: (presence, presentUserIds = []) =>
    set((state) =>
      state.presence === presence && sameData(state.presentUserIds, presentUserIds)
        ? state
        : { presence, presentUserIds },
    ),
}));
