// What several people do at nearly the same time is told to the others once. All requests
// of a retro wait for the same moment of the clock, whichever server they are on; the first
// one then tells about all of them, and the others find nothing left to tell. So however
// many people tap, a change goes out at most twice in any second.

export const TOGETHER_MS = 750;

export const untilNextMoment = (now = Date.now()) => TOGETHER_MS - (now % TOGETHER_MS);
export const nextMoment = () => new Promise<void>((done) => setTimeout(done, untilNextMoment()));
