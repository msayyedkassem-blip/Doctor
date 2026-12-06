/**
 * Whether this computer's Node.js can actually run the clinic.
 *
 *   node scripts/node-ok.js        prints nothing and exits 0 if it can
 *                                  prints why not and exits 1 if it cannot
 *
 * The Windows installer asks this before it does anything else, because the
 * alternative is what used to happen: `where node` found *a* Node, the clinic
 * was started with it, and it died on `node:sqlite` with a stack trace in a
 * log file nobody was looking at. "It just closes" is not a thing anybody can
 * act on.
 *
 * Two different questions, and both have to be yes:
 *
 *   - Is it new enough? `node:sqlite` needs no command-line flag from Node
 *     22.13.0 on. Before that it existed but only with --experimental-sqlite,
 *     which the clinic does not pass, so Node 22.5 to 22.12 look modern and
 *     fail anyway.
 *   - Does it work? Asked by opening a database, rather than trusting the
 *     version number. A Node built without SQLite answers the first question
 *     correctly and still cannot store a patient.
 *
 * Deliberately written in old JavaScript — no top-level await, no optional
 * chaining, no static import of anything that might not exist. This file has
 * to survive being run by the very Node it is about to reject.
 */

export var MINIMUM = [22, 13, 0];

export function versionProblem(version, minimum) {
  var want = minimum || MINIMUM;
  var text = String(version || '').replace(/^v/, '');
  var parts = text.split('.').map(Number);
  if (parts.length < 1 || isNaN(parts[0])) {
    return 'Node.js did not say which version it is ("' + version + '").';
  }
  for (var i = 0; i < want.length; i += 1) {
    var have = isNaN(parts[i]) ? 0 : parts[i];
    if (have > want[i]) return null;
    if (have < want[i]) {
      return 'This computer has Node.js v' + text + ', and the clinic needs v'
        + want.join('.') + ' or newer.';
    }
  }
  return null;
}

/** Opens a database in memory, the one question a version number cannot answer. */
export function sqliteProblem() {
  return import('node:sqlite').then(function (sqlite) {
    var db = new sqlite.DatabaseSync(':memory:');
    db.exec('CREATE TABLE probe (a INTEGER)');
    db.close();
    return null;
  }, function () {
    return 'This Node.js cannot store records: it has no built-in SQLite.';
  }).catch(function () {
    return 'This Node.js cannot store records: it has no built-in SQLite.';
  });
}

function main() {
  var problem = versionProblem(process.version);
  if (problem) {
    console.log('');
    console.log('  ' + problem);
    process.exit(1);
    return;
  }
  sqliteProblem().then(function (trouble) {
    if (trouble) {
      console.log('');
      console.log('  ' + trouble);
      process.exit(1);
      return;
    }
    process.exit(0);
  });
}

// Only when run directly, so the checks above can be tested.
if (process.argv[1] && /node-ok\.js$/.test(process.argv[1])) main();
