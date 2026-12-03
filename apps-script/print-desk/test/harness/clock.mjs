// Controllable clock. The vm context's Date reads from it (see load.mjs), and every mock that needs
// time (cache TTL, Drive timestamps, mail log, Utilities.sleep) uses it too.
export const DEFAULT_START = Date.UTC(2026, 11, 3, 15, 0, 0); // 2026-12-03 09:00 America/Chicago

export function createClock(start = DEFAULT_START) {
  let now = typeof start === 'number' ? start : new Date(start).getTime();
  return {
    now: () => now,
    set(value) {
      now = typeof value === 'number' ? value : new Date(value).getTime();
    },
    advance(ms) {
      now += ms;
    },
    advanceSeconds(s) {
      now += s * 1000;
    },
    advanceMinutes(m) {
      now += m * 60 * 1000;
    },
    advanceDays(d) {
      now += d * 24 * 60 * 60 * 1000;
    },
  };
}

// Source evaluated inside the vm context: replaces Date with a subclass-compatible wrapper whose
// no-argument constructor and Date.now() read the controllable clock. Instances are real Dates of the
// context realm, so `instanceof Date` keeps working inside src/.
export const FAKE_DATE_SOURCE = `
(function () {
  const RealDate = Date;
  const clock = globalThis.__clock;
  function FakeDate(...args) {
    if (!new.target) return new RealDate(clock.now()).toString();
    if (args.length === 0) return Reflect.construct(RealDate, [clock.now()], new.target);
    return Reflect.construct(RealDate, args, new.target);
  }
  FakeDate.prototype = RealDate.prototype;
  FakeDate.now = function () { return clock.now(); };
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  Object.defineProperty(globalThis, 'Date', { value: FakeDate, writable: true, configurable: true });
  delete globalThis.__clock;
})();
`;
