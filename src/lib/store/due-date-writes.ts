import { toast } from "sonner";
import { createCardWriteQueue, withWriteTimeout } from "@/lib/store/card-write-queue";
import { refusalText } from "@/lib/refusal";
import { useRetroStore } from "@/lib/store/retro-store";
import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/types/supabase";

type ActionItem = Database["public"]["Tables"]["action_items"]["Row"];

// Due dates of one action are sent one at a time, so the last one entered is the
// one the database keeps. A date still waiting is replaced by a newer one. Like
// the card queue it outlives the screen: what was entered is still saved after
// opening another retro.
const queue = createCardWriteQueue();
/** Per action with unanswered dates: the last saved date, and the newest entry. */
const edits = new Map<string, { saved: string | null; newest: number; open: number }>();

export function saveDueDate(item: ActionItem, dueDate: string | null) {
  const edit = edits.get(item.id) ?? { saved: item.due_date, newest: 0, open: 0 };
  edits.set(item.id, edit);
  const entry = ++edit.newest;
  edit.open++;
  const settled = () => {
    if (--edit.open === 0) edits.delete(item.id);
  };
  /** The action as it is on screen now, unless another retro is open. */
  const onScreen = () => {
    const { retro, actionItems } = useRetroStore.getState();
    return retro?.id === item.retro_id ? actionItems.find((i) => i.id === item.id) : undefined;
  };
  // Only the date: other fields may have changed meanwhile.
  const show = (current: ActionItem, date: string | null) =>
    useRetroStore.getState().updateActionItem({ ...current, due_date: date });

  show(item, dueDate);
  queue.enqueue(item.id, {
    kind: "edit",
    supersede: settled,
    run: async () => {
      let saved = false;
      let reason = "Failed to update due date";
      try {
        const { data, error } = await withWriteTimeout(
          createClient().from("action_items").update({ due_date: dueDate }).eq("id", item.id).select("id"),
        );
        // No row: deleted meanwhile, or this user may no longer change it.
        saved = !error && !!data?.length;
        reason = refusalText(error, reason);
      } catch {
        // Not sent, or the answer was lost: the next sync shows what was stored.
      }
      const before = edit.saved;
      if (saved) edit.saved = dueDate;
      settled();

      const current = onScreen();
      if (!current) return;
      if (!saved) toast.error(reason);
      if (entry !== edit.newest) return;
      // Back to the saved date if this one failed. If it was saved, realtime may
      // have brought the date before it in the meantime. Any other date is
      // someone else's change, and stays.
      if (current.due_date === (saved ? before : dueDate)) show(current, edit.saved);
    },
  });
}
