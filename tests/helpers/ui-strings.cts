const { readFileSync, readdirSync } = require('node:fs');
const { join, relative, resolve } = require('node:path');
const { transformSync } = require('esbuild');

const root = resolve(__dirname, '../..');
const VIETNAMESE = /[ăâđêôơưàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/iu;

function files(dir, extension) {
  return readdirSync(join(root, dir), { recursive: true })
    .filter(name => name.endsWith(extension) && !/(?:^|[\\/])(?:target|tests|\w+_tests)[\\/]/u.test(name))
    .map(name => join(root, dir, name));
}

/** Every string literal of a script as `{ text, before }`; `${…}` parts of a template become `{0}`, `{1}`… */
function literals(code) {
  const found = [];
  let at = 0;
  const quoted = quote => {
    const start = at++;
    while (code[at] !== quote) at += code[at] === '\\' ? 2 : 1;
    at++;
    return JSON.parse(quote === '"' ? code.slice(start, at) : JSON.stringify(code.slice(start + 1, at - 1).replace(/\\'/gu, "'")));
  };
  const template = () => {
    let text = '';
    let hole = 0;
    at++;
    while (code[at] !== '`') {
      if (code[at] === '$' && code[at + 1] === '{') {
        text += `{${hole++}}`;
        at += 2;
        scan('}');
        at++;
      } else if (code[at] === '\\') {
        text += { n: '\n', t: '\t' }[code[at + 1]] ?? code[at + 1];
        at += 2;
      } else text += code[at++];
    }
    at++;
    return text;
  };
  const scan = end => {
    let depth = 0;
    while (at < code.length) {
      const char = code[at];
      if (char === '"' || char === "'" || char === '`') {
        const before = code.slice(Math.max(0, at - 1200), at);
        const text = char === '`' ? template() : quoted(char);
        found.push({ text, before });
      } else if (char === '/' && (code[at + 1] === '/' || code[at + 1] === '*')) {
        // esbuild keeps the comments inside an expression, where an apostrophe does not open a string.
        const [close, length] = code[at + 1] === '/' ? ['\n', 1] : ['*/', 2];
        const stop = code.indexOf(close, at + 2);
        at = stop < 0 ? code.length : stop + length;
      } else if (char === '/' && /(?:[(,=:[!&|?{};>]|\breturn|^)\s*$/u.test(code.slice(Math.max(0, at - 12), at))) {
        // A slash here starts a regular expression.
        let group = false;
        for (at++; group || code[at] !== '/'; at++) {
          if (code[at] === '\\') at++;
          else if (code[at] === '[') group = true;
          else if (code[at] === ']') group = false;
        }
        at++;
      } else {
        if (char === '{') depth++;
        if (char === '}') {
          if (end === '}' && depth === 0) return;
          depth--;
        }
        at++;
      }
    }
  };
  scan('');
  return found;
}

/** Vietnamese literals in Studio's TypeScript, with the code just before each. */
function studioStrings() {
  return files('frontend', '.ts').flatMap(file => {
    const { code } = transformSync(readFileSync(file, 'utf8'), { loader: 'ts', charset: 'utf8', legalComments: 'none' });
    return literals(code)
      .filter(({ text }) => VIETNAMESE.test(text))
      .map(entry => ({ ...entry, file: relative(root, file).replaceAll('\\', '/') }));
  });
}

/** Vietnamese errors the Rust core hands to Studio. */
function rustErrors() {
  return ['crates/pipeline', 'crates/psd', 'crates/script-core', 'crates/wasm-editor', 'crates/translation-core']
    .flatMap(dir => files(dir, '.rs'))
    .flatMap(file => {
      const code = readFileSync(file, 'utf8').split('#[cfg(test)]')[0];
      const errors = code.matchAll(/(?:\berr\(|\bErr\((?:Error\(\s*\d+,)?|\bError\(\s*\d+,|\bok_or\(|\berr = )\s*(?:format!\(\s*)?"((?:[^"\\]|\\.)*)"/gu);
      return Array.from(errors, match => ({ text: match[1], file: relative(root, file).replaceAll('\\', '/') }));
    })
    .filter(({ text }) => VIETNAMESE.test(text));
}

module.exports = { VIETNAMESE, literals, rustErrors, studioStrings };
