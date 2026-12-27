import { after, NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isValidUUID } from "@/lib/schemas";
import { isWord } from "@/lib/engagement/catalog";
import { nextMoment } from "@/lib/engagement/together";

// One word for the sprint, chosen in the lobby. The answer says which word counts and how
// often each was chosen. The others get the numbers a moment later with the row of the
// retro, all choices of that moment together (publish_words).

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return NextResponse.json({ message: "Not allowed" }, { status: 403 });

  const { id } = await params;
  const { word } = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isValidUUID(id) || !isWord(word)) return NextResponse.json({ message: "Invalid request" }, { status: 400 });

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("choose_word", { p_retro_id: id, p_word: word });
  if (error) {
    const { message, hint, code } = error;
    // No refusal, but no answer: the page may try again.
    return NextResponse.json({ message, hint, code }, { status: code ? 403 : 502 });
  }
  after(async () => {
    await nextMoment();
    const { error: unpublished } = await supabase.rpc("publish_words", { p_retro_id: id });
    if (unpublished) console.error("publish_words", unpublished.code);
  });
  return NextResponse.json(data);
}
