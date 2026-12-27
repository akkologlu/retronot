import { after, NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isValidUUID } from "@/lib/schemas";

// "Same here!" on a card. The answer has the total for the one who tapped. The others see
// it a moment later, all taps of that moment together: the total becomes part of the card
// only then (publish_same_here), so that a room full of taps is one change and not twenty.
const TOGETHER_MS = 600;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return NextResponse.json({ message: "Not allowed" }, { status: 403 });

  const { id } = await params;
  const { card_id, on } = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isValidUUID(id) || typeof card_id !== "string" || !isValidUUID(card_id) || typeof on !== "boolean")
    return NextResponse.json({ message: "Invalid request" }, { status: 400 });

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_same_here", { p_card_id: card_id, p_on: on });
  if (error) {
    const { message, hint, code } = error;
    // No refusal, but no answer: the page may try again.
    return NextResponse.json({ message, hint, code }, { status: code ? 403 : 502 });
  }
  after(async () => {
    await new Promise((done) => setTimeout(done, TOGETHER_MS));
    const { error: unpublished } = await supabase.rpc("publish_same_here", { p_retro_id: id });
    if (unpublished) console.error("publish_same_here", unpublished.code);
  });
  return NextResponse.json(data);
}
