/**
 * Settings the shared code needs but that are discovered differently in each
 * place it runs: from environment variables on a server, from defaults or
 * stored preferences inside a phone.
 */
export const runtime = {
  sessionDays: 30,
  secureCookies: false,
  port: 4000,
  // True only for the copy running inside a phone or tablet, where the
  // records live on the device and there is no computer behind it. A clinic
  // server on a network is reachable by everyone on that network and must
  // never behave as though holding the device were proof of anything.
  standalone: false,
};

export function configureRuntime(values) {
  Object.assign(runtime, values);
}
