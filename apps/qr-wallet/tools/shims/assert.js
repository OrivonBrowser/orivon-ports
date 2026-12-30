// `@ngraveio/bc-ur` calls `assert(condition, message)` and nothing else of Node's `assert`. The npm package that
// stands in for it in a browser pulls about thirty packages (`util`, `get-intrinsic`, typed-array probes), so the
// bundle takes this call instead.
export default function assert (value, message) {
  if (!value) throw new Error(message === undefined ? 'Assertion failed' : message)
}
