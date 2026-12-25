// Live reactions are the only playful part that exists as realtime messages and
// nothing else. The plan of the project allows a number of messages per second
// for all of its retros together, which one page cannot know. They stay off until
// a build is made with NEXT_PUBLIC_LIVE_REACTIONS=on; the other parts do not
// depend on it. The name is written out because Next.js replaces it in the build.
export const liveReactionsOn = () => process.env.NEXT_PUBLIC_LIVE_REACTIONS === "on";
