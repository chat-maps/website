// A small note over the map while finer detail is on its way (#1319): the map can be used
// meanwhile, so it's less than the progress card (progress.js), and only for what takes a while.

const AFTER = 400; // ms: what's quicker isn't worth a flash of it
const LEAST = 500; // ms: and once it's there, long enough to be read

/** during(work): the note's shown till the promise is done, and any others in the meantime. */
export function createLoading(root, { after = AFTER, least = LEAST } = {}) {
  let n = 0, timer = null, since = 0;
  const show = () => { timer = null; since = Date.now(); root.hidden = false; };
  const hide = () => { timer = null; root.hidden = true; };
  const ends = () => {
    if (--n) return;
    clearTimeout(timer);
    timer = root.hidden ? null : setTimeout(hide, Math.max(0, least - (Date.now() - since)));
  };
  return {
    during(work) {
      if (!n++) {
        clearTimeout(timer);
        timer = root.hidden ? setTimeout(show, after) : null;
      }
      work.then(ends, ends);
      return work;
    },
  };
}
