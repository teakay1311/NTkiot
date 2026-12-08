// Reuse the existing full-source VM fixtures without registering their tests.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const filename = path.join(__dirname, 'verified-bugs.test.js');
const source = fs.readFileSync(filename, 'utf8');
const boundary = source.indexOf("const test=require('node:test');");
if (boundary < 0) throw new Error('Full-source fixture boundary not found');
const fixture = new Module(filename, module);
fixture.filename = filename;
fixture.paths = Module._nodeModulePaths(__dirname);
fixture._compile(source.slice(0, boundary) + '\nmodule.exports={make,makeMain,plain};', filename);
module.exports = fixture.exports;
