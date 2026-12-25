import { create } from "zustand";

/** On a phone the list of participants is a drawer, and the button for it is in the bar under the board. */
export const useParticipantsDrawer = create<{ open: boolean }>(() => ({ open: false }));
export const showParticipants = (open: boolean) => useParticipantsDrawer.setState({ open });
