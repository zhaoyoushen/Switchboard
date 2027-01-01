// Fails the Linux package when a program or library in it needs a newer system than Ubuntu 22.04, or when
// node-pty was packaged without the correction in pty-patch.mjs.
// electron-builder runs this on the unpacked app (afterPack); `node scripts/check-glibc.cjs <folder>`
// lists what every file needs.
const fs = require('node:fs');
const path = require('node:path');

/** What Ubuntu 22.04 offers. */
const LIMITS = { GLIBC: '2.35', GLIBCXX: '3.4.30', CXXABI: '1.3.13' };

const VERNEED = 0x6ffffffe; // section type "version needs"

/** Names of the symbol versions an ELF file (64-bit, little-endian) asks of other libraries; null for other files. */
function versionsNeeded(file) {
  const head = Buffer.alloc(64);
  const handle = fs.openSync(file, 'r');
  try {
    if (fs.readSync(handle, head, 0, 64, 0) < 64 || head.readUInt32BE(0) !== 0x7f454c46) return null;
    if (head[4] !== 2 || head[5] !== 1) throw new Error(`${file}: not a 64-bit little-endian ELF file`);
    const read = (offset, size) => {
      const part = Buffer.alloc(size);
      fs.readSync(handle, part, 0, size, offset);
      return part;
    };
    const [entry, count] = [head.readUInt16LE(58), head.readUInt16LE(60)];
    const table = read(Number(head.readBigUInt64LE(40)), entry * count);
    const section = (n) => {
      const at = n * entry;
      const [offset, size] = [Number(table.readBigUInt64LE(at + 24)), Number(table.readBigUInt64LE(at + 32))];
      return { type: table.readUInt32LE(at + 4), link: table.readUInt32LE(at + 40), load: () => read(offset, size) };
    };

    const names = new Set();
    for (let n = 0; n < count; n++) {
      const { type, link, load } = section(n);
      if (type !== VERNEED) continue;
      const needs = load();
      const strings = section(link).load();
      for (let lib = 0, next = -1; next !== 0; lib += next) {
        for (let aux = lib + needs.readUInt32LE(lib + 8), more = -1; more !== 0; aux += more) {
          const from = needs.readUInt32LE(aux + 8);
          names.add(strings.toString('latin1', from, strings.indexOf(0, from)));
          more = needs.readUInt32LE(aux + 12);
        }
        next = needs.readUInt32LE(lib + 12);
      }
    }
    return [...names];
  } finally {
    fs.closeSync(handle);
  }
}

const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

/** The highest version per library family in LIMITS, e.g. { GLIBC: '2.28' }. */
function highest(names) {
  const top = {};
  for (const name of names) {
    const [, family, version] = /^(\w+?)_(\d[\d.]*)$/.exec(name) ?? [];
    if (family in LIMITS && (!top[family] || newer(version, top[family]))) top[family] = version;
  }
  return top;
}

function inspect(folder) {
  const report = [];
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const names = versionsNeeded(file);
    if (!names) continue;
    const needs = highest(names);
    const tooNew = Object.keys(needs).filter((family) => newer(needs[family], LIMITS[family]));
    // Names without a number, like GLIBC_ABI_DT_RELR (2.36), stand for features: 22.04 has none of them.
    for (const name of names.filter((name) => /^GLIBC_(?!\d)/.test(name))) {
      needs[name] = '';
      tooNew.push(name);
    }
    report.push({ file: path.relative(folder, file), needs, tooNew });
  }
  return report;
}

const describe = ({ file, needs }) => `${file}: ${Object.entries(needs).map((need) => need.join(' ').trim()).join(', ') || 'nothing'}`;

/** Is the descriptor `fd` of this process closed in the programs it starts? */
function closesOnExec(fd) {
  const flags = /^flags:\s*([0-7]+)$/m.exec(fs.readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8'));
  return (parseInt(flags[1], 8) & 0o2000000) !== 0; // O_CLOEXEC
}

/** Opens a terminal with the packaged node-pty. Do later agents stay clear of it? */
exports.terminalsArePrivate = function terminalsArePrivate(ptyNode) {
  const native = require(path.resolve(ptyNode));
  const { fd } = native.fork('/bin/true', [], ['PATH=/bin'], '/', 80, 24, -1, -1, true, '', () => {});
  try {
    return closesOnExec(fd);
  } finally {
    fs.closeSync(fd);
  }
};

exports.closesOnExec = closesOnExec;
exports.inspect = inspect;
exports.afterPack = async function afterPack({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== 'linux') return;
  const report = inspect(appOutDir);
  const pty = report.find(({ file }) => file.endsWith('pty.node'));
  if (!pty) throw new Error('pty.node is missing from the package');
  const offenders = report.filter(({ tooNew }) => tooNew.length);
  if (offenders.length) throw new Error(`needs a newer system than Ubuntu 22.04:\n${offenders.map(describe).join('\n')}`);
  if (!exports.terminalsArePrivate(path.join(appOutDir, pty.file))) throw new Error('pty.node lacks the correction in scripts/pty-patch.mjs: agents would inherit each other\'s terminals');
  console.log(`  • runs on Ubuntu 22.04 as far as library versions go (${report.length} native files checked)`);
};

if (require.main === module) for (const line of inspect(process.argv[2])) console.log(describe(line) + (line.tooNew.length ? '  <-- too new' : ''));
