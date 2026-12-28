// Ideas for a first card. They are part of the page: drawing one asks nobody, and what is
// shown stays on this page. A prompt is never put into the text of a card.

/** What the small bubbles say, and the question behind each of them. */
export const BUBBLES = [
  { label: "A small win?", prompt: "What was a small win this sprint?" },
  { label: "Something slowing you down?", prompt: "What slowed you down this sprint?" },
  { label: "Someone to thank?", prompt: "Who made your sprint easier, and how?" },
] as const;

export const PROMPTS: readonly string[] = [
  // Wins
  BUBBLES[0].prompt,
  "What quietly went right this sprint?",
  "What are you glad we finished?",
  "What worked on the first try?",
  "What turned out better than you expected?",
  "Which small change made a real difference?",
  "What would you happily show to another team?",
  "What did we stop doing that nobody misses?",
  "What got easier than it was a month ago?",
  // Friction
  BUBBLES[1].prompt,
  "What took three tries when it should have taken one?",
  "What looked tiny and ate half a day?",
  "Where did work wait for somebody?",
  "What did you have to explain more than once?",
  "Which step could we skip next time?",
  "What did we have to do twice?",
  "Which tool got in the way?",
  "What kept moving to the next day?",
  "What was harder to find than it should be?",
  // Teamwork
  BUBBLES[2].prompt,
  "When did someone make your day easier?",
  "Where did two people solve something faster than one?",
  "What did you learn about how someone else works?",
  "When did asking for help pay off?",
  "Which handover went well?",
  "What would make it easier to ask each other for help?",
  "What should more of us know how to do?",
  "What did we decide well together?",
  "Where could we have spoken up earlier, all of us?",
  // Meetings and conversations
  "Which conversation saved us the most time?",
  "Which meeting was worth it, and why?",
  "Which meeting could have been a message?",
  "Which message should have been a call?",
  "What did we talk about too late?",
  "Which decision do we keep coming back to?",
  "What was still unclear after we had talked about it?",
  "What would make our daily more useful?",
  "Which question should we have asked first?",
  // Learning
  "What do you wish you had known on Monday?",
  "What do you know now that you didn't two weeks ago?",
  "What should we write down before we forget it?",
  "Which mistake taught us something useful?",
  "What would you tell someone who joins the team tomorrow?",
  "What did a user teach us?",
  "Which guess turned out to be wrong?",
  "What would you like to understand better?",
  "What did we learn from something that broke?",
  // Surprises
  "What surprised you this sprint?",
  "What came out of nowhere?",
  "What did we plan that never happened?",
  "What mattered less than we thought?",
  "What mattered more than we thought?",
  "What made you laugh?",
  "Which risk never came true?",
  "What was different from what the plan said?",
  // Experiments
  "What would you try for just one sprint?",
  "What would you do differently if we started again?",
  "What is one thing we could stop doing for two weeks?",
  "What would a sprint without interruptions look like?",
  "Which habit of another team would you borrow?",
  "What could we do in half the time?",
  "What should we do more often?",
  "What is worth a try, even if it might not work?",
  "What would make next sprint a little lighter?",
];

/** Shuffled cards: none comes back before all were drawn. `random` is for tests. */
export function createDeck(prompts: readonly string[] = PROMPTS, random: () => number = Math.random) {
  let left: string[] = [];
  let last = "";
  return () => {
    if (!left.length) {
      left = [...prompts];
      for (let i = left.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [left[i], left[j]] = [left[j], left[i]];
      }
      // Not the same one twice in a row, over two rounds.
      if (left.length > 1 && left.at(-1) === last) left.unshift(left.pop()!);
    }
    return (last = left.pop()!);
  };
}

/** The deck of this page. It goes on where it was when the retro comes back to writing. */
export const drawPrompt = createDeck();
