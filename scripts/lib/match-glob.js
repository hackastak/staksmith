'use strict';

/**
 * Match a path against `*` and `**`. Unlike path.matchesGlob it includes
 * dotfiles, ignores case as macOS does, and works on Node 18.
 */
function matchesGlob(file, glob) {
  const source = glob.replace(/\*\*\/|\*\*|\*|[.+?^${}()|[\]\\]/g, token => {
    if (token === '**/') return '(?:.*/)?';
    if (token === '**') return '.*';
    return token === '*' ? '[^/]*' : `\\${token}`;
  });
  return new RegExp(`^${source}$`, 'is').test(file);
}

module.exports = { matchesGlob };
